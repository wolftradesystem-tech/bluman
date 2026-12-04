/**
 * Rotte HTTP Fastify per il modulo AI Layer.
 * Spec v2.3 §6, §14.2, §14.3 (WP12).
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Prisma } from '@prisma/client';
import { prisma } from '../../util/prismaClient.js';
import { ipReale, recordAudit } from '../../util/serverHelpers.js';
import {
  createTaskSchema,
  submitApprovalSchema,
  createPromptSchema,
  updatePolicySchema,
  updateClaudeSettingsSchema,
  grantApproverSchema,
} from './ai.schemas.js';
import { AiGatewayService } from './gateway/ai-gateway.service.js';
import { ApprovalService } from './approvals/approval.service.js';
import { PromptService } from './prompts/prompt.service.js';
import { LocalProvider } from './providers/local.provider.js';
import { impostazioniClaudePubbliche, leggiImpostazioniClaude, salvaImpostazioniClaude } from './providers/claude-settings.js';
import { RizzoPiiClient } from './pseudonymizer/detectors/rizzoPii.client.js';
import { isTaskDellaPratica, progettiAiVisibili } from './tasks/project-context.js';
import { vedeTuttiIProgetti } from '../../util/calendarioVisibilita.js';

function runsVisibili(req: FastifyRequest): Prisma.AiRunWhereInput {
  const { userId, ruolo, tenantId } = req;
  if (ruolo && vedeTuttiIProgetti(ruolo)) return { tenantId };
  return {
    tenantId,
    OR: [
      { progetto: progettiAiVisibili(userId!, tenantId, ruolo) },
      { projectId: null, requestedById: userId },
    ],
  };
}

export async function registraRotteAi(
  server: FastifyInstance,
  options?: {
    gatewayService?: AiGatewayService;
    approvalService?: ApprovalService;
    promptService?: PromptService;
  },
): Promise<void> {
  const gateway = options?.gatewayService || new AiGatewayService();
  const approvalService = options?.approvalService || new ApprovalService();
  const promptService = options?.promptService || new PromptService();
  const ollama = new LocalProvider();
  const rizzo = new RizzoPiiClient();

  const soloAmministratore = (req: FastifyRequest, reply: FastifyReply): boolean => {
    if (req.ruolo !== 'advisor' && req.ruolo !== 'super_admin') {
      reply.code(403).send({ errore: 'Operazione riservata all’amministratore dello studio.' });
      return true;
    }
    return false;
  };

  server.get('/tenant/ai-settings', async (req, reply) => {
    if (soloAmministratore(req, reply)) return;
    const claude = impostazioniClaudePubbliche(await leggiImpostazioniClaude(req.tenantId));
    return reply.header('Cache-Control', 'no-store').send({ claude });
  });

  server.patch('/tenant/ai-settings', async (req, reply) => {
    if (soloAmministratore(req, reply)) return;
    const parsed = updateClaudeSettingsSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ errore: 'Verifica il formato della chiave API e del nome del modello Claude.' });
    const { apiKey, model } = parsed.data;
    if (apiKey && !impostazioniClaudePubbliche(null).encryptionReady) {
      return reply.code(503).send({ errore: 'Configura la cifratura delle credenziali AI sul server prima di salvare la chiave Claude.' });
    }
    const riga = await salvaImpostazioniClaude(req.tenantId, req.userId!, parsed.data);
    await recordAudit({
      tenantId: req.tenantId,
      userId: req.userId,
      ruolo: req.ruolo,
      azione: 'AI_CLAUDE_SETTINGS_UPDATED',
      entita: 'ai_settings',
      dettagli: JSON.stringify({ modelloAggiornato: model !== undefined, chiave: apiKey === null ? 'rimossa' : apiKey ? 'salvata' : 'invariata' }),
      ipAddress: ipReale(req),
    });
    return reply.header('Cache-Control', 'no-store').send({ claude: impostazioniClaudePubbliche(riga) });
  });

  server.get('/ai/projects', async (req) => {
    const projects = await prisma.progetto.findMany({
      where: { ...progettiAiVisibili(req.userId!, req.tenantId, req.ruolo), stato: { not: 'archived' } },
      select: { id: true, nome: true, cliente: { select: { nome: true } }, _count: { select: { moduli: true } } },
      orderBy: { nome: 'asc' },
    });
    return { projects };
  });

  server.get('/ai/status', async (req, reply) => {
    const enabled = process.env.OLLAMA_ENABLED === 'true';
    const [local, rizzoPii, claude] = await Promise.all([
      enabled ? ollama.checkHealth() : { ok: false, message: undefined },
      rizzo.status(),
      leggiImpostazioniClaude(req.tenantId),
    ]);
    return reply.header('Cache-Control', 'no-store').send({
      local: {
        enabled,
        available: local.ok,
        model: process.env.OLLAMA_MODEL || 'llama3.3:latest',
        message: local.ok ? undefined : local.message ? 'Controlla il servizio Ollama e il modello selezionato.' : undefined,
      },
      claude: { configured: Boolean(claude?.segreto) },
      rizzoPii,
    });
  });

  // 1. POST /ai/tasks — Avvio di un task AI
  server.post('/ai/tasks', async (req, reply) => {
    const parsed = createTaskSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ errore: parsed.error.issues[0]?.message ?? 'Dati richiesta non validi' });
    }

    const {
      taskType, projectId, contextData, synchronous, noteOperatore, cloudConfirmation,
      richiestaOperatore, preanalisiOperatore,
    } = parsed.data;
    if (isTaskDellaPratica(taskType) && !projectId) {
      return reply.code(400).send({ errore: 'Seleziona una pratica per generare la bozza.' });
    }
    const note = noteOperatore ?? (typeof contextData.noteOperatore === 'string' ? contextData.noteOperatore.trim() : '');
    if (note.length > 2000) return reply.code(400).send({ errore: 'Le note possono contenere fino a 2.000 caratteri.' });

    try {
      const result = await gateway.runTask({
        tenantId: req.tenantId,
        userId: req.userId!,
        userEmail: req.user?.email,
        ruolo: req.ruolo,
        taskType,
        projectId,
        contextData: { ...contextData, noteOperatore: note },
        richiestaOperatore,
        preanalisiOperatore,
        options: {
          synchronous,
          ipAddress: ipReale(req),
          cloudConfirmation,
        },
      });

      return reply.header('Cache-Control', 'no-store')
        .code(result.status === 'PREVIEW_REQUIRED' ? 200 : 201).send(result);
    } catch (err) {
      if (err instanceof Error && err.message === 'La pratica selezionata non è accessibile.') {
        return reply.code(404).send({ errore: err.message });
      }
      req.log.error({ err }, 'Impossibile avviare il task AI');
      return reply.code(500).send({ errore: 'Impossibile avviare il task AI.' });
    }
  });

  // 2. GET /ai/runs/:id — Dettaglio stato e output di un task
  server.get<{ Params: { id: string } }>('/ai/runs/:id', async (req, reply) => {
    const { id } = req.params as { id: string };

    const run = await prisma.aiRun.findFirst({
      where: { ...runsVisibili(req), id },
      include: {
        approval: true,
        progetto: { select: { nome: true } },
        promptTemplate: {
          select: { version: true, taskType: true, maxSensitivity: true },
        },
      },
    });

    if (!run) {
      return reply.code(404).send({ errore: `Task AI «${id}» non trovato.` });
    }

    const canApprove = run.status === 'AWAITING_APPROVAL' &&
      (await approvalService.canApprove(req.tenantId, req.userId!, run.taskType, run.requestedById, false, req.ruolo)).canApprove;
    return reply.send({ run: { ...run, canApprove } });
  });

  // 3. GET /ai/runs — Storico task per tenant (e opzionalmente progetto)
  server.get<{ Querystring: { projectId?: string; taskType?: string; status?: string } }>('/ai/runs', async (req, reply) => {
    const { projectId, taskType, status } = req.query;

    const runs = await prisma.aiRun.findMany({
      where: {
        ...runsVisibili(req),
        projectId: typeof projectId === 'string' ? projectId : undefined,
        taskType: typeof taskType === 'string' ? taskType : undefined,
        status: typeof status === 'string' ? status : undefined,
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
      include: { progetto: { select: { nome: true } } },
    });

    return reply.send({ runs });
  });

  // 4. POST /ai/runs/:id/approval — Approvazione o rifiuto umano
  server.post<{ Params: { id: string } }>('/ai/runs/:id/approval', async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = submitApprovalSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ errore: parsed.error.issues[0]?.message ?? 'Dati approvazione non validi' });
    }

    const visible = await prisma.aiRun.findFirst({ where: { ...runsVisibili(req), id }, select: { id: true } });
    if (!visible) return reply.code(404).send({ errore: 'Bozza AI non disponibile.' });
    try {
      const result = await approvalService.decide({
        tenantId: req.tenantId,
        aiRunId: id,
        userId: req.userId!,
        userEmail: req.user?.email,
        ruolo: req.ruolo,
        decision: parsed.data.decision,
        finalText: parsed.data.finalText,
        comment: parsed.data.comment,
        ipAddress: ipReale(req),
      });

      return reply.send(result);
    } catch (err: any) {
      return reply.code(400).send({ errore: err?.message || 'Decisione non valida o non autorizzata' });
    }
  });

  // 5. GET /ai/prompts — Elenco template prompt
  server.get('/ai/prompts', async (req: any, reply) => {
    const { taskType } = req.query as { taskType?: string };
    const prompts = await promptService.listPrompts(req.tenantId, taskType);
    return reply.send({ prompts });
  });

  // 6. POST /ai/prompts — Creazione nuova bozza template (DRAFT)
  server.post('/ai/prompts', async (req: any, reply) => {
    if (soloAmministratore(req, reply)) return;
    if (!req.userId) return reply.code(401).send({ errore: 'Sessione non valida: accedi di nuovo.' });

    const parsed = createPromptSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ errore: 'Dati template non validi', dettagli: parsed.error.format() });
    }

    try {
      const prompt = await promptService.createDraft({
        tenantId: req.tenantId,
        taskType: parsed.data.taskType,
        systemPrompt: parsed.data.systemPrompt,
        userPromptTemplate: parsed.data.userPromptTemplate,
        outputSchema: parsed.data.outputSchema,
        maxSensitivity: parsed.data.maxSensitivity,
        createdById: req.userId,
      });
      return reply.code(201).send({ prompt });
    } catch (err: any) {
      return reply.code(500).send({ errore: err?.message || 'Impossibile creare il prompt' });
    }
  });

  // 7. POST /ai/prompts/:id/activate — Attivazione di una versione di prompt
  server.post('/ai/prompts/:id/activate', async (req: any, reply) => {
    if (soloAmministratore(req, reply)) return;

    const { id } = req.params as { id: string };
    try {
      const active = await promptService.activatePrompt(id, req.tenantId);
      return reply.send({ prompt: active });
    } catch (err: any) {
      return reply.code(400).send({ errore: err?.message || 'Attivazione fallita' });
    }
  });

  // 8. GET /ai/policies — Elenco policy di routing
  server.get('/ai/policies', async (req: any, reply) => {
    const policies = await prisma.aiRoutingPolicy.findMany({
      where: { tenantId: req.tenantId },
    });
    return reply.send({ policies });
  });

  // 9. PUT /ai/policies — Aggiornamento policy di routing
  server.put('/ai/policies', async (req: any, reply) => {
    if (soloAmministratore(req, reply)) return;

    const parsed = updatePolicySchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ errore: 'Dati policy non validi', dettagli: parsed.error.format() });
    }

    const { taskType, allowedProviders, maxSensitivity, requireApproval } = parsed.data;

    const updated = await prisma.aiRoutingPolicy.upsert({
      where: {
        tenantId_taskType: {
          tenantId: req.tenantId,
          taskType,
        },
      },
      create: {
        tenantId: req.tenantId,
        taskType,
        allowedProviders,
        maxSensitivity,
        requireApproval,
      },
      update: {
        allowedProviders,
        maxSensitivity,
        requireApproval,
      },
    });

    await recordAudit({
      tenantId: req.tenantId,
      userId: req.userId,
      ruolo: req.ruolo,
      azione: 'AI_POLICY_AGGIORNATA',
      entita: 'ai_routing_policy',
      dettagli: JSON.stringify({ taskType, allowedProviders, maxSensitivity, requireApproval }),
      ipAddress: ipReale(req),
    });

    return reply.send({ policy: updated });
  });

  // 10. POST /ai/approvers — Assegnazione grant approvatore (RBAC)
  server.post('/ai/approvers', async (req: any, reply) => {
    if (soloAmministratore(req, reply)) return;

    const parsed = grantApproverSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ errore: 'Dati grant non validi', dettagli: parsed.error.format() });
    }

    if (!req.userId) return reply.code(401).send({ errore: 'Sessione non valida: accedi di nuovo.' });
    // L'approvatore dev'essere una persona dello stesso studio: la chiave esterna su `user`
    // accetterebbe anche l'id di un utente di un altro studio.
    const destinatario = await prisma.user.findFirst({
      where: { id: parsed.data.userId, tenantId: req.tenantId },
      select: { id: true },
    });
    if (!destinatario) return reply.code(404).send({ errore: 'Utente non trovato in questo studio.' });

    await approvalService.grantApprover({
      tenantId: req.tenantId,
      targetUserId: parsed.data.userId,
      taskType: parsed.data.taskType,
      grantedById: req.userId,
    });
    await recordAudit({
      tenantId: req.tenantId,
      userId: req.userId,
      ruolo: req.ruolo,
      azione: 'AI_APPROVATORE_ASSEGNATO',
      entita: parsed.data.userId,
      dettagli: JSON.stringify({ taskType: parsed.data.taskType ?? null }),
      ipAddress: ipReale(req),
    });

    return reply.send({ success: true, message: 'Permesso approvatore assegnato con successo.' });
  });
}
