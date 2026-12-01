import { describe, it, expect, vi } from 'vitest';
import { ClaudeProvider } from '../providers/claude.provider.js';
import { AiError } from '../providers/provider.interface.js';

describe('WP2 — ClaudeProvider (Anthropic)', () => {
  it('segnala la chiave mancante prima di effettuare richieste HTTP', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'chiave-globale-di-prova');
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    try {
      const provider = new ClaudeProvider();
      await expect(provider.complete({
        system: 'Sys',
        messages: [{ role: 'user', content: 'Prepara bozza' }],
      })).rejects.toThrow('Configura la chiave Claude in Impostazioni');
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  });

  it('esegue una chiamata con successo calcolando token e costo stimato in EUR', async () => {
    const mockMessagesCreate = vi.fn().mockResolvedValue({
      id: 'msg_123',
      model: 'claude-3-5-sonnet-20241022',
      content: [{ type: 'text', text: 'Gentile Cliente, la presente per confermare...' }],
      stop_reason: 'end_turn',
      usage: {
        input_tokens: 500,
        output_tokens: 200,
      },
    });

    const mockClient: any = {
      messages: {
        create: mockMessagesCreate,
      },
    };

    const provider = new ClaudeProvider({
      client: mockClient,
      defaultModel: 'claude-3-5-sonnet-20241022',
    });

    const result = await provider.complete({
      system: 'Sei un assistente legale.',
      messages: [{ role: 'user', content: 'Prepara bozza' }],
    });

    expect(result.text).toBe('Gentile Cliente, la presente per confermare...');
    expect(result.model).toBe('claude-3-5-sonnet-20241022');
    expect(result.usage.tokensIn).toBe(500);
    expect(result.usage.tokensOut).toBe(200);
    // Costo: (500 / 1M * 2.8) + (200 / 1M * 14.0) = 0.0014 + 0.0028 = 0.0042
    expect(result.usage.estimatedCostEur).toBeCloseTo(0.0042, 4);

    expect(mockMessagesCreate).toHaveBeenCalledTimes(1);
  });

  it('esegue retry esponenziale su errore 429 (rate limit) e poi ha successo', async () => {
    const error429: any = new Error('Rate limit exceeded');
    error429.status = 429;

    const mockMessagesCreate = vi
      .fn()
      .mockRejectedValueOnce(error429)
      .mockResolvedValueOnce({
        id: 'msg_456',
        model: 'claude-3-5-sonnet-20241022',
        content: [{ type: 'text', text: 'Risposta dopo retry' }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 100, output_tokens: 50 },
      });

    const mockClient: any = { messages: { create: mockMessagesCreate } };
    const provider = new ClaudeProvider({ client: mockClient, maxRetries: 3 });

    const result = await provider.complete({
      system: 'Sys',
      messages: [{ role: 'user', content: 'Hello' }],
    });

    expect(result.text).toBe('Risposta dopo retry');
    expect(mockMessagesCreate).toHaveBeenCalledTimes(2);
  });

  it('NON esegue retry su errori 4xx (es. 400 Bad Request) e solleva PROVIDER_ERROR', async () => {
    const error400: any = new Error('Invalid prompt structure');
    error400.status = 400;

    const mockMessagesCreate = vi.fn().mockRejectedValue(error400);
    const mockClient: any = { messages: { create: mockMessagesCreate } };
    const provider = new ClaudeProvider({ client: mockClient, maxRetries: 3 });

    await expect(
      provider.complete({
        system: 'Sys',
        messages: [{ role: 'user', content: 'Test' }],
      }),
    ).rejects.toThrow(AiError);

    // Chiamato esattamente 1 volta: nessun retry su 4xx
    expect(mockMessagesCreate).toHaveBeenCalledTimes(1);
  });

  it('normalizza il timeout in AiError con codice PROVIDER_TIMEOUT', async () => {
    const timeoutErr: any = new Error('Request timed out');
    timeoutErr.name = 'APIConnectionTimeoutError';
    timeoutErr.status = 408;

    const mockMessagesCreate = vi.fn().mockRejectedValue(timeoutErr);
    const mockClient: any = { messages: { create: mockMessagesCreate } };
    const provider = new ClaudeProvider({ client: mockClient, maxRetries: 1 });

    try {
      await provider.complete({
        system: 'Sys',
        messages: [{ role: 'user', content: 'Test' }],
      });
      expect.fail('Dovrebbe lanciare errore');
    } catch (err: any) {
      expect(err).toBeInstanceOf(AiError);
      expect(err.code).toBe('PROVIDER_TIMEOUT');
    }
  });
});
