// Rotte Fornitori e ciclo passivo: anagrafica fornitori, registrazione fatture d'acquisto,
// import XML (validazione) e pagamento (saldo + Prima Nota). Verifica senza database: gli
// argomenti scritti a Prisma sono l'oggetto delle asserzioni. Il parser XML e il calcolo hanno i
// loro test (`fornitori.test.ts`); qui si verifica che le ROTTE applicherano i cancelli.
import { describe, it, expect, beforeEach, vi } from 'vitest';

const stato = vi.hoisted(() => ({
  fornitoreEsiste: true,
  fornitoreConFatture: 0,
  /** `fatturaRicevuta.findFirst`: `null` = non trovata. */
  fatturaRicevuta: null as any,
  /** Doppione restituito da `cercaDoppioneFatturaPassiva`. */
  doppione: null as any,
  createFornitore: [] as any[],
  updateFornitore: [] as any[],
  deleteFornitore: [] as any[],
  createFattura: [] as any[],
  updateManyFattura: 1, // count dell'updateMany del saldo (1 = saldata; 0 = già saldata)
  createMovimento: [] as any[],
  updateSaldo: [] as any[],
}));

vi.mock('../util/prismaClient.js', async importOriginal => {
  const reale = await importOriginal<typeof import('../util/prismaClient.js')>();
  const base = reale.prisma as any;
  const client: any = {
    ...base,
    user: { ...(base.user || {}), findFirst: async () => ({ ruolo: 'advisor', stato: 'attivo', sessionVersion: 0 }) },
    fornitore: {
      ...(base.fornitore || {}),
      findFirst: async (args: any) => {
        if (!stato.fornitoreEsiste) return null;
        return { id: 'forn-1', ragioneSociale: 'Fornitore Test', _count: { fattureRicevute: stato.fornitoreConFatture }, ...args?.where };
      },
      create: async (args: any) => { stato.createFornitore.push(args); return { id: 'forn-1', ...args?.data }; },
      update: async (args: any) => { stato.updateFornitore.push(args); return { id: args?.where?.id, ragioneSociale: args?.data?.ragioneSociale ?? 'Fornitore Test', ...args?.data }; },
      delete: async (args: any) => { stato.deleteFornitore.push(args); return {}; },
    },
    fatturaRicevuta: {
      ...(base.fatturaRicevuta || {}),
      findFirst: async () => stato.fatturaRicevuta,
      create: async (args: any) => { stato.createFattura.push(args); return { id: 'fr-1', ...args?.data }; },
      updateMany: async () => ({ count: stato.updateManyFattura }),
      findMany: async () => [],
    },
    movimentoPrimaNota: {
      ...(base.movimentoPrimaNota || {}),
      create: async (args: any) => { stato.createMovimento.push(args); return { id: 'mov-1', ...args?.data }; },
    },
    contoBancario: {
      ...(base.contoBancario || {}),
      update: async (args: any) => { stato.updateSaldo.push(args); return {}; },
    },
  };
  client.$transaction = async (fn: any) => fn(client);
  client.$executeRaw = async () => 1;
  return { ...reale, prisma: client };
});

vi.mock('../services/fatturaPassiva.js', async importOriginal => {
  const reale = await importOriginal<typeof import('../services/fatturaPassiva.js')>();
  return {
    ...reale,
    cercaDoppioneFatturaPassiva: async () => stato.doppione,
    messaggioDoppione: (numero: string) => `Fattura ${numero} già registrata`,
  };
});

import { buildServer } from '../server.js';
import { signJwt } from '../util/jwt.js';

const TENANT = '00000000-0000-0000-0000-000000000001';
const token = signJwt({ userId: 'usr-test', tenantId: TENANT, ruolo: 'advisor', email: 'advisor@test.it', sessionVersion: 0 });
const UUID = '11111111-1111-4111-8111-111111111111';

async function post(url: string, payload: any) {
  const server = await buildServer({} as any);
  return server.inject({ method: 'POST', url, headers: { authorization: `Bearer ${token}`, 'x-tenant-id': TENANT, 'content-type': 'application/json' }, payload });
}
async function put(url: string, payload: any) {
  const server = await buildServer({} as any);
  return server.inject({ method: 'PUT', url, headers: { authorization: `Bearer ${token}`, 'x-tenant-id': TENANT, 'content-type': 'application/json' }, payload });
}
async function del(url: string) {
  const server = await buildServer({} as any);
  return server.inject({ method: 'DELETE', url, headers: { authorization: `Bearer ${token}`, 'x-tenant-id': TENANT } });
}

beforeEach(() => {
  stato.fornitoreEsiste = true;
  stato.fornitoreConFatture = 0;
  stato.fatturaRicevuta = null;
  stato.doppione = null;
  stato.updateManyFattura = 1;
  for (const k of ['createFornitore', 'updateFornitore', 'deleteFornitore', 'createFattura', 'createMovimento', 'updateSaldo'] as const) stato[k].length = 0;
});

describe('POST /fornitori — anagrafica', () => {
  it('senza ragione sociale → 400, nessuna scrittura', async () => {
    const res = await post('/fornitori', {});
    expect(res.statusCode).toBe(400);
    expect(stato.createFornitore).toHaveLength(0);
  });

  it('fornitore valido → 201 con i dati salvati', async () => {
    const res = await post('/fornitori', { ragioneSociale: 'Acme S.r.l.', partitaIva: 'IT01234567890' });
    expect(res.statusCode).toBe(201);
    expect(stato.createFornitore[0].data.ragioneSociale).toBe('Acme S.r.l.');
    expect(stato.createFornitore[0].data.tenantId).toBe(TENANT);
  });
});

describe('PUT /fornitori/:id — modifica', () => {
  it('fornitore inesistente → 404', async () => {
    stato.fornitoreEsiste = false;
    const res = await put('/fornitori/forn-1', { ragioneSociale: 'Nuovo' });
    expect(res.statusCode).toBe(404);
    expect(stato.updateFornitore).toHaveLength(0);
  });

  it('modifica valida → 200', async () => {
    const res = await put('/fornitori/forn-1', { ragioneSociale: 'Aggiornata S.r.l.' });
    expect(res.statusCode).toBe(200);
    expect(stato.updateFornitore).toHaveLength(1);
  });
});

describe('DELETE /fornitori/:id — eliminazione', () => {
  it('fornitore inesistente → 404', async () => {
    stato.fornitoreEsiste = false;
    const res = await del('/fornitori/forn-1');
    expect(res.statusCode).toBe(404);
  });

  it('fornitore con fatture d\'acquisto → 409, non si elimina', async () => {
    stato.fornitoreConFatture = 2;
    const res = await del('/fornitori/forn-1');
    expect(res.statusCode).toBe(409);
    expect(res.json().errore).toMatch(/fatture/i);
    expect(stato.deleteFornitore).toHaveLength(0);
  });

  it('fornitore senza fatture → elimina (200)', async () => {
    stato.fornitoreConFatture = 0;
    const res = await del('/fornitori/forn-1');
    expect(res.statusCode).toBe(200);
    expect(stato.deleteFornitore).toHaveLength(1);
  });
});

const FATTURA_BASE = {
  fornitoreId: UUID, numero: '0001', data: '2026-12-01',
  imponibileCentesimi: 100000, ivaCentesimi: 22000, totaleCentesimi: 122000,
};

describe('POST /fatture-ricevute — registrazione fattura passiva', () => {
  it('fornitore non trovato → 404, nessuna fattura scritta', async () => {
    stato.fornitoreEsiste = false;
    const res = await post('/fatture-ricevute', FATTURA_BASE);
    expect(res.statusCode).toBe(404);
    expect(stato.createFattura).toHaveLength(0);
  });

  it('fattura doppia (stesso fornitore/numero/data) → 409', async () => {
    stato.doppione = { numero: '0001', data: new Date('2026-12-01') };
    const res = await post('/fatture-ricevute', FATTURA_BASE);
    expect(res.statusCode).toBe(409);
    expect(res.json().errore).toMatch(/già registrata/i);
    expect(stato.createFattura).toHaveLength(0);
  });

  it('fattura passiva valida → 201', async () => {
    const res = await post('/fatture-ricevute', FATTURA_BASE);
    expect(res.statusCode).toBe(201);
    expect(stato.createFattura).toHaveLength(1);
    expect(stato.createFattura[0].data.totaleCentesimi).toBe(122000);
  });

  it('fornitoreId non UUID → 400 (validazione schema)', async () => {
    const res = await post('/fatture-ricevute', { ...FATTURA_BASE, fornitoreId: 'non-uuid' });
    expect(res.statusCode).toBe(400);
    expect(stato.createFattura).toHaveLength(0);
  });

  it('pagata con movimento in Prima Nota → crea l\'uscita e muove il saldo del conto', async () => {
    const res = await post('/fatture-ricevute', {
      ...FATTURA_BASE, pagata: true, registraMovimentoPrimaNota: true,
      contoBancarioId: UUID, metodoPagamento: 'bonifico',
    });
    expect(res.statusCode).toBe(201);
    expect(stato.createMovimento).toHaveLength(1);
    expect(stato.createMovimento[0].data.tipo).toBe('uscita');
    expect(stato.createMovimento[0].data.importoCentesimi).toBe(122000);
    expect(stato.updateSaldo[0].data.saldoAttuale.increment).toBe(-122000);
  });

  it('fattura non pagata → nessun movimento in Prima Nota', async () => {
    await post('/fatture-ricevute', FATTURA_BASE);
    expect(stato.createMovimento).toHaveLength(0);
  });
});

describe('POST /fatture-ricevute/:id/paga — pagamento', () => {
  const FATTURA_PAG = { id: 'fr-1', tenantId: TENANT, fornitoreId: 'forn-1', numero: '0001', totaleCentesimi: 122000, pagata: false, fornitore: { id: 'forn-1', ragioneSociale: 'Fornitore Test' } };

  it('fattura passiva inesistente → 404', async () => {
    stato.fatturaRicevuta = null;
    const res = await post('/fatture-ricevute/fr-1/paga', { contoBancarioId: UUID });
    expect(res.statusCode).toBe(404);
  });

  it('fattura già saldata → 409', async () => {
    stato.fatturaRicevuta = { ...FATTURA_PAG, pagata: true };
    const res = await post('/fatture-ricevute/fr-1/paga', { contoBancarioId: UUID });
    expect(res.statusCode).toBe(409);
    expect(res.json().errore).toMatch(/già saldata/i);
  });

  it('pagamento valido → 200, salda la fattura e registra l\'uscita in Prima Nota', async () => {
    stato.fatturaRicevuta = FATTURA_PAG;
    stato.updateManyFattura = 1;
    const res = await post('/fatture-ricevute/fr-1/paga', { contoBancarioId: UUID, metodoPagamento: 'bonifico' });
    expect(res.statusCode).toBe(200);
    expect(stato.createMovimento).toHaveLength(1);
    expect(stato.createMovimento[0].data.tipo).toBe('uscita');
    expect(stato.createMovimento[0].data.importoCentesimi).toBe(122000);
    expect(stato.updateSaldo[0].data.saldoAttuale.increment).toBe(-122000);
  });

  it('due conferme insieme (updateMany count 0) → 409 Fattura già saldata', async () => {
    stato.fatturaRicevuta = FATTURA_PAG;
    stato.updateManyFattura = 0; // un altro l\'ha già saldata
    const res = await post('/fatture-ricevute/fr-1/paga', { contoBancarioId: UUID });
    expect(res.statusCode).toBe(409);
    expect(stato.createMovimento).toHaveLength(0);
  });
});

describe('POST /fatture-ricevute/import-xml — validazione', () => {
  it('senza contenuto XML → 400', async () => {
    const res = await post('/fatture-ricevute/import-xml', { xmlContent: '   ' });
    expect(res.statusCode).toBe(400);
  });

  it('body senza la chiave xmlContent → 400', async () => {
    const res = await post('/fatture-ricevute/import-xml', {});
    expect(res.statusCode).toBe(400);
  });
});
