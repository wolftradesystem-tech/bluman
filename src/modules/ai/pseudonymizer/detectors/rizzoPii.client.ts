import { z } from 'zod';

const plainSegment = z.object({ t: z.string() }).strict();
const maskedSegment = z.object({
  t: z.string().min(1),
  label: z.string().regex(/^[A-Z][A-Z0-9_]*$/),
  ph: z.string().regex(/^\[[A-Z][A-Z0-9_]*_[1-9]\d*\]$/),
  src: z.enum(['modello', 'regex']),
  validated: z.boolean(),
});

const analysisSchema = z.object({
  source_text: z.string(),
  anonymized_text: z.string(),
  mapping_enabled: z.literal(true),
  excluded_tags: z.array(z.string()),
  n_entities: z.number().int().nonnegative(),
  segments: z.array(z.union([plainSegment, maskedSegment])),
});

const readinessSchema = z.object({ model_loaded: z.literal(true) });
const maximumTextLength = 24_000;

function parseLoopbackOrigin(value: string | undefined): URL | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.hostname === 'localhost') url.hostname = '127.0.0.1';
    if (url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname) &&
        !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash) {
      return url;
    }
  } catch {
    return null;
  }
  return null;
}

export type RizzoSegment = { text: string; label?: string };

export class RizzoPiiError extends Error {}

export class RizzoPiiClient {
  constructor(
    private readonly baseUrl = process.env.RIZZO_PII_BASE_URL?.trim(),
    private readonly request: typeof fetch = fetch,
  ) {}

  async status(): Promise<{ configured: boolean; available: boolean }> {
    if (!this.baseUrl) return { configured: false, available: false };
    const origin = parseLoopbackOrigin(this.baseUrl);
    if (!origin) return { configured: true, available: false };
    try {
      const response = await this.request(new URL('/health', origin), {
        redirect: 'error',
        signal: AbortSignal.timeout(2500),
      });
      return { configured: true, available: response.ok && readinessSchema.safeParse(await response.json()).success };
    } catch {
      return { configured: true, available: false };
    }
  }

  async analyze(text: string, keepAmounts: boolean): Promise<RizzoSegment[]> {
    const origin = parseLoopbackOrigin(this.baseUrl);
    if (!origin) {
      throw new RizzoPiiError('Configura Rizzo‑PII sul server oppure seleziona Ollama nella policy della bozza.');
    }
    const trimmed = text.trim();
    if (!trimmed) return [{ text }];
    if (trimmed.length > maximumTextLength) {
      throw new RizzoPiiError('Il testo supera il limite di Rizzo‑PII per questa bozza. Riduci il testo oppure usa Ollama.');
    }

    const excludedTags = keepAmounts ? ['AMOUNT'] : [];
    try {
      const response = await this.request(new URL('/analyze', origin), {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(45_000),
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: trimmed, include_mapping: true, exclude_tags: excludedTags }),
      });
      if (response.ok) {
        const result = analysisSchema.parse(await response.json());
        const segments = result.segments.map((segment) => ({
          text: segment.t, label: 'label' in segment ? segment.label : undefined,
        }));
        const masked = result.segments.filter((segment) => 'ph' in segment);
        if (result.source_text === trimmed &&
            segments.map((segment) => segment.text).join('') === trimmed &&
            result.segments.map((segment) => 'ph' in segment ? segment.ph : segment.t).join('') === result.anonymized_text &&
            masked.length === result.n_entities &&
            result.excluded_tags.length === excludedTags.length &&
            excludedTags.every((tag) => result.excluded_tags.includes(tag)) &&
            masked.every((segment) => !('label' in segment) || !excludedTags.includes(segment.label))) {
          return [
            { text: text.slice(0, text.length - text.trimStart().length) },
            ...segments,
            { text: text.slice(text.trimEnd().length) },
          ];
        }
      }
    } catch {
      // La risposta e gli errori del servizio possono contenere il testo originale.
    }
    throw new RizzoPiiError('Rizzo‑PII non ha completato il controllo. Verifica il servizio locale oppure usa Ollama.');
  }
}
