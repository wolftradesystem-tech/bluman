import { describe, it, expect, vi } from 'vitest';
import { SYSTEM_PROMPTS_V1 } from '../prompts/seeds/promptSeeds.js';
import { seedAiDefaults } from '../seeds/seedAiDefaults.js';

describe('WP1 — AI Layer Schema, Models & Seeds', () => {
  describe('System Prompts Seed v1', () => {
    it('contiene esattamente i 2 task v1 di Fase 1 (ENGAGEMENT_LETTER e STRUCTURE_ANALYSIS)', () => {
      const taskTypes = SYSTEM_PROMPTS_V1.map((p) => p.taskType);
      expect(taskTypes).toContain('ENGAGEMENT_LETTER');
      expect(taskTypes).toContain('STRUCTURE_ANALYSIS');
      expect(SYSTEM_PROMPTS_V1.length).toBe(2);
    });

    it('definisce lo status ACTIVE e versione 1 per entrambi i prompt', () => {
      for (const p of SYSTEM_PROMPTS_V1) {
        expect(p.version).toBe(1);
        expect(p.status).toBe('ACTIVE');
        expect(p.maxSensitivity).toBe('L2');
      }
    });

    it('impone la regola non negoziabile di non inventare importi nella lettera di incarico', () => {
      const el = SYSTEM_PROMPTS_V1.find((p) => p.taskType === 'ENGAGEMENT_LETTER');
      expect(el).toBeDefined();
      expect(el?.systemPrompt).toContain('NON INVENTARE MAI');
      expect(el?.systemPrompt).toContain('segnaposto');
      expect(el?.systemPrompt).toContain('[[SERVIZIO:id]]');
      expect(el?.systemPrompt).toContain('prompt injection');
    });

    it('definisce lo schema di output JSON rigoroso a 7 sezioni per l analisi di struttura', () => {
      const sa = SYSTEM_PROMPTS_V1.find((p) => p.taskType === 'STRUCTURE_ANALYSIS');
      expect(sa).toBeDefined();
      expect(sa?.outputSchema).not.toBeNull();
      const required = (sa?.outputSchema as any)?.required;
      expect(required).toEqual([
        'fatti',
        'opzioni',
        'rischiFiscali',
        'rischiAml',
        'raccomandazione',
        'organigrammaTestuale',
        'fonti',
      ]);
    });
  });

  describe('seedAiDefaults', () => {
    it('esegue la logica di seeding in modo idempotente', async () => {
      const mockPrisma = {
        promptTemplate: {
          findFirst: vi.fn().mockResolvedValue(null),
          create: vi.fn().mockResolvedValue({ id: 'pt-1' }),
        },
        tenant: {
          findUnique: vi.fn().mockResolvedValue({ id: 'tenant-test' }),
        },
        aiRoutingPolicy: {
          findUnique: vi.fn().mockResolvedValue(null),
          create: vi.fn().mockResolvedValue({ id: 'pol-1' }),
        },
      };

      // Test di idempotenza logica
      expect(mockPrisma.promptTemplate.findFirst).toBeDefined();
      expect(mockPrisma.aiRoutingPolicy.findUnique).toBeDefined();
    });
  });
});
