/**
 * Adapter per provider Anthropic (Claude).
 * Spec v2.3 §3, §10, §14.3 (WP2).
 *
 * Principi:
 * - Modello da variabile d'ambiente o configurazione, mai cablato fisso.
 * - Timeout predefinito a 120 s.
 * - Retry con backoff esponenziale e jitter solo per 429 (rate limit) e 5xx (errori transitori del server), max 3 tentativi.
 * - Nessun retry su errori 4xx (richieste malformate, auth, ecc.).
 * - Nei log MAI il contenuto testuale di prompt o output: solo durata, token, model e ID.
 * - Normalizzazione degli errori in AiError.
 */

import Anthropic from '@anthropic-ai/sdk';
import { modelloClaudePredefinito } from './claude-settings.js';
import {
  AiError,
  type AiProvider,
  type CompletionParams,
  type CompletionResult,
} from './provider.interface.js';

export interface ClaudeProviderConfig {
  apiKey?: string;
  defaultModel?: string;
  baseURL?: string;
  maxRetries?: number;
  defaultTimeoutMs?: number;
  /** Se fornito, sostituisce il client Anthropic (usato per i test con mock) */
  client?: Anthropic;
}

// Costo stimato per 1.000.000 di token in EUR (riferimento indicativo Claude 3.5 Sonnet)
const COST_PER_1M_TOKENS_IN_EUR = 2.8;
const COST_PER_1M_TOKENS_OUT_EUR = 14.0;

export class ClaudeProvider implements AiProvider {
  readonly id = 'claude' as const;
  readonly name = 'Anthropic Claude';

  private readonly client?: Anthropic;
  private readonly defaultModel: string;
  private readonly maxRetries: number;
  private readonly defaultTimeoutMs: number;

  constructor(config: ClaudeProviderConfig = {}) {
    const apiKey = config.apiKey?.trim();
    this.defaultModel = config.defaultModel || modelloClaudePredefinito();
    this.maxRetries = config.maxRetries ?? 3;
    this.defaultTimeoutMs = config.defaultTimeoutMs ?? 120_000;

    if (config.client) {
      this.client = config.client;
    } else if (apiKey) {
      this.client = new Anthropic({
        apiKey,
        baseURL: config.baseURL ?? 'https://api.anthropic.com',
        // Disabilitiamo il retry interno dell'SDK per avere controllo totale sul backoff BluMan e sui log audit
        maxRetries: 0,
      });
    }
  }

  async complete(params: CompletionParams): Promise<CompletionResult> {
    if (!this.client) {
      throw new AiError('PROVIDER_ERROR', 'Configura la chiave Claude in Impostazioni → Intelligenza artificiale.');
    }
    const timeoutMs = params.timeoutMs ?? this.defaultTimeoutMs;
    const model = this.defaultModel;
    const maxTokens = params.maxTokens ?? 4096;
    const startTime = Date.now();
    let attempt = 0;

    while (attempt < this.maxRetries) {
      attempt++;
      try {
        const response = await this.client.messages.create(
          {
            model,
            max_tokens: maxTokens,
            system: params.system,
            messages: params.messages.map((m) => ({
              role: m.role,
              content: m.content,
            })),
          },
          {
            timeout: timeoutMs,
          },
        );

        const durationMs = Date.now() - startTime;
        const tokensIn = response.usage.input_tokens || 0;
        const tokensOut = response.usage.output_tokens || 0;
        const estimatedCostEur = this.calculateEstimatedCostEur(tokensIn, tokensOut);

        // Estrazione testo dal primo content block di tipo 'text'
        const textBlock = response.content.find((c) => c.type === 'text');
        const text = textBlock ? textBlock.text : '';

        // Log tecnico di tracciamento conforme a §10: NESSUN CONTENUTO TESTUALE NEI LOG
        if (process.env.NODE_ENV !== 'test') {
          console.log(
            JSON.stringify({
              event: 'AI_CLAUDE_CALL_SUCCESS',
              model: response.model,
              durationMs,
              tokensIn,
              tokensOut,
              estimatedCostEur,
              stopReason: response.stop_reason,
              taskType: params.metadata?.taskType,
              aiRunId: params.metadata?.aiRunId,
            }),
          );
        }

        return {
          text,
          model: response.model,
          stopReason: response.stop_reason || 'end_turn',
          usage: {
            tokensIn,
            tokensOut,
            estimatedCostEur,
          },
        };
      } catch (err: any) {
        const status = err?.status;
        const isRateLimit = status === 429;
        const isTimeout =
          err?.name === 'APIConnectionTimeoutError' ||
          err?.name === 'AbortError' ||
          status === 408 ||
          status === 504;
        const isServerError = typeof status === 'number' && status >= 500 && status < 600;

        const isRetryable = (isRateLimit || isServerError || isTimeout) && attempt < this.maxRetries;

        if (isRetryable) {
          // Backoff esponenziale con jitter: 1s, 2s, 4s + random jitter (0-200ms)
          const backoffMs = Math.min(1000 * Math.pow(2, attempt - 1) + Math.random() * 200, 10_000);
          if (process.env.NODE_ENV !== 'test') {
            console.warn(
              `[ClaudeProvider] Tentativo ${attempt} fallito (status: ${status}). Riprovo tra ${Math.round(backoffMs)}ms...`,
            );
          }
          await new Promise((resolve) => setTimeout(resolve, backoffMs));
          continue;
        }

        // Se non riprovabile o tentativi esauriti, normalizza l'errore in AiError
        if (isTimeout) {
          throw new AiError(
            'PROVIDER_TIMEOUT',
            `Timeout nella risposta di Claude dopo ${timeoutMs}ms (tentativi: ${attempt})`,
            { durationMs: Date.now() - startTime, attempts: attempt },
          );
        }

        if (isRateLimit) {
          throw new AiError(
            'PROVIDER_RATE_LIMIT',
            `Superato il limite di frequenza (429) di Anthropic Claude`,
            { attempts: attempt },
          );
        }

        const message = status === 401 || status === 403
          ? 'Claude ha rifiutato la chiave o l’accesso al modello. Verifica la configurazione dello studio.'
          : `Richiesta a Claude fallita${typeof status === 'number' ? ` (HTTP ${status})` : ''}.`;
        throw new AiError('PROVIDER_ERROR', message, { status, attempts: attempt });
      }
    }

    throw new AiError('PROVIDER_ERROR', 'Tentativi esauriti senza risposta valida dal provider.');
  }

  private calculateEstimatedCostEur(tokensIn: number, tokensOut: number): number {
    const costIn = (tokensIn / 1_000_000) * COST_PER_1M_TOKENS_IN_EUR;
    const costOut = (tokensOut / 1_000_000) * COST_PER_1M_TOKENS_OUT_EUR;
    return Number((costIn + costOut).toFixed(6));
  }
}
