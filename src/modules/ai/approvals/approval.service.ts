/**
 * Servizio per la gestione delle approvazioni umane e dei permessi RBAC dell'AI Layer.
 * Spec v2.3 §5, §6, §11, §14.3 (WP11).
 *
 * Principi non negoziabili:
 * - L'AI prepara, l'umano decide: nessun documento esce verso il cliente senza approvazione esplicita.
 * - L'approvazione può salvare il testo modificato dall'operatore (`finalText`).
 * - Verifica dei grant approvatore (AiApproverGrant) per tenant e taskType.
 * - Regola opzionale requireDifferentApprover (chi ha richiesto il run non può approvarlo da solo).
 * - Registrazione completa nell'audit trail.
 */

import { prisma } from '../../../util/prismaClient.js';
import { recordAudit } from '../../../util/serverHelpers.js';

export interface SubmitApprovalInput {
  tenantId: string;
  aiRunId: string;
  userId: string;
  userEmail?: string | null;
  userNome?: string | null;
  ruolo?: string | null;
  decision: 'APPROVED' | 'REJECTED' | 'EDITED';
  finalText?: string | null;
  comment?: string | null;
  ipAddress?: string | null;
}

export interface ApproverGrantInput {
  tenantId: string;
  targetUserId: string;
  taskType?: string | null; // null = globale per tutti i task AI
  grantedById: string;
}

export class ApprovalService {
  /**
   * Verifica se un utente ha l'autorizzazione per approvare un determinato AiRun.
   */
  async canApprove(
    tenantId: string,
    userId: string,
    taskType: string,
    requestedById: string,
    requireDifferentApprover = false,
    ruolo?: string | null,
  ): Promise<{ canApprove: boolean; reason?: string }> {
    // 1. Se requireDifferentApprover è attivo, chi ha richiesto non può auto-approvare
    if (requireDifferentApprover && userId === requestedById) {
      return {
        canApprove: false,
        reason: 'Separazione dei ruoli attiva: non puoi approvare un task che hai avviato tu stesso.',
      };
    }

    // 2. Verifica se l'utente è advisor o super_admin sul tenant (abilitati di serie)
    if (ruolo === 'super_admin') return { canApprove: true };
    const user = await prisma.user.findFirst({
      where: { id: userId, tenantId },
      select: { ruolo: true },
    });

    if (user?.ruolo === 'advisor' || user?.ruolo === 'super_admin') {
      return { canApprove: true };
    }

    // 3. Verifica eventuale concessione esplicita in AiApproverGrant
    const grant = await prisma.aiApproverGrant.findFirst({
      where: {
        tenantId,
        userId,
        OR: [{ taskType: null }, { taskType }],
      },
    });

    if (grant) {
      return { canApprove: true };
    }

    return {
      canApprove: false,
      reason: 'Non possiedi i permessi necessari per approvare questo output AI.',
    };
  }

  /**
   * Registra la decisione di approvazione o rifiuto su un AiRun.
   */
  async decide(input: SubmitApprovalInput): Promise<{
    success: boolean;
    aiRunId: string;
    decision: string;
    finalText?: string | null;
  }> {
    const { tenantId, aiRunId, userId, decision, finalText, comment, ipAddress } = input;

    // 1. Carica il run
    const run = await prisma.aiRun.findFirst({
      where: { id: aiRunId, tenantId },
    });

    if (!run) {
      throw new Error(`AiRun «${aiRunId}» non trovato per il tenant «${tenantId}».`);
    }

    if (run.status !== 'AWAITING_APPROVAL') {
      throw new Error(
        `Impossibile approvare un run in stato «${run.status}». È richiesta la presenza in AWAITING_APPROVAL.`,
      );
    }

    // 2. Verifica permessi approvatore
    const authCheck = await this.canApprove(
      tenantId,
      userId,
      run.taskType,
      run.requestedById,
      false, // default false, attivabile per policy di struttura
      input.ruolo,
    );

    if (!authCheck.canApprove) {
      throw new Error(authCheck.reason || 'Autorizzazione negata.');
    }

    // 3. Determina testo finale e nuovo stato
    const newStatus = decision === 'REJECTED' ? 'REJECTED' : 'APPROVED';
    const resolvedFinalText = decision === 'REJECTED' ? null : decision === 'EDITED' ? finalText?.trim() : run.output;
    if (decision !== 'REJECTED' && !resolvedFinalText?.trim()) {
      throw new Error('Il testo da approvare è vuoto.');
    }

    // 4. Salva AiApproval e aggiorna AiRun in transazione
    try {
      await prisma.aiRun.update({
        where: { id: aiRunId, tenantId, status: 'AWAITING_APPROVAL' },
        data: {
          status: newStatus,
          output: decision === 'REJECTED' ? undefined : resolvedFinalText,
          approval: { create: { decidedById: userId, decision, finalText: resolvedFinalText, comment } },
        },
      });
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err && (err.code === 'P2025' || err.code === 'P2002')) {
        throw new Error('La bozza è già stata valutata. Riapri il dettaglio per vedere la decisione.');
      }
      throw err;
    }

    // 5. Registra Audit Trail: AI_RUN_APPROVED o AI_RUN_REJECTED
    const auditAzione = decision === 'REJECTED' ? 'AI_RUN_REJECTED' : 'AI_RUN_APPROVED';
    await recordAudit({
      tenantId,
      userId,
      userEmail: input.userEmail,
      userNome: input.userNome,
      ruolo: input.ruolo,
      azione: auditAzione,
      entita: 'ai_run',
      dettagli: JSON.stringify({
        aiRunId,
        decision,
        hasEdits: decision === 'EDITED',
        comment,
      }),
      ipAddress,
    });

    return {
      success: true,
      aiRunId,
      decision,
      finalText: resolvedFinalText,
    };
  }

  /**
   * Concede a un utente il permesso di approvatore per un tenant e taskType specifico.
   */
  async grantApprover(input: ApproverGrantInput): Promise<void> {
    // Prisma non supporta null nel compound unique @@unique([tenantId, userId, taskType])
    // quando il campo è String? — usiamo findFirst + update/create manualmente.
    const existing = await prisma.aiApproverGrant.findFirst({
      where: {
        tenantId: input.tenantId,
        userId: input.targetUserId,
        taskType: input.taskType ?? null,
      },
    });

    if (existing) {
      await prisma.aiApproverGrant.update({
        where: { id: existing.id },
        data: { grantedById: input.grantedById },
      });
    } else {
      await prisma.aiApproverGrant.create({
        data: {
          tenantId: input.tenantId,
          userId: input.targetUserId,
          taskType: input.taskType ?? null,
          grantedById: input.grantedById,
        },
      });
    }
  }

  /**
   * Revoca un grant approvatore.
   */
  async revokeGrant(tenantId: string, userId: string, taskType?: string | null): Promise<void> {
    await prisma.aiApproverGrant.deleteMany({
      where: {
        tenantId,
        userId,
        taskType: taskType || null,
      },
    });
  }
}
