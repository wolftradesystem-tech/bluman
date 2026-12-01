/**
 * Servizio per la gestione della libreria dei Prompt Template.
 * Spec v2.3 §7, §14.3 (WP8).
 *
 * Regole:
 * - Ogni prompt è versionato e immutabile una volta attivato.
 * - Per modificare un prompt si crea una nuova versione (stato DRAFT).
 * - L'attivazione di una versione imposta a ARCHIVED la versione attiva precedente.
 * - Un solo prompt ACTIVE per task e tenant; ripiego trasparente sul template di sistema se il tenant non ne ha uno personalizzato.
 */

import { prisma, prismaAmministrativo } from '../../../util/prismaClient.js';

export interface PromptTemplateDto {
  id: string;
  tenantId: string | null;
  taskType: string;
  version: number;
  status: 'DRAFT' | 'ACTIVE' | 'ARCHIVED';
  systemPrompt: string;
  userPromptTemplate: string;
  outputSchema: Record<string, unknown> | null;
  maxSensitivity: string;
  createdAt: Date;
  createdById: string;
}

export class PromptService {
  /**
   * Recupera il prompt template ACTIVE per il tenant e taskType specificato.
   * Se il tenant non ha una propria versione attiva, ricade sul template di sistema (tenantId: null).
   */
  async getActivePrompt(
    tenantId: string,
    taskType: string,
  ): Promise<PromptTemplateDto | null> {
    // 1. Cerca prompt personalizzato dello studio
    const customPrompt = await prisma.promptTemplate.findFirst({
      where: {
        tenantId,
        taskType,
        status: 'ACTIVE',
      },
      orderBy: { version: 'desc' },
    });

    if (customPrompt) {
      return this.toDto(customPrompt);
    }

    // 2. Ripiego sul template di sistema (tenantId: null)
    const systemPrompt = await prisma.promptTemplate.findFirst({
      where: {
        tenantId: null,
        taskType,
        status: 'ACTIVE',
      },
      orderBy: { version: 'desc' },
    });

    return systemPrompt ? this.toDto(systemPrompt) : null;
  }

  /**
   * Crea una nuova versione di template (stato DRAFT).
   */
  async createDraft(params: {
    tenantId: string;
    taskType: string;
    systemPrompt: string;
    userPromptTemplate: string;
    outputSchema?: Record<string, unknown> | null;
    maxSensitivity: string;
    createdById: string;
  }): Promise<PromptTemplateDto> {
    // Calcola prossima versione per il tenant/taskType
    const ultima = await prisma.promptTemplate.findFirst({
      where: {
        tenantId: params.tenantId,
        taskType: params.taskType,
      },
      orderBy: { version: 'desc' },
      select: { version: true },
    });

    const nextVersion = (ultima?.version ?? 0) + 1;

    const created = await prisma.promptTemplate.create({
      data: {
        tenantId: params.tenantId,
        taskType: params.taskType,
        version: nextVersion,
        status: 'DRAFT',
        systemPrompt: params.systemPrompt,
        userPromptTemplate: params.userPromptTemplate,
        outputSchema: params.outputSchema ? (params.outputSchema as any) : undefined,
        maxSensitivity: params.maxSensitivity,
        createdById: params.createdById,
      },
    });

    return this.toDto(created);
  }

  /**
   * Attiva una versione di prompt: archivia la precedente versione attiva per il tenant.
   */
  async activatePrompt(id: string, tenantId: string): Promise<PromptTemplateDto> {
    const template = await prisma.promptTemplate.findFirst({
      where: { id, tenantId },
    });

    if (!template) {
      throw new Error(`Template prompt «${id}» non trovato per il tenant.`);
    }

    // Archivia versioni precedenti attive
    await prisma.promptTemplate.updateMany({
      where: {
        tenantId,
        taskType: template.taskType,
        status: 'ACTIVE',
      },
      data: { status: 'ARCHIVED' },
    });

    // Attiva la nuova versione
    const updated = await prisma.promptTemplate.update({
      where: { id },
      data: { status: 'ACTIVE' },
    });

    return this.toDto(updated);
  }

  /**
   * Elenco versioni per tenant e taskType.
   */
  async listPrompts(tenantId: string, taskType?: string): Promise<PromptTemplateDto[]> {
    const where: any = {
      OR: [{ tenantId }, { tenantId: null }],
    };
    if (taskType) {
      where.taskType = taskType;
    }

    const items = await prisma.promptTemplate.findMany({
      where,
      orderBy: [{ taskType: 'asc' }, { version: 'desc' }],
    });

    return items.map((i) => this.toDto(i));
  }

  private toDto(record: any): PromptTemplateDto {
    return {
      id: record.id,
      tenantId: record.tenantId,
      taskType: record.taskType,
      version: record.version,
      status: record.status as any,
      systemPrompt: record.systemPrompt,
      userPromptTemplate: record.userPromptTemplate,
      outputSchema: record.outputSchema as any,
      maxSensitivity: record.maxSensitivity,
      createdAt: record.createdAt,
      createdById: record.createdById,
    };
  }
}
