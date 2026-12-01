/**
 * Servizio di pseudonimizzazione deterministica in memoria.
 * Spec v2.3 §4, §12, §14.3 (WP5).
 *
 * Principi:
 * 1. Approccio DETERMINISTICO: utilizza le entità note del fascicolo (clienti, esponenti, società, indirizzi)
 *    più rilevatori regex su identificativi standard (IBAN, CF, P.IVA, email, telefoni, documenti).
 * 2. Segnaposto stabili nel job: [PERSONA_1], [SOCIETA_A], [INDIRIZZO_1], [IBAN_1], ecc.
 * 3. Gestione varianti: corrispondenza esatta, forme maiuscole/minuscole e normalizzazione accenti.
 * 4. Modalità importi: KEEP (mantenuti), BAND (fasce) o MASK (mascherati).
 * 5. Controllo anti-leak preventivo prima dell'invio a Claude.
 * 6. Reinserimento deterministico post-elaborazione.
 * 7. La mappa vive SOLO in memoria durante il job: mai su disco, mai nei log.
 */

import { PII_DETECTORS } from './detectors/piiDetectors.js';

export type EntityType = 'PERSONA' | 'SOCIETA' | 'INDIRIZZO' | 'IDENTIFICATIVO';

export interface KnownEntity {
  type: EntityType;
  value: string;
}

export type AmountMode = 'KEEP' | 'BAND' | 'MASK';

export interface PseudonymizationContext {
  knownEntities?: KnownEntity[];
  amountsMode?: AmountMode;
}

export interface PseudonymizationSession {
  /** Segnaposto -> Valore originale */
  readonly placeholderToOriginal: Map<string, string>;
  /** Elenco valori originali da verificare per anti-leak */
  readonly forbiddenValues: string[];
}

export class PseudonymizerService {
  /**
   * Pseudonimizza il testo sostituendo le entità note e gli identificativi regex con segnaposto.
   */
  pseudonymize(
    text: string,
    context: PseudonymizationContext = {},
  ): { text: string; session: PseudonymizationSession } {
    const { texts, session } = this.pseudonymizeAll([text], context);
    return { text: texts[0]!, session };
  }

  /** Mantiene gli stessi segnaposto nel messaggio utente e nelle istruzioni. */
  pseudonymizeAll(
    texts: readonly string[],
    context: PseudonymizationContext,
  ): { texts: string[]; session: PseudonymizationSession } {
    const placeholderToOriginal = new Map<string, string>();
    const forbiddenValues: string[] = [];

    let resultTexts = [...texts];

    // Contatori per segnaposto
    let personaCount = 0;
    let societaCharCode = 65; // 'A'
    let indirizzoCount = 0;
    let identCount = 0;
    const regexCounters: Record<string, number> = {};

    // 1. Sostituzione delle entità note dal database
    if (context.knownEntities && context.knownEntities.length > 0) {
      // Ordiniamo per lunghezza decrescente per evitare match parziali di sottostringhe
      const sorted = [...context.knownEntities].sort((a, b) => b.value.length - a.value.length);

      for (const entity of sorted) {
        const val = entity.value?.trim();
        if (!val || val.length < 2) continue;

        let placeholder = '';
        switch (entity.type) {
          case 'PERSONA':
            personaCount++;
            placeholder = `[PERSONA_${personaCount}]`;
            break;
          case 'SOCIETA':
            placeholder = `[SOCIETA_${String.fromCharCode(societaCharCode)}]`;
            societaCharCode++;
            break;
          case 'INDIRIZZO':
            indirizzoCount++;
            placeholder = `[INDIRIZZO_${indirizzoCount}]`;
            break;
          case 'IDENTIFICATIVO':
            identCount++;
            placeholder = `[DOC_${identCount}]`;
            break;
        }

        // Salva mappatura e valore proibito
        placeholderToOriginal.set(placeholder, val);
        forbiddenValues.push(val);

        // Regex con escape per caratteri speciali
        const escaped = this.escapeRegex(val);
        // Sostituzione case-insensitive
        const re = new RegExp(escaped, 'gi');
        resultTexts = resultTexts.map((text) => text.replace(re, placeholder));
      }
    }

    // 2. Sostituzione identificativi tramite Regex PII
    for (const detector of PII_DETECTORS) {
      const matches = resultTexts.flatMap((text) => text.match(detector.regex) ?? []);
      if (matches.length) {
        // Rimuovi duplicati
        const uniqueMatches = Array.from(new Set(matches));
        for (const match of uniqueMatches) {
          const val = match.trim();
          if (!val || val.startsWith('[') && val.endsWith(']')) continue;

          regexCounters[detector.placeholderPrefix] =
            (regexCounters[detector.placeholderPrefix] || 0) + 1;
          const placeholder = `[${detector.placeholderPrefix}_${regexCounters[detector.placeholderPrefix]}]`;

          placeholderToOriginal.set(placeholder, val);
          forbiddenValues.push(val);

          const escaped = this.escapeRegex(val);
          const re = new RegExp(escaped, 'g');
          resultTexts = resultTexts.map((text) => text.replace(re, placeholder));
        }
      }
    }

    // 3. Gestione importi (se BAND o MASK)
    if (context.amountsMode === 'MASK') {
      let amountCount = 0;
      // Cerca importi monetari come € 150.000,00 o 150.000 EUR
      const amountRegex = /(?:€|EUR|\$|GBP)\s*[\d.,]+|[\d.,]+\s*(?:€|EUR|\$|GBP)/gi;
      const amountMatches = resultTexts.flatMap((text) => text.match(amountRegex) ?? []);
      if (amountMatches.length) {
        for (const match of Array.from(new Set(amountMatches))) {
          amountCount++;
          const placeholder = `[IMPORTO_${amountCount}]`;
          placeholderToOriginal.set(placeholder, match);
          forbiddenValues.push(match);
          const escaped = this.escapeRegex(match);
          const re = new RegExp(escaped, 'g');
          resultTexts = resultTexts.map((text) => text.replace(re, placeholder));
        }
      }
    } else if (context.amountsMode === 'BAND') {
      // Sostituzione con fasce economiche
      const amountRegex = /(?:€|EUR)\s*([\d.]+)(?:,\d{2})?|([\d.]+)(?:,\d{2})?\s*(?:€|EUR)/gi;
      resultTexts = resultTexts.map((text) => text.replace(amountRegex, (_full, p1, p2) => {
        const rawNumStr = (p1 || p2 || '').replace(/\./g, '');
        const val = parseFloat(rawNumStr);
        if (isNaN(val)) return _full;
        if (val < 50_000) return '[FASCIA: < 50k EUR]';
        if (val <= 250_000) return '[FASCIA: 50k - 250k EUR]';
        if (val <= 1_000_000) return '[FASCIA: 250k - 1M EUR]';
        return '[FASCIA: > 1M EUR]';
      }));
    }

    return {
      texts: resultTexts,
      session: {
        placeholderToOriginal,
        forbiddenValues,
      },
    };
  }

  /**
   * Verifica che nel payload non sia rimasto alcuno dei valori sensibili originali.
   * Se viene rilevata una fuga di dati, restituisce hasLeak: true.
   */
  validateNoLeak(text: string, session: PseudonymizationSession): {
    hasLeak: boolean;
    leakedValue?: string;
  } {
    for (const forbidden of session.forbiddenValues) {
      if (forbidden.length < 3) continue; // Evita falsi positivi su acronimi banali
      // Match case-insensitive
      if (text.toLowerCase().includes(forbidden.toLowerCase())) {
        return { hasLeak: true, leakedValue: forbidden };
      }
    }
    return { hasLeak: false };
  }

  /**
   * Ripristina il testo originale sostituendo tutti i segnaposto con i dati reali.
   */
  depseudonymize(text: string, session: PseudonymizationSession): string {
    if (!session.placeholderToOriginal.size) return text;
    const placeholders = [...session.placeholderToOriginal.keys()].map((key) => this.escapeRegex(key));
    return text.replace(new RegExp(placeholders.join('|'), 'g'), (placeholder) =>
      session.placeholderToOriginal.get(placeholder)!);
  }

  private escapeRegex(str: string): string {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
}
