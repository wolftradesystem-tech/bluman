/**
 * Seed per i Prompt Template di sistema (v1) e le Policy di routing AI di default.
 * Spec v2.3 §AI Layer Fase 0–1 (WP1).
 *
 * Idempotente: aggiorna o inserisce senza duplicare.
 */

import { prismaAmministrativo } from '../../../util/prismaClient.js';
import { SYSTEM_PROMPTS_V1 } from '../prompts/seeds/promptSeeds.js';
import { TENANT_DEFAULT } from '../../../util/serverHelpers.js';

export async function seedAiDefaults(targetTenantId: string = TENANT_DEFAULT): Promise<{
  promptsInseriti: number;
  policyInserite: number;
}> {
  const prisma = prismaAmministrativo();
  let promptsInseriti = 0;
  let policyInserite = 0;

  // 1. Prompt template di sistema (tenantId: null)
  for (const t of SYSTEM_PROMPTS_V1) {
    const esistente = await prisma.promptTemplate.findFirst({
      where: {
        tenantId: null,
        taskType: t.taskType,
        version: t.version,
      },
    });

    if (!esistente) {
      await prisma.promptTemplate.create({
        data: {
          tenantId: null,
          taskType: t.taskType,
          version: t.version,
          status: t.status,
          systemPrompt: t.systemPrompt,
          userPromptTemplate: t.userPromptTemplate,
          outputSchema: t.outputSchema ? (t.outputSchema as any) : undefined,
          maxSensitivity: t.maxSensitivity,
          createdById: 'usr-system',
        },
      });
      promptsInseriti++;
    }
  }

  // 2. Policy di routing di default per il tenant (ENGAGEMENT_LETTER e STRUCTURE_ANALYSIS)
  // Verifica se il tenant esiste prima di collegare la policy
  const tenantEsiste = await prisma.tenant.findUnique({
    where: { id: targetTenantId },
  });

  if (tenantEsiste) {
    const defaultPolicies = [
      {
        taskType: 'ENGAGEMENT_LETTER',
        allowedProviders: ['claude'],
        maxSensitivity: 'L2',
        requireApproval: true,
      },
      {
        taskType: 'STRUCTURE_ANALYSIS',
        allowedProviders: ['claude'],
        maxSensitivity: 'L2',
        requireApproval: true,
      },
    ];

    for (const p of defaultPolicies) {
      const policyEsistente = await prisma.aiRoutingPolicy.findUnique({
        where: {
          tenantId_taskType: {
            tenantId: targetTenantId,
            taskType: p.taskType,
          },
        },
      });

      if (!policyEsistente) {
        await prisma.aiRoutingPolicy.create({
          data: {
            tenantId: targetTenantId,
            taskType: p.taskType,
            allowedProviders: p.allowedProviders,
            maxSensitivity: p.maxSensitivity,
            requireApproval: p.requireApproval,
          },
        });
        policyInserite++;
      }
    }
  }

  return { promptsInseriti, policyInserite };
}

// Esecuzione diretta se invocato come script
if (process.argv[1]?.endsWith('seedAiDefaults.ts') || process.argv[1]?.endsWith('seedAiDefaults.js')) {
  seedAiDefaults()
    .then((res) => {
      console.log(`[SEED AI] Completato: ${res.promptsInseriti} prompt e ${res.policyInserite} policy.`);
      process.exit(0);
    })
    .catch((err) => {
      console.error('[SEED AI] Errore:', err);
      process.exit(1);
    });
}
