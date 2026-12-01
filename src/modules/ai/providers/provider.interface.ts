/**
 * Interfaccia comune per i provider AI (Claude, Local/Ollama).
 * Spec v2.3 §3, §14.3 (WP2 & WP3).
 */

export type AiProviderType = 'claude' | 'local';

export type AiErrorCode =
  | 'PROVIDER_TIMEOUT'
  | 'PROVIDER_RATE_LIMIT'
  | 'PROVIDER_ERROR'
  | 'SENSITIVITY_BLOCKED'
  | 'NO_POLICY'
  | 'PSEUDONYMIZATION_LEAK'
  | 'BUDGET_EXCEEDED'
  | 'SCHEMA_VALIDATION_FAILED';

export class AiError extends Error {
  constructor(
    public readonly code: AiErrorCode,
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'AiError';
  }
}

export interface AiChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface CompletionParams {
  system: string;
  messages: AiChatMessage[];
  maxTokens?: number;
  responseSchema?: Record<string, unknown>;
  temperature?: number;
  timeoutMs?: number;
  metadata?: {
    tenantId: string;
    projectId?: string | null;
    taskType: string;
    aiRunId?: string;
  };
}

export interface CompletionUsage {
  tokensIn: number;
  tokensOut: number;
  estimatedCostEur?: number;
}

export interface CompletionResult {
  text: string;
  usage: CompletionUsage;
  model: string;
  stopReason: string;
}

export interface AiProvider {
  readonly id: AiProviderType;
  readonly name: string;

  /**
   * Esegue una richiesta di completamento con timeout e retry esponenziale (solo su 429 e 5xx).
   */
  complete(params: CompletionParams): Promise<CompletionResult>;
}
