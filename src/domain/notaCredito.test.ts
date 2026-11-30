import { describe, expect, it } from 'vitest';
import { righeDaRettificare, verificaImportiNotaCredito } from './notaCredito.js';

const prima = {
  id: 'riga-1', descrizione: 'Prima prestazione', quantita: 2, tipo: 'milestone_libera',
  moduloProgettoId: null, articoloId: null, unitaMisura: 'ore', prezzoUnitarioCent: 6000,
  scontoPercentuale: 0, aliquotaIva: 22, naturaEsenzione: null,
};
const seconda = { ...prima, id: 'riga-2', descrizione: 'Seconda prestazione', quantita: 1, prezzoUnitarioCent: 8000 };
const notaPrimaRiga = {
  righe: [{ ...prima, id: 'riga-nota-1', descrizione: 'Storno: Prima prestazione' }],
  auditLogFatture: [{ dettagli: { righeOrigineIds: [prima.id] } }],
};

function importi(imponibile: number, iva: number) {
  return {
    totaleImponibileCentesimi: imponibile,
    totaleIvaCentesimi: iva,
    totaleCassaCentesimi: 0,
    totaleBolloCentesimi: 0,
    totaleRitenutaCentesimi: 0,
    totaleDocumentoCentesimi: imponibile + iva,
    nettoAPagareCentesimi: imponibile + iva,
  };
}

describe('righeDaRettificare', () => {
  it('rifiuta la stessa riga ripetuta nella selezione', () => {
    expect(() => righeDaRettificare([prima, seconda], [], [{ rigaId: prima.id }, { rigaId: prima.id }]))
      .toThrow('una sola volta');
  });

  it('blocca le quantità già rettificate e rende disponibile solo il residuo', () => {
    expect(() => righeDaRettificare([prima, seconda], [notaPrimaRiga], [{ rigaId: prima.id }]))
      .toThrow('già stata interamente rettificata');
    expect(righeDaRettificare([prima, seconda], [notaPrimaRiga])).toEqual([{ orig: seconda, qta: 1 }]);
  });

  it('limita una nuova rettifica alla quantità non ancora stornata', () => {
    const precedente = { ...notaPrimaRiga, righe: [{ ...notaPrimaRiga.righe[0]!, quantita: 1.25 }] };
    expect(() => righeDaRettificare([prima, seconda], [precedente], [{ rigaId: prima.id, quantita: 1 }]))
      .toThrow('ancora rettificabile è 0,75');
    expect(righeDaRettificare([prima, seconda], [precedente], [{ rigaId: prima.id, quantita: 0.75 }]))
      .toEqual([{ orig: prima, qta: 0.75 }]);
  });

  it('richiede lo storno totale esplicito per tutte le quantità residue', () => {
    expect(() => righeDaRettificare([prima, seconda], [notaPrimaRiga], [{ rigaId: seconda.id }]))
      .toThrow('Scegli esplicitamente');
  });

  it('riconosce le note storiche solo se la riga di origine è univoca', () => {
    const storica = { ...notaPrimaRiga, auditLogFatture: [] };
    expect(righeDaRettificare([prima, seconda], [storica])).toEqual([{ orig: seconda, qta: 1 }]);
    expect(() => righeDaRettificare([prima, { ...prima, id: 'omonima' }], [storica])).toThrow('non sono abbinabili');
  });
});

describe('verificaImportiNotaCredito', () => {
  it('impedisce di superare gli importi originali e accetta il totale a saldo del residuo', () => {
    const originale = importi(20000, 4400);
    const giaStornato = importi(12000, 2640);
    expect(() => verificaImportiNotaCredito(originale, [giaStornato], giaStornato, false)).toThrow('supererebbe');
    expect(() => verificaImportiNotaCredito(originale, [giaStornato], importi(8000, 1760), true)).not.toThrow();
    expect(() => verificaImportiNotaCredito(originale, [giaStornato], importi(8000, 1759), true)).toThrow('non coincidono');
  });
});
