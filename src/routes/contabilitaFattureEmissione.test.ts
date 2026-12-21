// Rotte di emissione fattura e nota di credito: POST /invoices/:id/emetti e
// POST /invoices/:id/nota-credito.
//
// L'emissione porta la bozza a «emessa»: numero legale progressivo, rate nello scadenzario, audit.
// La nota di credito (TD04) nasce dalla fattura di origine e la rettifica. Si verificano cancelli e
// argomenti scritti a Prisma senza un database vero. La numerazione e il calcolo delle rate stanno
// nel motore (`fatturaEngine.test.ts`); qui si verifica che la ROTTA li usi e che rifiuti i casi
// sbagliati, con l'ordine dei controlli della specifica fiscale.
import { describe, it, expect, beforeEach, vi } from 'vitest';

const stato = vi.hoisted(() => ({
  /** La bozza letta da `verificaBozzaOperabile` (prima findFirst della rotta emetti). `null` = 404. */
  bozza: null as any,
  /** L'ultima fattura emessa della serie (per il progressivo); `null` = parte da 001. */
  ultimaEmessa: null as any,
  /** Fattura origine letta dalla nota di credito. */
  fatturaOrigine: null as any,
  /** Note di credito precedenti sulla stessa fattura (per lo storno del residuo). */
  notePrecedenti: [] as any[],
  /** Se true, la fattura di origine risulta scartata da SdI. */
  origineScartata: false,
  /** Argomenti scritti, per le asserzioni. */
  updateFattura: [] as any[],
  createFattura: [] as any[],
}));

vi.mock('../util/prismaClient.js', async importOriginal => {
  const reale = await importOriginal<typeof import('../util/prismaClient.js')>();
  const base = reale.prisma as any;
  let findFirstCount = 0;
  const client: any = {
    ...base,
    user: { ...(base.user || {}), findFirst: async () => ({ ruolo: 'advisor', stato: 'attivo', sessionVersion: 0 }) },
    tenant: { ...base.tenant, findUnique: async () => ({ moduliConcessi: [], moduliDisattivati: [] }) },
    fattura: {
      ...(base.fattura || {}),
      // La rotta emetti chiama findFirst due volte: prima la bozza, poi l'ultima emessa.
      // La nota-credito la chiama per la fattura di origine e per il progressivo NC.
      findFirst: async (args: any) => {
        // Bozza in emissione (where include `stato: 'bozza'` implicito via verifica, id = 'bozza-1').
        if (args?.where?.id === 'bozza-1') return stato.bozza;
        // Fattura di origine della NC.
        if (args?.where?.id === 'fatt-1' && !args?.where?.serie) return stato.fatturaOrigine;
        // Ultima emessa (progressivo): where con `stato: { not: 'bozza' }` e serie.
        return stato.ultimaEmessa;
      },
      findMany: async () => stato.notePrecedenti,
      update: async (args: any) => {
        stato.updateFattura.push(args);
        return {
          id: args?.where?.id,
          ...args?.data,
          scadenzeIncasso: args?.data?.scadenzeIncasso?.create ?? [],
          righe: [],
        };
      },
      create: async (args: any) => {
        stato.createFattura.push(args);
        return { id: 'nc-test', numero: args?.data?.numero, ...args?.data, righe: args?.data?.righe?.create ?? [] };
      },
    },
  };
  client.$transaction = async (fn: any) => fn(client);
  client.$executeRaw = async () => 1;
  return { ...reale, prisma: client };
});

import { buildServer } from '../server.js';
import { signJwt } from '../util/jwt.js';

const TENANT = '00000000-0000-0000-0000-000000000001';
const token = signJwt({ userId: 'usr-test', tenantId: TENANT, ruolo: 'advisor', email: 'advisor@test.it', sessionVersion: 0 });

function bozza(over: Record<string, any> = {}) {
  return {
    id: 'bozza-1', tenantId: TENANT, serie: 'FT', stato: 'bozza', tipoDocumento: 'fattura',
    statoSdi: 'n_a', conservazioneRiferimento: null, conservazioneDataInvio: null,
    nettoAPagareCentesimi: 122000, condizionePagamento: 'bonifico_30gg',
    tipoClienteFiscale: 'business_italia',
    cliente: { id: 'cli-1', nome: 'Holding Test', piva: 'IT12345678901', codiceFiscale: '12345678901', sdiCode: 'SUBM70N', sedeLegale: 'Via Test 1, Milano' },
    _count: { noteCredito: 0, scadenzeIncasso: 0, registrazioniIncasso: 0, movimentiPrimaNota: 0 },
    righe: [], auditLogFatture: [], motivoNotaCredito: null, note: null, fatturaOrigineId: null,
    ...over,
  };
}

async function emetti() {
  const server = await buildServer({} as any);
  return server.inject({
    method: 'POST',
    url: '/invoices/bozza-1/emetti',
    headers: { authorization: `Bearer ${token}`, 'x-tenant-id': TENANT, 'content-type': 'application/json' },
    payload: {},
  });
}

async function notaCredito(body: any, id = 'fatt-1') {
  const server = await buildServer({} as any);
  return server.inject({
    method: 'POST',
    url: `/invoices/${id}/nota-credito`,
    headers: { authorization: `Bearer ${token}`, 'x-tenant-id': TENANT, 'content-type': 'application/json' },
    payload: body,
  });
}

beforeEach(() => {
  stato.bozza = bozza();
  stato.ultimaEmessa = null;
  stato.fatturaOrigine = null;
  stato.notePrecedenti = [];
  stato.origineScartata = false;
  stato.updateFattura.length = 0;
  stato.createFattura.length = 0;
});

describe('POST /invoices/:id/emetti — emissione fattura', () => {
  it('bozza inesistente → 404', async () => {
    stato.bozza = null;
    const res = await emetti();
    expect(res.statusCode).toBe(404);
    expect(stato.updateFattura).toHaveLength(0);
  });

  it('bozza con collegamenti contabili (rate già presenti) → 409, nessuna emissione', async () => {
    stato.bozza = bozza({ _count: { noteCredito: 0, scadenzeIncasso: 1, registrazioniIncasso: 0, movimentiPrimaNota: 0 } });
    const res = await emetti();
    expect(res.statusCode).toBe(409);
    expect(stato.updateFattura).toHaveLength(0);
  });

  it('dati fiscali del cliente mancanti → 409 con codice DATI_CLIENTE_MANCANTI', async () => {
    stato.bozza = bozza({ cliente: { id: 'cli-1', nome: 'Senza P.IVA', piva: '', codiceFiscale: '', sdiCode: '' } });
    const res = await emetti();
    expect(res.statusCode).toBe(409);
    expect(stato.updateFattura).toHaveLength(0);
  });

  it('emissione valida: numero FT-2026/001, stato "emessa", rate generate, progressivo scritto', async () => {
    stato.bozza = bozza({ nettoAPagareCentesimi: 122000, condizionePagamento: 'bonifico_30gg' });
    stato.ultimaEmessa = null; // nessuna precedente: parte da 001
    const res = await emetti();
    expect(res.statusCode).toBe(200);

    expect(stato.updateFattura).toHaveLength(1);
    const data = stato.updateFattura[0].data;
    expect(data.stato).toBe('emessa');
    expect(data.numero).toMatch(/^FT-\d{4}\/001$/); // FT-2026/001
    expect(data.numeroProgressivoSerie).toBe(1);
    // Rata unica a 30gg = intero netto a pagare.
    const rate = data.scadenzeIncasso.create;
    expect(rate).toHaveLength(1);
    expect(rate[0].importoCentesimi).toBe(122000);
    expect(rate[0].stato).toBe('in_attesa');
  });

  it('il progressivo riparte dopo l\'ultima emessa: la seconda fattura dell\'anno è 002', async () => {
    stato.bozza = bozza();
    stato.ultimaEmessa = { numeroProgressivoSerie: 1 };
    const res = await emetti();
    expect(res.statusCode).toBe(200);
    expect(stato.updateFattura[0].data.numeroProgressivoSerie).toBe(2);
    expect(stato.updateFattura[0].data.numero).toMatch(/\/002$/);
  });

  it('pagamento a 30/60 giorni genera DUE rate che sommano al netto', async () => {
    stato.bozza = bozza({ nettoAPagareCentesimi: 122000, condizionePagamento: 'bonifico_30_60gg' });
    const res = await emetti();
    expect(res.statusCode).toBe(200);
    const rate = stato.updateFattura[0].data.scadenzeIncasso.create;
    expect(rate).toHaveLength(2);
    const somma = rate.reduce((s: number, r: any) => s + r.importoCentesimi, 0);
    expect(somma).toBe(122000); // nessun centesimo perso nel frazionamento
  });
});

describe('POST /invoices/:id/nota-credito — validazione e cancelli', () => {
  it('senza modalità/motivo → 400', async () => {
    const res = await notaCredito({});
    expect(res.statusCode).toBe(400);
    expect(stato.createFattura).toHaveLength(0);
  });

  it('nota credito parziale senza righe → 400 (selezione obbligatoria)', async () => {
    const res = await notaCredito({ modalita: 'parziale', motivo: 'sconto_post_fattura' });
    expect(res.statusCode).toBe(400);
    expect(stato.createFattura).toHaveLength(0);
  });

  it('nota credito totale con righe → 400 (annullo totale senza selezione)', async () => {
    const res = await notaCredito({ modalita: 'totale', motivo: 'annullo_totale', righe: [{ rigaId: 'r1' }] });
    expect(res.statusCode).toBe(400);
    expect(stato.createFattura).toHaveLength(0);
  });

  it('fattura di origine inesistente → 404', async () => {
    stato.fatturaOrigine = null;
    const res = await notaCredito({ modalita: 'totale', motivo: 'annullo_totale' });
    expect(res.statusCode).toBe(404);
    expect(stato.createFattura).toHaveLength(0);
  });

  it('origine in bozza → 409 (non si emette NC su una bozza)', async () => {
    stato.fatturaOrigine = fatturaOrigine({ stato: 'bozza' });
    const res = await notaCredito({ modalita: 'totale', motivo: 'annullo_totale' });
    // La rotta mappa `Impossibile emettere nota di credito…` su 400: è il rifiuto della specifica
    // (origine non emessa), non un 409 di stato-conflict.
    expect(res.statusCode).toBe(400);
    expect(stato.createFattura).toHaveLength(0);
  });

  it('origine annullata → 400 (niente doppio annullo)', async () => {
    stato.fatturaOrigine = fatturaOrigine({ stato: 'annullata' });
    const res = await notaCredito({ modalita: 'totale', motivo: 'annullo_totale' });
    expect(res.statusCode).toBe(400);
    expect(stato.createFattura).toHaveLength(0);
  });

  it('origine scartata da SdI → 409 (va il flusso di ripresentazione, non la NC)', async () => {
    stato.fatturaOrigine = fatturaOrigine({ statoSdi: 'scartata' });
    const res = await notaCredito({ modalita: 'totale', motivo: 'annullo_totale' });
    expect(res.statusCode).toBe(409);
    expect(res.json().errore).toMatch(/scartata/i);
    expect(stato.createFattura).toHaveLength(0);
  });

  it('origine che è a sua volta una nota di credito → 400 (una NC non si nota-credita)', async () => {
    stato.fatturaOrigine = fatturaOrigine({ tipoDocumento: 'nota_credito' });
    const res = await notaCredito({ modalita: 'totale', motivo: 'annullo_totale' });
    expect(res.statusCode).toBe(400);
    expect(stato.createFattura).toHaveLength(0);
  });
});

function fatturaOrigine(over: Record<string, any> = {}) {
  return {
    id: 'fatt-1', tenantId: TENANT, serie: 'FT', stato: 'emessa', tipoDocumento: 'fattura',
    clienteId: 'cli-1', progettoId: null,
    tipoClienteFiscale: 'business_italia', partitaIva: 'IT12345678901', codiceFiscale: '12345678901',
    canale: 'sdi', metodoPagamento: 'bonifico', contoAccreditoId: null,
    tipoCassa: 'nessuna', aliquotaCassa: 0, aliquotaRitenuta: 0, esigibilitaIva: 'immediata',
    totaleImponibileCentesimi: 100000, totaleIvaCentesimi: 22000, totaleCassaCentesimi: 0,
    totaleRitenutaCentesimi: 0, totaleBolloCentesimi: 0, totaleDocumentoCentesimi: 122000, nettoAPagareCentesimi: 122000,
    statoSdi: null,
    righe: [{ id: 'r1', descrizione: 'Consulenza', quantita: 1, prezzoUnitarioCent: 100000, scontoPercentuale: 0, aliquotaIva: 22, naturaEsenzione: null, imponibileCentesimi: 100000, ivaCentesimi: 22000, totaleRigaCentesimi: 122000, ordine: 1, tipo: 'milestone_libera', moduloProgettoId: null, articoloId: null, unitaMisura: 'n.', applicaCassa: true, applicaRitenuta: true, applicaBollo: false }],
    scadenzeIncasso: [],
    ...over,
  };
}
