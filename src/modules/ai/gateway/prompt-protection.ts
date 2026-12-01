import { RizzoPiiClient, RizzoPiiError, type RizzoSegment } from '../pseudonymizer/detectors/rizzoPii.client.js';
import { PseudonymizerService, type KnownEntity } from '../pseudonymizer/pseudonymizer.service.js';

export interface TaskPrompts {
  system: string;
  user: string;
}

export const promptProtectionBlocked = 'Rilevati dati identificativi anche dopo il mascheramento. Usa Ollama per questa bozza.';

export async function protectPrompts(
  prompts: TaskPrompts,
  options: { knownEntities: KnownEntity[]; keepAmounts: boolean },
  pseudonymizer: PseudonymizerService,
  rizzo: RizzoPiiClient,
): Promise<{ prompts: TaskPrompts; restore(text: string): string; forLetterValidation(text: string): string }> {
  const { texts, session } = pseudonymizer.pseudonymizeAll([prompts.system, prompts.user], {
    knownEntities: options.knownEntities,
    amountsMode: options.keepAmounts ? 'KEEP' : 'MASK',
  });
  if (texts.some((text) => pseudonymizer.validateNoLeak(text, session).hasLeak)) {
    throw new RizzoPiiError(promptProtectionBlocked);
  }

  const mapping = new Map<string, string>();
  const byOriginal = new Map<string, string>();
  const amountPlaceholders = new Set<string>();
  let nextId = 0;
  const [systemSegments, userSegments] = await Promise.all([
    rizzo.analyze(texts[0]!, options.keepAmounts),
    rizzo.analyze(texts[1]!, options.keepAmounts),
  ]);
  const mask = (segments: RizzoSegment[]) => segments.map(({ text, label }) => {
    if (!label) return text;
    let placeholder = byOriginal.get(text);
    if (!placeholder) {
      do {
        placeholder = `[RIZZO_${++nextId}]`;
      } while (texts.some((source) => source.includes(placeholder!)));
      mapping.set(placeholder, text);
      byOriginal.set(text, placeholder);
    }
    if (label === 'AMOUNT') amountPlaceholders.add(placeholder);
    return placeholder;
  }).join('');
  const system = mask(systemSegments);
  const user = mask(userSegments);

  // Controlla le occorrenze residue anche se il modello le ha rilevate in un solo messaggio.
  const unmasked = [systemSegments, userSegments].map((segments) =>
    segments.map(({ text, label }) => label ? '\n' : text).join(''));
  for (const original of byOriginal.keys()) {
    if (original.length < 3 || /\[[A-Z_]+_[A-Z0-9]+\]/.test(original)) continue;
    const escaped = original.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const wholeValue = new RegExp(`(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`, 'iu');
    if (unmasked.some((text) => wholeValue.test(text))) throw new RizzoPiiError(promptProtectionBlocked);
  }

  return {
    prompts: { system, user },
    restore: (text) => pseudonymizer.depseudonymize(
      text.replace(/\[RIZZO_\d+\]/g, (placeholder) => mapping.get(placeholder) ?? placeholder),
      session,
    ),
    forLetterValidation: (text) => text.replace(/\[[A-Z_]+_[A-Z0-9]+\]/g, (placeholder) => {
      const isRizzoEntity = mapping.has(placeholder) && !amountPlaceholders.has(placeholder);
      const isKnownEntity = session.placeholderToOriginal.has(placeholder) && !placeholder.startsWith('[IMPORTO_');
      return isRizzoEntity || isKnownEntity ? '' : placeholder;
    }),
  };
}
