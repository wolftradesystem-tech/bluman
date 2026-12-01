import { describe, it, expect, vi } from 'vitest';
import { LocalProvider } from '../providers/local.provider.js';
import { AiError } from '../providers/provider.interface.js';

describe('WP3 — LocalProvider (Ollama / OpenAI Compatible)', () => {
  it('esegue health check con esito positivo', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ data: [{ id: 'llama3.3:latest' }] }),
    });

    const provider = new LocalProvider({
      baseURL: 'http://localhost:11434',
      defaultModel: 'llama3.3:latest',
      isEnabled: true,
      fetchFn: mockFetch as any,
    });

    const health = await provider.checkHealth();
    expect(health.ok).toBe(true);
    expect(health.message).toContain('pronto');
    expect(mockFetch).toHaveBeenCalledWith(
      'http://localhost:11434/v1/models',
      expect.objectContaining({ method: 'GET' }),
    );
  });

  it('esegue una chiamata di inferenza con costo pari a zero e formato compatibile OpenAI', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        id: 'chatcmpl-123',
        model: 'llama3.3:latest',
        choices: [
          {
            message: {
              role: 'assistant',
              content: '{"fatti":["Fatto 1"],"opzioni":[]}',
            },
            finish_reason: 'stop',
          },
        ],
        usage: {
          prompt_tokens: 300,
          completion_tokens: 150,
        },
      }),
    });

    const provider = new LocalProvider({
      baseURL: 'http://localhost:11434',
      defaultModel: 'llama3.3:latest',
      fetchFn: mockFetch as any,
      isEnabled: true,
    });

    const res = await provider.complete({
      system: 'Sei un analista',
      messages: [{ role: 'user', content: 'Analizza dati' }],
    });

    expect(res.text).toBe('{"fatti":["Fatto 1"],"opzioni":[]}');
    expect(res.model).toBe('llama3.3:latest');
    expect(res.usage.tokensIn).toBe(300);
    expect(res.usage.tokensOut).toBe(150);
    expect(res.usage.estimatedCostEur).toBe(0.0); // Costo zero per LLM locale
  });

  it('intercetta il timeout e solleva PROVIDER_TIMEOUT', async () => {
    const timeoutErr: any = new Error('The operation was aborted');
    timeoutErr.name = 'TimeoutError';

    const mockFetch = vi.fn().mockRejectedValue(timeoutErr);

    const provider = new LocalProvider({
      baseURL: 'http://localhost:11434',
      fetchFn: mockFetch as any,
      isEnabled: true,
    });

    await expect(
      provider.complete({
        system: 'Sys',
        messages: [{ role: 'user', content: 'Slow task' }],
      }),
    ).rejects.toThrow(AiError);
  });
});
