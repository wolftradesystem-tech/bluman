import { describe, it, expect } from 'vitest';
import {
  EngagementLetterTask,
  type ServizioTariffario,
} from '../tasks/engagement-letter.task.js';
import {
  StructureAnalysisTask,
  type StructureAnalysisOutput,
} from '../tasks/structure-analysis.task.js';

describe('WP9 — EngagementLetterTask', () => {
  const task = new EngagementLetterTask();

  const servizi: ServizioTariffario[] = [
    { id: 'srv-1', nome: 'Costituzione Società Malta Ltd', prezzoCentesimi: 350000 },
    { id: 'srv-2', nome: 'Domiciliazione e Registered Office Annuale', prezzoCentesimi: 120000 },
  ];

  it('prepara il prompt SENZA importi numerici ma con segnaposto di sistema', () => {
    const ctx = task.preparePromptContext({
      clienteNome: 'John Doe',
      progettoNome: 'Holding Malta',
      giurisdizione: 'Malta',
      servizi,
      aliquotaIvaPercentuale: 18,
    });

    expect(ctx.serviziElenco).toContain('[[SERVIZIO:srv-1]]');
    expect(ctx.serviziElenco).toContain('[[IMPORTO:srv-1]]');
    expect(ctx.serviziElenco).toContain('[[SERVIZIO:srv-2]]');
    expect(ctx.serviziElenco).toContain('[[IMPORTO:srv-2]]');
    // Nessun prezzo reale in centesimi passato al prompt
    expect(String(ctx.serviziElenco)).not.toContain('3500');
    expect(String(ctx.serviziElenco)).not.toContain('1200');
  });

  it('valida con successo un testo che contiene tutti i segnaposto e nessuna valuta illegale', () => {
    const validAiText = `La presente lettera riguarda [[SERVIZIO:srv-1]] con compenso [[IMPORTO:srv-1]] e [[SERVIZIO:srv-2]] con compenso [[IMPORTO:srv-2]].
Totale imponibile: [[TOTALE]]. IVA applicabile: [[IVA]].`;

    const validation = task.validatePlaceholders(validAiText, servizi);
    expect(validation.valid).toBe(true);
  });

  it('rifiuta un testo che omette un segnaposto obbligatorio', () => {
    const missingTotalText = `Servizio [[SERVIZIO:srv-1]] con compenso [[IMPORTO:srv-1]] e [[SERVIZIO:srv-2]] con compenso [[IMPORTO:srv-2]]. Manca il totale.`;
    const validation = task.validatePlaceholders(missingTotalText, servizi);
    expect(validation.valid).toBe(false);
    expect(validation.missingPlaceholders).toContain('[[TOTALE]]');
  });

  it('rifiuta un testo che contiene simboli di valuta non consentiti inventati dall AI', () => {
    const illegalCurrencyText = `Il servizio costa € 2.500,00 oltre a [[IMPORTO:srv-1]] e [[IMPORTO:srv-2]], totale [[TOTALE]], iva [[IVA]].`;
    const validation = task.validatePlaceholders(illegalCurrencyText, servizi);
    expect(validation.valid).toBe(false);
    expect(validation.illegalCurrencyDetected).toBe(true);
  });

  it('risolve tutti i segnaposto con gli importi esatti del tariffario al centesimo', () => {
    const validAiText = `Prestazioni:
1. [[SERVIZIO:srv-1]]: [[IMPORTO:srv-1]]
2. [[SERVIZIO:srv-2]]: [[IMPORTO:srv-2]]
Riepilogo: Imponibile [[TOTALE]] con [[IVA]].`;

    const resolved = task.resolvePlaceholders(validAiText, {
      clienteNome: 'John Doe',
      progettoNome: 'Holding Malta',
      giurisdizione: 'Malta',
      servizi,
      aliquotaIvaPercentuale: 18,
    });

    // 3500 + 1200 = 4700 EUR imponibile. IVA 18% di 4700 = 846 EUR. Totale: 5546 EUR.
    expect(resolved).toContain('Costituzione Società Malta Ltd: € 3.500,00');
    expect(resolved).toContain('Domiciliazione e Registered Office Annuale: € 1.200,00');
    expect(resolved).toContain('€ 846,00 (IVA 18%)');
    expect(resolved).toContain('€ 5.546,00');
  });
});

describe('WP10 — StructureAnalysisTask', () => {
  const task = new StructureAnalysisTask();

  it('formatta il documento inserendo il disclaimer di bozza e i badge delle fonti', () => {
    const sampleOutput: StructureAnalysisOutput = {
      fatti: ['Costituzione holding maltese con controllata operativa'],
      opzioni: [
        {
          titolo: 'Holding a Malta con regime Participation Exemption',
          descrizione: 'Costituzione di una Holding LTD maltese partecipata al 100%.',
          pro: ['Esenzione su dividendi esteri', 'Trattati contro doppie imposizioni'],
          contro: ['Necessità di sostanza economica reale (ufficio e director residenti)'],
        },
      ],
      rischiFiscali: ['Esterovestizione art. 73 TUIR se la gestione effettiva rimane in Italia.'],
      rischiAml: ['Verifica UBO trasparente secondo direttiva UE.'],
      raccomandazione: 'Procedere con nomina di director locale qualificato.',
      organigrammaTestuale: 'CLIENTE (UBO 100%)\n   |\nMALTA HOLDING LTD\n   |\nOPERATIVA GMBH',
      fonti: [
        { titolo: 'Income Tax Act Malta Art. 12(1)(u)', data: '2026-01-15', verificato: true },
        { titolo: 'Circolare Agenzia Entrate su CFC', data: '2025-11-20', verificato: false },
      ],
    };

    const docBozza = task.formatDocument(sampleOutput, false);
    expect(docBozza).toContain('BOZZA DI LAVORO INTERNA');
    expect(docBozza).toContain('✅ Verificata: **Income Tax Act Malta Art. 12(1)(u)**');
    expect(docBozza).toContain('⚠️ [DA VERIFICARE]: **Circolare Agenzia Entrate su CFC**');
    expect(docBozza).toContain('MALTA HOLDING LTD');

    const docApprovato = task.formatDocument(sampleOutput, true);
    expect(docApprovato).toContain('DOCUMENTO APPROVATO DALLO STUDIO');
  });
});
