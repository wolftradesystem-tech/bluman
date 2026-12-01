/**
 * Gestore della coda job asincrona con pg-boss su PostgreSQL.
 * Spec v2.3 §3, §14.3 (WP6).
 *
 * Caratteristiche:
 * - Schema dedicato 'pgboss' per isolare le tabelle della coda.
 * - Idempotenza tramite singletonKey = aiRunId nelle opzioni di send.
 * - Concorrenza limitata (default: 2 per non saturare rate limit).
 * - Spegnimento ordinato (graceful shutdown).
 *
 * Compatibile con pg-boss v12.
 * NOTA: in v12, WorkHandler<T> riceve un array Job<T>[], non un singolo job.
 */

import { PgBoss } from 'pg-boss';

export interface AiJobPayload {
  aiRunId: string;
  tenantId: string;
  projectId?: string | null;
  taskType: string;
  promptTemplateId: string;
  userId: string;
  contextData: Record<string, unknown>;
  synchronous?: boolean;
}

export interface AiQueue {
  start(): Promise<void>;
  stop(): Promise<void>;
  enqueue(payload: AiJobPayload): Promise<string>;
  registerWorker(handler: (job: { id: string; data: AiJobPayload }) => Promise<void>): Promise<void>;
}

const AI_QUEUE_NAME = 'ai-task-queue';

export class PgBossAiQueue implements AiQueue {
  private boss: PgBoss | null = null;
  private readonly connectionString: string;
  private isStarted = false;

  constructor(connectionString?: string) {
    this.connectionString =
      connectionString ||
      process.env.DIRECT_URL ||
      process.env.DATABASE_URL ||
      'postgres://localhost:5432/bluman';
  }

  async start(): Promise<void> {
    if (this.isStarted) return;

    this.boss = new PgBoss({
      connectionString: this.connectionString,
      schema: 'pgboss',
    });

    this.boss.on('error', (err: Error) => {
      console.error('[PgBossAiQueue] Errore coda pg-boss:', err);
    });

    await this.boss.start();

    // Crea la coda con i parametri di retention e retry (best-effort, potrebbe già esistere)
    await this.boss
      .createQueue(AI_QUEUE_NAME, {
        retryLimit: 1,
        expireInSeconds: 600, // 10 minuti per job
      })
      .catch(() => {
        // La coda esiste già — non è un errore
      });

    this.isStarted = true;
  }

  async stop(): Promise<void> {
    if (!this.isStarted || !this.boss) return;
    await this.boss.stop({ graceful: true, timeout: 10_000 });
    this.isStarted = false;
  }

  async enqueue(payload: AiJobPayload): Promise<string> {
    if (!this.boss || !this.isStarted) {
      await this.start();
    }

    // singletonKey = aiRunId garantisce che lo stesso aiRunId non venga accodato due volte
    const jobId = await this.boss!.send(AI_QUEUE_NAME, payload as unknown as object, {
      singletonKey: payload.aiRunId,
    });

    return jobId || payload.aiRunId;
  }

  async registerWorker(
    handler: (job: { id: string; data: AiJobPayload }) => Promise<void>,
  ): Promise<void> {
    if (!this.boss || !this.isStarted) {
      await this.start();
    }

    // In pg-boss v12, WorkHandler riceve un array di Job<T>[]
    // Per semplicità usiamo teamSize=1 così ogni invocazione gestisce un job alla volta
    await this.boss!.work<AiJobPayload>(
      AI_QUEUE_NAME,
      { localConcurrency: 2 },
      async (jobs: { id: string; data: AiJobPayload }[]) => {
        for (const job of jobs) {
          await handler({ id: job.id, data: job.data });
        }
      },
    );
  }
}

/**
 * Coda in-memory per ambienti di test o fallback rapido.
 */
export class InMemoryAiQueue implements AiQueue {
  private workerHandler: ((job: { id: string; data: AiJobPayload }) => Promise<void>) | null = null;
  private jobs: AiJobPayload[] = [];

  async start(): Promise<void> {}
  async stop(): Promise<void> {}

  async enqueue(payload: AiJobPayload): Promise<string> {
    this.jobs.push(payload);
    if (this.workerHandler) {
      // Esecuzione asincrona nel prossimo microtask
      queueMicrotask(async () => {
        try {
          await this.workerHandler!({ id: payload.aiRunId, data: payload });
        } catch (err) {
          console.error('[InMemoryAiQueue] Errore worker:', err);
        }
      });
    }
    return payload.aiRunId;
  }

  async registerWorker(
    handler: (job: { id: string; data: AiJobPayload }) => Promise<void>,
  ): Promise<void> {
    this.workerHandler = handler;
  }

  getEnqueuedJobs(): readonly AiJobPayload[] {
    return this.jobs;
  }
}
