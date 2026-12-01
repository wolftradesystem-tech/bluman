import { describe, it, expect } from 'vitest';
import {
  PseudonymizerService,
  type KnownEntity,
} from '../pseudonymizer/pseudonymizer.service.js';

describe('WP5 — PseudonymizerService (§4, §14.3)', () => {
  const service = new PseudonymizerService();

  it('sostituisce entità note con segnaposto stabili e supporta varianti maiuscole/minuscole', () => {
    const knownEntities: KnownEntity[] = [
      { type: 'PERSONA', value: 'Maria Grazia De Luca' },
      { type: 'SOCIETA', value: 'Bluecode Solutions Ltd' },
      { type: 'INDIRIZZO', value: 'Tower Road 45, Sliema, Malta' },
    ];

    const input = `La signora Maria Grazia De Luca, in qualità di UBO di BLUECODE SOLUTIONS LTD con sede in Tower Road 45, Sliema, Malta, richiede parere.`;

    const { text, session } = service.pseudonymize(input, { knownEntities });

    expect(text).toContain('[PERSONA_1]');
    expect(text).toContain('[SOCIETA_A]');
    expect(text).toContain('[INDIRIZZO_1]');
    expect(text).not.toContain('Maria Grazia De Luca');
    expect(text).not.toContain('BLUECODE SOLUTIONS LTD');
    expect(text).not.toContain('Tower Road 45');

    // Verifica anti-leak
    const leakCheck = service.validateNoLeak(text, session);
    expect(leakCheck.hasLeak).toBe(false);

    // Depseudonimizzazione: ripristina la denominazione anagrafica corretta
    const restored = service.depseudonymize(text, session);
    expect(restored).toContain('Maria Grazia De Luca');
    expect(restored).toContain('Bluecode Solutions Ltd');
    expect(restored).toContain('Tower Road 45, Sliema, Malta');
  });

  it('rileva e sostituisce regex PII (IBAN, CF, P.IVA, Email, Telefono)', () => {
    const input = `Contatti: mario.rossi@example.com, tel +39 02 1234567, CF RSSMRA85M01H501Z, P.IVA 12345678901, IBAN IT60 X054 2811 1010 0000 0123 456.`;

    const { text, session } = service.pseudonymize(input);

    expect(text).toContain('[EMAIL_1]');
    expect(text).toContain('[TELEFONO_1]');
    expect(text).toContain('[CODICE_FISCALE_1]');
    expect(text).toContain('[PARTITA_IVA_1]');
    expect(text).toContain('[IBAN_1]');

    expect(text).not.toContain('mario.rossi@example.com');
    expect(text).not.toContain('RSSMRA85M01H501Z');
    expect(text).not.toContain('12345678901');

    const leakCheck = service.validateNoLeak(text, session);
    expect(leakCheck.hasLeak).toBe(false);

    const restored = service.depseudonymize(text, session);
    expect(restored).toBe(input);
  });

  it('gestisce gli importi secondo la modalità specificata (KEEP, BAND, MASK)', () => {
    const input = `Capitale sociale iniziale pari a 150.000 EUR e fatturato stimato di 800.000 EUR.`;

    // 1. KEEP: importi mantenuti
    const keepResult = service.pseudonymize(input, { amountsMode: 'KEEP' });
    expect(keepResult.text).toContain('150.000 EUR');
    expect(keepResult.text).toContain('800.000 EUR');

    // 2. MASK: importi oscurati
    const maskResult = service.pseudonymize(input, { amountsMode: 'MASK' });
    expect(maskResult.text).toContain('[IMPORTO_1]');
    expect(maskResult.text).toContain('[IMPORTO_2]');
    expect(maskResult.text).not.toContain('150.000 EUR');

    // 3. BAND: convertiti in fasce
    const bandResult = service.pseudonymize(input, { amountsMode: 'BAND' });
    expect(bandResult.text).toContain('[FASCIA: 50k - 250k EUR]');
    expect(bandResult.text).toContain('[FASCIA: 250k - 1M EUR]');
  });

  it('rileva un leak se un dato originale è rimasto nel testo', () => {
    const session = {
      placeholderToOriginal: new Map([['[PERSONA_1]', 'Giancarlo Fisichella']]),
      forbiddenValues: ['Giancarlo Fisichella'],
    };

    const textWithLeak = 'Bozza per il cliente Giancarlo Fisichella preparata da AI.';
    const check = service.validateNoLeak(textWithLeak, session);

    expect(check.hasLeak).toBe(true);
    expect(check.leakedValue).toBe('Giancarlo Fisichella');
  });
});
