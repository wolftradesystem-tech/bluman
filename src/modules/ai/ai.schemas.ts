/**
 * Schemi Zod di validazione per le rotte dell'AI Layer.
 * Spec v2.3 §6, §14.2 (WP12).
 */

import { z } from 'zod';

export const createTaskSchema = z.object({
  taskType: z.string().min(1, 'taskType obbligatorio'),
  projectId: z.string().optional().nullable(),
  contextData: z.record(z.string(), z.unknown()).optional().transform((v) => v ?? {}),
  synchronous: z.boolean().optional().transform((v) => v ?? true),
  noteOperatore: z.string().trim().max(2000).optional(),
  richiestaOperatore: z.string().trim().max(2000, 'La richiesta può contenere fino a 2.000 caratteri.').optional(),
  preanalisiOperatore: z.string().trim().max(6000, 'La preanalisi può contenere fino a 6.000 caratteri.').optional(),
  cloudConfirmation: z.string().regex(/^[a-f0-9]{64}$/).optional(),
}).refine(({ taskType, richiestaOperatore, preanalisiOperatore }) => {
  return taskType === 'STRUCTURE_ANALYSIS' || (!richiestaOperatore && !preanalisiOperatore);
}, {
  message: 'Richiesta e preanalisi sono disponibili per l’analisi societaria.',
});

export const submitApprovalSchema = z.object({
  decision: z.enum(['APPROVED', 'REJECTED', 'EDITED']),
  finalText: z.string().optional().nullable(),
  comment: z.string().optional().nullable(),
}).refine(({ decision, finalText }) => decision !== 'EDITED' || Boolean(finalText?.trim()), {
  message: 'Inserisci il testo da approvare.',
  path: ['finalText'],
});

export const createPromptSchema = z.object({
  taskType: z.string().min(1, 'taskType obbligatorio'),
  systemPrompt: z.string().min(10, 'systemPrompt deve contenere almeno 10 caratteri'),
  userPromptTemplate: z.string().min(10, 'userPromptTemplate deve contenere almeno 10 caratteri'),
  maxSensitivity: z.enum(['L0', 'L1', 'L2', 'L3']),
  outputSchema: z.record(z.string(), z.unknown()).optional().nullable(),
});

export const updatePolicySchema = z.object({
  taskType: z.string().min(1, 'taskType obbligatorio'),
  allowedProviders: z.array(z.enum(['claude', 'local'])).min(1, 'Almeno un provider ammesso'),
  maxSensitivity: z.enum(['L0', 'L1', 'L2', 'L3']),
  requireApproval: z.boolean().default(true),
});

export const updateClaudeSettingsSchema = z.object({
  model: z.string().trim().min(1).max(128).regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]*$/).nullable().optional(),
  apiKey: z.string().trim().min(12).max(512).regex(/^[!-~]+$/).nullable().optional(),
}).strict().refine(({ model, apiKey }) => model !== undefined || apiKey !== undefined);

export const grantApproverSchema = z.object({
  userId: z.string().min(1, 'userId obbligatorio'),
  taskType: z.string().optional().nullable(),
});
