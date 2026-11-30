// Analisi del 26/11, E5 — il PDF della fattura scriveva «SDI: 0000000 | Sede: Italia» e
// «Pagamento: Bonifico 30 gg» anche quando il cliente e la fattura non dicevano niente del genere.
import { describe, it, expect } from 'vitest';
import { formattaEuro, rigaPagamento, rigaSdiSedeCliente } from './services/pdfFatturaTesti.js';

describe('rigaSdiSedeCliente', () => {
  it('cliente senza codice SDI e senza sede → riga vuota, non «0000000» e «Italia»', () => {
    expect(rigaSdiSedeCliente({})).toBe('');
    expect(rigaSdiSedeCliente({ clienteSdiCode: ' ', clienteSede: null })).toBe('');
  });

  it('si scrive solo il dato che c’è', () => {
    expect(rigaSdiSedeCliente({ clienteSede: 'Sliema - Malta' })).toBe('Sede: Sliema - Malta');
    expect(rigaSdiSedeCliente({ clienteSdiCode: 'ABC1234' })).toBe('SDI: ABC1234');
    expect(rigaSdiSedeCliente({ clienteSdiCode: 'ABC1234', clienteSede: 'Via Roma 1 - Italia' })).toBe('SDI: ABC1234 | Sede: Via Roma 1 - Italia');
  });
});

describe('rigaPagamento', () => {
  it('condizioni non indicate → niente riga, non «Bonifico 30 gg»', () => {
    expect(rigaPagamento(undefined)).toBe('');
    expect(rigaPagamento('  ')).toBe('');
  });

  it('condizioni indicate → così come sono', () => {
    expect(rigaPagamento('Bonifico a vista')).toBe('Pagamento: Bonifico a vista');
  });

  it('mostra il metodo effettivo e traduce i codici delle condizioni', () => {
    expect(rigaPagamento('bonifico_30_60gg', 'bonifico')).toBe('Pagamento: Bonifico a 30 e 60 giorni');
    expect(rigaPagamento('bonifico_60gg', 'assegno')).toBe('Pagamento: Assegno a 60 giorni');
    expect(rigaPagamento('personalizzato', 'carta')).toBe('Pagamento: Carta con scadenze personalizzate');
  });
});

it('formatta gli importi con migliaia, centesimi e segno', () => {
  expect(formattaEuro(1234.5)).toBe('€ 1.234,50');
  expect(formattaEuro(-97.6)).toBe('-€ 97,60');
});
