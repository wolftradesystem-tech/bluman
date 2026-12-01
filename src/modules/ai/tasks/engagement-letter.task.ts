/**
 * Task runner per la Lettera d'Incarico (Engagement Letter).
 * Spec v2.3 §8, §14.3 (WP9).
 *
 * Regole ferree:
 * 1. Claude riceve il contesto SENZA IMPORTI.
 * 2. Claude produce il testo utilizzando ESCLUSIVAMENTE i segnaposto di sistema:
 *    - [[SERVIZIO:id]]
 *    - [[IMPORTO:id]]
 *    - [[TOTALE]]
 *    - [[IVA]]
 * 3. Validazione deterministica:
 *    - Verifica presenza di tutti i segnaposto dei servizi inclusi.
 *    - Verifica che non compaiano simboli di valuta (€, $, £, EUR) o cifre inventate fuori dai segnaposto.
 * 4. Risoluzione dei segnaposto con gli importi reali dal tariffario/preventivo.
 */

export interface ServizioTariffario {
  id: string;
  nome: string;
  descrizione?: string;
  prezzoCentesimi: number;
}

export interface EngagementLetterContext {
  clienteNome: string;
  progettoNome: string;
  giurisdizione: string;
  servizi: ServizioTariffario[];
  aliquotaIvaPercentuale: number | null;
  condizioniTestuali?: string;
}

export interface PlaceholderValidationResult {
  valid: boolean;
  reason?: string;
  missingPlaceholders?: string[];
  illegalCurrencyDetected?: boolean;
}

export class EngagementLetterTask {
  withEconomics(text: string, servizi: ServizioTariffario[]): string {
    const righe = servizi.map(({ id }) => `- [[SERVIZIO:${id}]] · [[IMPORTO:${id}]]`);
    return [text.trim(), '', '## Compensi e IVA', '', ...righe, '', 'IVA · [[IVA]]', 'Totale · [[TOTALE]]'].join('\n');
  }

  /**
   * Prepara il contesto per il Gateway eliminando ogni riferimento numerico a importi.
   */
  preparePromptContext(context: EngagementLetterContext): Record<string, unknown> {
    const serviziElenco = context.servizi
      .map(
        (s) =>
          `- ${s.nome} (Identificativo segnaposto: [[SERVIZIO:${s.id}]])\n  Compenso previsto: [[IMPORTO:${s.id}]]`,
      )
      .join('\n');

    return {
      clienteNome: context.clienteNome,
      progettoNome: context.progettoNome,
      giurisdizione: context.giurisdizione,
      serviziElenco,
      condizioniTestuali:
        context.condizioniTestuali ||
        'Condizioni di fatturazione e pagamento da concordare.',
    };
  }

  /**
   * Valida che il testo generato da Claude rispetti le regole sui segnaposto.
   */
  validatePlaceholders(text: string, servizi: ServizioTariffario[]): PlaceholderValidationResult {
    const missing: string[] = [];

    // 1. Verifica presenza di [[TOTALE]] e [[IVA]]
    if (!text.includes('[[TOTALE]]')) missing.push('[[TOTALE]]');
    if (!text.includes('[[IVA]]')) missing.push('[[IVA]]');

    // 2. Verifica presenza segnaposto per ciascun servizio
    for (const s of servizi) {
      if (!text.includes(`[[IMPORTO:${s.id}]]`)) {
        missing.push(`[[IMPORTO:${s.id}]]`);
      }
    }

    if (missing.length > 0) {
      return {
        valid: false,
        reason: `Mancano i seguenti segnaposto obbligatori nel testo: ${missing.join(', ')}`,
        missingPlaceholders: missing,
      };
    }

    // 3. Verifica divieto simboli di valuta non ammessi nel testo generato
    // Non devono comparire simboli €, $, £ o EUR inseriti direttamente
    const currencyRegex = /(?:€|\$|£|\bEUR\b|\bUSD\b|\bGBP\b)/g;
    if (currencyRegex.test(text)) {
      return {
        valid: false,
        reason:
          'Rilevato simbolo o codice di valuta non consentito nel testo generato dall’AI. Gli importi devono usare solo i segnaposto.',
        illegalCurrencyDetected: true,
      };
    }

    const allowed = new Set(['[[TOTALE]]', '[[IVA]]', ...servizi.flatMap((s) => [
      `[[SERVIZIO:${s.id}]]`, `[[IMPORTO:${s.id}]]`,
    ])]);
    const extraneous = [...text.matchAll(/\[\[[^\]]+\]\]/g)].find(([placeholder]) => !allowed.has(placeholder));
    const prose = text.replace(/\[\[[^\]]+\]\]/g, '').replace(/^\s*\d+\.\s/gm, '');
    if (extraneous || /\d/.test(prose)) {
      return { valid: false, reason: 'Usa solo i segnaposto forniti. Evita numeri, date e percentuali nel resto del testo.' };
    }

    return { valid: true };
  }

  /**
   * Risolve i segnaposto sostituendoli con i valori economici certificati dal database.
   */
  resolvePlaceholders(text: string, context: EngagementLetterContext): string {
    let resolved = text;

    let subtotaleCentesimi = 0;
    for (const s of context.servizi) {
      subtotaleCentesimi += s.prezzoCentesimi;
      const formattedImporto = this.formatCurrency(s.prezzoCentesimi);
      resolved = resolved.replaceAll(`[[IMPORTO:${s.id}]]`, () => formattedImporto);
      resolved = resolved.replaceAll(`[[SERVIZIO:${s.id}]]`, () => s.nome);
    }

    const aliquota = context.aliquotaIvaPercentuale;
    if (aliquota === null) {
      return resolved.replaceAll('[[IVA]]', 'IVA da definire').replaceAll('[[TOTALE]]', `${this.formatCurrency(subtotaleCentesimi)} al netto dell’IVA`);
    }
    const ivaCentesimi = Math.round((subtotaleCentesimi * aliquota) / 100);
    const totaleCentesimi = subtotaleCentesimi + ivaCentesimi;

    const formattedIva =
      `${this.formatCurrency(ivaCentesimi)} (IVA ${aliquota}%)`;

    resolved = resolved.replace(/\[\[IVA\]\]/g, formattedIva);
    resolved = resolved.replace(/\[\[TOTALE\]\]/g, this.formatCurrency(totaleCentesimi));

    return resolved;
  }

  private formatCurrency(centesimi: number): string {
    const euro = (centesimi / 100).toFixed(2);
    const [intera, decimali] = euro.split('.');
    const interaConPunti = (intera ?? '0').replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    return `€ ${interaConPunti},${decimali}`;
  }
}
