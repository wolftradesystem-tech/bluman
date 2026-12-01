/**
 * Adapter per provider locale (Ollama / endpoint compatibile OpenAI).
 * Spec v2.3 §3, §12, §14.3 (WP3).
 *
 * Caratteristiche:
 * - Utilizza l'API OpenAI compatibile (/v1/chat/completions) di Ollama o vLLM.
 * - Endpoint configurabile tramite OLLAMA_BASE_URL (default: http://localhost:11434).
 * - Token bearer opzionale tramite OLLAMA_API_TOKEN.
 * - Health check integrato.
 * - Timeout esteso (predefinito 300 s) per gestire l'inferenza su hardware locale.
 * - Costo economico calcolato a 0.00 EUR (modello self-hosted).
 */

import {
  AiError,
  type AiProvider,
  type CompletionParams,
  type CompletionResult,
} from './provider.interface.js';

export interface LocalProviderConfig {
  baseURL?: string;
  apiToken?: string;
  defaultModel?: string;
  defaultTimeoutMs?: number;
  isEnabled?: boolean;
  /** Custom fetch per test con mock */
  fetchFn?: typeof fetch;
}

export class LocalProvider implements AiProvider {
  readonly id = 'local' as const;
  readonly name = 'Local LLM (Ollama)';

  private readonly baseURL: string;
  private readonly apiToken?: string;
  private readonly defaultModel: string;
  private readonly defaultTimeoutMs: number;
  private readonly isEnabled: boolean;
  private readonly disableThinking = process.env.OLLAMA_DISABLE_THINKING === 'true';
  private readonly fetchFn: typeof fetch;

  constructor(config: LocalProviderConfig = {}) {
    const rawBaseUrl =
      config.baseURL || process.env.OLLAMA_BASE_URL || 'http://localhost:11434';
    this.baseURL = rawBaseUrl.replace(/\/+$/, '');
    this.apiToken = config.apiToken || process.env.OLLAMA_API_TOKEN;
    this.defaultModel =
      config.defaultModel || process.env.OLLAMA_MODEL || 'llama3.3:latest';
    this.defaultTimeoutMs = config.defaultTimeoutMs ?? 300_000; // 5 minuti
    this.isEnabled = config.isEnabled ?? (process.env.OLLAMA_ENABLED === 'true');
    this.fetchFn = config.fetchFn || globalThis.fetch;
  }

  /**
   * Verifica la disponibilità del server Ollama locale.
   */
  async checkHealth(): Promise<{ ok: boolean; message?: string }> {
    if (!this.isEnabled) return { ok: false, message: 'Ollama disattivato' };
    try {
      const url = `${this.baseURL}/v1/models`;
      const headers: Record<string, string> = {};
      if (this.apiToken) {
        headers['Authorization'] = `Bearer ${this.apiToken}`;
      }

      const res = await this.fetchFn(url, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(5000),
      });

      if (!res.ok) {
        return {
          ok: false,
          message: `Ollama ha risposto con codice ${res.status}: ${res.statusText}`,
        };
      }

      const models = await res.json() as { data?: Array<{ id: string }> };
      return models.data?.some(({ id }) => id === this.defaultModel)
        ? { ok: true, message: 'Ollama raggiungibile e pronto' }
        : { ok: false, message: 'Modello configurato non disponibile in Ollama' };
    } catch (err: any) {
      return {
        ok: false,
        message: `Impossibile raggiungere Ollama su ${this.baseURL}: ${err?.message || 'Connessione rifiutata'}`,
      };
    }
  }

  async complete(params: CompletionParams): Promise<CompletionResult> {
    if (!this.isEnabled) {
      throw new AiError(
        'PROVIDER_ERROR',
        'Il provider locale (Ollama) è attualmente disabilitato in questo ambiente.',
      );
    }

    const timeoutMs = params.timeoutMs ?? this.defaultTimeoutMs;
    const model = this.defaultModel;
    const maxTokens = params.maxTokens ?? 4096;
    const temperature = params.temperature ?? 0.2;

    const messages = [
      { role: 'system', content: params.system },
      ...params.messages.map((m) => ({ role: m.role, content: m.content })),
    ];

    const endpoint = `${this.baseURL}/v1/chat/completions`;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (this.apiToken) {
      headers['Authorization'] = `Bearer ${this.apiToken}`;
    }

    const startTime = Date.now();

    try {
      const response = await this.fetchFn(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model,
          messages,
          temperature,
          max_tokens: maxTokens,
          ...(this.disableThinking ? { reasoning_effort: 'none' } : {}),
          ...(params.responseSchema ? {
            response_format: {
              type: 'json_schema',
              json_schema: { name: 'bluman_output', schema: params.responseSchema },
            },
          } : {}),
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!response.ok) {
        const status = response.status;
        const errBody = await response.text().catch(() => '');
        throw new AiError(
          'PROVIDER_ERROR',
          `Errore chiamata Ollama (${status}): ${errBody || response.statusText}`,
          { status, url: endpoint },
        );
      }

      const data = (await response.json()) as any;
      const durationMs = Date.now() - startTime;

      const choice = data?.choices?.[0];
      const text = choice?.message?.content || '';
      const stopReason = choice?.finish_reason || 'stop';

      const tokensIn = data?.usage?.prompt_tokens || 0;
      const tokensOut = data?.usage?.completion_tokens || 0;

      if (process.env.NODE_ENV !== 'test') {
        console.log(
          JSON.stringify({
            event: 'AI_LOCAL_CALL_SUCCESS',
            model,
            durationMs,
            tokensIn,
            tokensOut,
            estimatedCostEur: 0,
            stopReason,
            taskType: params.metadata?.taskType,
            aiRunId: params.metadata?.aiRunId,
          }),
        );
      }

      return {
        text,
        model: data?.model || model,
        stopReason,
        usage: {
          tokensIn,
          tokensOut,
          estimatedCostEur: 0.0, // Locale self-hosted = zero costi API
        },
      };
    } catch (err: any) {
      if (err instanceof AiError) {
        throw err;
      }

      const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
      if (isTimeout) {
        throw new AiError(
          'PROVIDER_TIMEOUT',
          `Timeout nell'inferenza locale dopo ${timeoutMs}ms`,
          { durationMs: Date.now() - startTime },
        );
      }

      throw new AiError(
        'PROVIDER_ERROR',
        `Errore di comunicazione con il server locale Ollama: ${err?.message || 'Richiesta fallita'}`,
        { url: endpoint },
      );
    }
  }
}
