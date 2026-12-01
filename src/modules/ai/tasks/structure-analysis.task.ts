/**
 * Task runner per l'Analisi di Struttura Societaria.
 * Spec v2.3 §9, §14.3 (WP10).
 *
 * Caratteristiche:
 * - Input strutturato su obiettivi, soggetti, giurisdizioni, attività e fonti normative fornite.
 * - Validazione JSON conforme allo schema fisso a 7 sezioni:
 *   1. Fatti
 *   2. Opzioni di struttura (titolo, descrizione, pro, contro)
 *   3. Rischi fiscali
 *   4. Rischi AML / Compliance
 *   5. Raccomandazione dello studio
 *   6. Organigramma testuale
 *   7. Fonti normative con riscontro data
 * - Marcatura automatica "DA VERIFICARE" per affermazioni prive di fonte validata.
 * - Watermark permanente "BOZZA DI LAVORO INTERNA" finché non approvato.
 */

import { z } from 'zod';

export interface NormativeSource {
  id?: string;
  titolo: string;
  riferimento?: string;
  url?: string;
  consultedAt?: string;
}

export interface StructureAnalysisInput {
  obiettivi: string[];
  soggettiERuoli: Array<{ nome: string; ruolo: string; residenza?: string }>;
  giurisdizioni: string[];
  attivita: string;
  vincoli?: string;
  fonti?: NormativeSource[];
  richiestaOperatore?: string;
  preanalisiOperatore?: string;
}

export interface StructureAnalysisOutput {
  fatti: string[];
  opzioni: Array<{
    titolo: string;
    descrizione: string;
    pro: string[];
    contro: string[];
  }>;
  rischiFiscali: string[];
  rischiAml: string[];
  raccomandazione: string;
  organigrammaTestuale: string;
  fonti: Array<{
    titolo: string;
    riferimento?: string;
    data: string;
    verificato: boolean;
  }>;
}

const outputSchema = z.object({
  fatti: z.array(z.string()),
  opzioni: z.array(z.object({ titolo: z.string(), descrizione: z.string(), pro: z.array(z.string()), contro: z.array(z.string()) })),
  rischiFiscali: z.array(z.string()),
  rischiAml: z.array(z.string()),
  raccomandazione: z.string(),
  organigrammaTestuale: z.string(),
  fonti: z.array(z.object({ titolo: z.string(), riferimento: z.string().optional(), data: z.string(), verificato: z.boolean() })),
});

export const structureAnalysisJsonSchema = z.toJSONSchema(outputSchema);

const analysisPoint = z.string().max(65);
const analysisPoints = z.array(analysisPoint).max(2);
export const localStructureAnalysisJsonSchema = z.toJSONSchema(outputSchema.extend({
  fatti: analysisPoints,
  opzioni: z.array(outputSchema.shape.opzioni.element.extend({
    titolo: z.string().max(55),
    descrizione: z.string().max(130),
    pro: z.array(analysisPoint).max(1),
    contro: z.array(analysisPoint).max(1),
  })).max(3),
  rischiFiscali: analysisPoints,
  rischiAml: analysisPoints,
  raccomandazione: z.string().max(220),
  organigrammaTestuale: analysisPoint,
  fonti: z.array(outputSchema.shape.fonti.element.extend({
    titolo: analysisPoint,
    riferimento: z.string().max(95).optional(),
    data: z.string().max(20),
  })).max(2),
}));

const shortText = z.string().trim().min(1).max(140);
const localOutlineSchema = z.object({
  opzione: shortText,
  descrizione: shortText,
  vantaggio: shortText,
  criticita: shortText,
  rischioFiscale: shortText,
  rischioAml: shortText,
  raccomandazione: shortText,
  organigramma: shortText,
});

export const localOutlineJsonSchema = z.toJSONSchema(localOutlineSchema);

export class StructureAnalysisTask {
  readonly exampleOutput: StructureAnalysisOutput = {
    fatti: ['fatto'], opzioni: [{ titolo: 'titolo', descrizione: 'descrizione', pro: ['vantaggio'], contro: ['criticità'] }],
    rischiFiscali: ['DA VERIFICARE'], rischiAml: ['DA VERIFICARE'],
    raccomandazione: 'raccomandazione preliminare', organigrammaTestuale: 'struttura proposta', fonti: [],
  };

  readOutput(text: string): StructureAnalysisOutput | null {
    try {
      const raw = this.parseJson(text);
      const result = outputSchema.safeParse(raw);
      if (!result.success) return null;
      // Le fonti suggerite dal modello sono da verificare in sede di revisione.
      return { ...result.data, fonti: result.data.fonti.map((source) => ({ ...source, verificato: false })) };
    } catch {
      return null;
    }
  }

  readLocalOutline(text: string, context: Record<string, unknown>): StructureAnalysisOutput | null {
    try {
      const result = localOutlineSchema.safeParse(this.parseJson(text));
      if (!result.success) return null;
      const { opzione, descrizione, vantaggio, criticita, rischioFiscale, rischioAml, raccomandazione, organigramma } = result.data;
      return {
        fatti: [
          `Oggetto della pratica — ${String(context.obiettivi).replace(/^• /, '')}`,
          ...(context.giurisdizioni ? [`Giurisdizione — ${String(context.giurisdizioni)}`] : []),
          `Attività — ${String(context.attivita)}`,
        ],
        opzioni: [{ titolo: opzione, descrizione, pro: [vantaggio], contro: [criticita] }],
        rischiFiscali: [`DA VERIFICARE — ${rischioFiscale}`],
        rischiAml: [`DA VERIFICARE — ${rischioAml}`],
        raccomandazione,
        organigrammaTestuale: organigramma,
        fonti: [],
      };
    } catch {
      return null;
    }
  }

  private parseJson(text: string): unknown {
    return JSON.parse(text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));
  }

  preparePromptContext(input: StructureAnalysisInput): Record<string, unknown> {
    const soggettiStr = input.soggettiERuoli
      .map((s) => `- ${s.nome}: ruolo ${s.ruolo}${s.residenza ? ` (residenza/sede: ${s.residenza})` : ''}`)
      .join('\n');

    const fontiStr =
      input.fonti && input.fonti.length > 0
        ? input.fonti
            .map(
              (f) =>
                `- ${f.titolo} (Rif: ${f.riferimento || 'da precisare'}, Consultato il: ${f.consultedAt || 'data assente'})`,
            )
            .join('\n')
        : 'Nessuna fonte inserita nel registro. Marca come DA VERIFICARE le affermazioni normative prive di riscontro.';

    return {
      obiettivi: input.obiettivi.map((o) => `• ${o}`).join('\n'),
      soggettiERuoli: soggettiStr,
      giurisdizioni: input.giurisdizioni.join(', '),
      attivita: input.attivita,
      vincoli: input.vincoli || 'Nessun vincolo particolare specificato.',
      fontiRegistrate: fontiStr,
      ...(input.richiestaOperatore && { richiestaOperatore: input.richiestaOperatore }),
      ...(input.preanalisiOperatore && { preanalisiOperatore: input.preanalisiOperatore }),
    };
  }

  /**
   * Converte il JSON validato in un documento formattato con disclaimer e marcatura DA VERIFICARE.
   */
  formatDocument(data: StructureAnalysisOutput, isApproved = false): string {
    const headerWatermark = isApproved
      ? 'DOCUMENTO APPROVATO DALLO STUDIO'
      : '⚠️ BOZZA DI LAVORO INTERNA — NON DIVULGARE AL CLIENTE PRIMA DELL’APPROVAZIONE';

    const opzioniText = data.opzioni
      .map(
        (o, idx) => `
### Opzione ${idx + 1}: ${o.titolo}
${o.descrizione}

**Vantaggi (PRO):**
${o.pro.map((p) => `- ${p}`).join('\n')}

**Criticità (CONTRO):**
${o.contro.map((c) => `- ${c}`).join('\n')}`,
      )
      .join('\n\n');

    const fontiText = data.fonti
      .map((f) => {
        const badge = f.verificato ? '✅ Verificata' : '⚠️ [DA VERIFICARE]';
        return `- ${badge}: **${f.titolo}** (${f.riferimento || 'Rif. generale'}) — Data: ${f.data}`;
      })
      .join('\n');

    return `# ANALISI DI STRUTTURA SOCIETARIA PRELIMINARE
*${headerWatermark}*

---

## 1. Quadro dei Fatti ed Esigenze
${data.fatti.map((f) => `- ${f}`).join('\n')}

## 2. Opzioni di Strutturazione Valutate
${opzioniText}

## 3. Analisi dei Rischi Fiscali
${data.rischiFiscali.map((r) => `- ${r}`).join('\n')}

## 4. Presidi di Compliance AML & Sostanza Economica
${data.rischiAml.map((a) => `- ${a}`).join('\n')}

## 5. Raccomandazione Conclusiva dello Studio
${data.raccomandazione}

## 6. Schema Partecipativo ed Organigramma
\`\`\`
${data.organigrammaTestuale}
\`\`\`

## 7. Registro Fonti e Riferimenti Normativi
${fontiText || 'Fonti da individuare e verificare durante la revisione.'}

---
*Documento generato dall'AI Layer di BluMan con supervisione professionale.*
`;
  }
}
