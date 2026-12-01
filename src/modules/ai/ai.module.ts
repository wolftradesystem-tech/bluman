/**
 * Fastify plugin per il modulo AI Layer.
 * Spec v2.3 §3, §14.1, §14.2.
 *
 * Registra le rotte /ai/* e inizializza il worker della coda asincrona quando AI_ENABLED è attivo.
 */

import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import { registraRotteAi } from './ai.routes.js';
import { AiGatewayService } from './gateway/ai-gateway.service.js';
import { PgBossAiQueue, InMemoryAiQueue, type AiQueue } from './jobs/queue.js';
import { ClaudeProvider } from './providers/claude.provider.js';
import { LocalProvider } from './providers/local.provider.js';

export interface AiModuleOptions {
  enabled?: boolean;
  queue?: AiQueue;
  claudeProvider?: ClaudeProvider;
  localProvider?: LocalProvider;
}

export const aiModule: FastifyPluginAsync<AiModuleOptions> = async (server: FastifyInstance, opts) => {
  const isAiGloballyEnabled = opts.enabled ?? (process.env.AI_ENABLED !== 'false');

  if (!isAiGloballyEnabled) {
    server.log.info('[AI Module] AI Layer disabilitato globalmente tramite feature flag (AI_ENABLED=false).');
    return;
  }

  // In ambiente di test usa InMemoryAiQueue, altrimenti PgBossAiQueue
  let queue: AiQueue;
  if (opts.queue) {
    queue = opts.queue;
  } else if (process.env.NODE_ENV === 'test') {
    queue = new InMemoryAiQueue();
  } else {
    queue = new PgBossAiQueue();
  }

  const gatewayService = new AiGatewayService({
    claudeProvider: opts.claudeProvider,
    localProvider: opts.localProvider,
    queue,
  });

  // Registrazione worker della coda
  await queue.registerWorker(async ({ data }) => {
    // Il job viene eseguito con prisma con contesto tenant
    server.log.info({ aiRunId: data.aiRunId, taskType: data.taskType }, '[AI Worker] Esecuzione job da coda');
    await gatewayService.runTask({
      tenantId: data.tenantId,
      userId: data.userId,
      taskType: data.taskType,
      projectId: data.projectId,
      contextData: data.contextData,
      options: { synchronous: true },
    });
  });

  // Hook per graceful shutdown della coda al termine del server
  server.addHook('onClose', async () => {
    await queue.stop();
  });

  // Registra rotte HTTP
  await registraRotteAi(server, { gatewayService });

  server.log.info('[AI Module] AI Layer inizializzato e rotte registrate con successo.');
};
