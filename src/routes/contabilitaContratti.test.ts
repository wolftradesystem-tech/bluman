// Rotte dei contratti ricorrenti (retainer): POST /contratti-ricorrenti e
// POST /contratti-ricorrenti/:id/genera-fattura.
//
// La generazione del canone è la parte che conta: la fattura nasce GIÀ emessa, numera il progressivo
// legale dell'anno, scrive le rate e avanza `prossimaFatturazione`. Si verificano cancelli e
// argomenti scritti a Prisma senza database. Il calcolo fiscale sta in `fatturaEngine.test.ts`.
import { describe, it, expect, beforeEach, vi } from 'vitest';

const stato = vi.hoisted(() => ({
  /** Contratto letto da `findUnique` per la generazione. `null` = 404. */
  contratto: null as any,
  /** Ultima fattura emessa della serie FT (per il progressivo); `null` = parte da 001. */
  ultimaFattura: null as any,
  createContratto: [] as any[],
  createFattura: [] as any[],
  updateContratto: [] as any[],
}));

vi.mock('../util/prismaClient.js', async importOriginal => {
  const reale = await importOriginal<typeof import('../util/prismaClient.js')>();
  const base = reale.prisma as any;
  const client: any = {
    ...base,
    user: { ...(base.user || {}), findFirst: async () => ({ ruolo: 'advisor', stato: 'attivo', sessionVersion: 0 }) },
    contrattoRicorrente: {
      ...(base.contrattoRicorrente || {}),
      findUnique: async () => stato.contratto,
      create: async (args: any) => { stato.createContratto.push(args); return { id: 'contr-1', ...args?.data }; },
      update: async (args: any) => { stato.updateContratto.push(args); return {}; },
    },
    fattura: {
      ...(base.fattura || {}),
      findFirst: async () => stato.ultimaFattura,
      create: async (args: any) => {
        stato.createFattura.push(args);
        return {
          id: 'fatt-canone', numero: args?.data?.numero, ...args?.data,
          righe: args?.data?.righe?.create ?? [],
          scadenzeIncasso: args?.data?.scadenzeIncasso?.create ?? [],
        };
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

function contract(over: Record<string, any> = {}) {
  return {
    id: 'contr-1', tenantId: TENANT, clienteId: 'cli-1', progettoId: null,
    titolo: 'Assistenza continuativa', frequenza: 'mensile', importoCentesimi: 50000,
    prossimaFatturazione: new Date('2026-12-01'),
    cliente: { id: 'cli-1', nome: 'Holding Test', piva: 'IT12345678901', codiceFiscale: '12345678901', sedeLegale: 'Via Test 1, Milano' },
    progetto: null,
    ...over,
  };
}

async function creaContratto(body: any) {
  const server = await buildServer({} as any);
  return server.inject({
    method: 'POST', url: '/contratti-ricorrenti',
    headers: { authorization: `Bearer ${token}`, 'x-tenant-id': TENANT, 'content-type': 'application/json' },
    payload: body,
  });
}

async function generaFattura() {
  const server = await buildServer({} as any);
  return server.inject({
    method: 'POST', url: '/contratti-ricorrenti/contr-1/genera-fattura',
    headers: { authorization: `Bearer ${token}`, 'x-tenant-id': TENANT, 'content-type': 'application/json' },
    payload: {},
  });
}

beforeEach(() => {
  stato.contratto = contract();
  stato.ultimaFattura = null;
  stato.createContratto.length = 0;
  stato.createFattura.length = 0;
  stato.updateContratto.length = 0;
});

describe('POST /contratti-ricorrenti — creazione', () => {
  it('senza titolo → 400, nessuna scrittura', async () => {
    const res = await creaContratto({ clienteId: 'cli-1', importoCentesimi: 50000 });
    expect(res.statusCode).toBe(400);
    expect(stato.createContratto).toHaveLength(0);
  });

  it('senza importo (o 0) → 400', async () => {
    const res = await creaContratto({ clienteId: 'cli-1', titolo: 'x', importoCentesimi: 0 });
    expect(res.statusCode).toBe(400);
    expect(stato.createContratto).toHaveLength(0);
  });

  it('frequenza non valida → 400', async () => {
    const res = await creaContratto({ clienteId: 'cli-1', titolo: 'x', importoCentesimi: 1000, frequenza: 'settimanale' });
    expect(res.statusCode).toBe(400);
    expect(stato.createContratto).toHaveLength(0);
  });

  it('contratto valido → 201, frequenza di default mensile, prossima fatturazione scritta', async () => {
    const res = await creaContratto({ clienteId: 'cli-1', titolo: 'Retainer mensile', importoCentesimi: 100000, prossimaFatturazione: '2026-12-01' });
    expect(res.statusCode).toBe(201);
    const data = stato.createContratto[0].data;
    expect(data.clienteId).toBe('cli-1');
    expect(data.titolo).toBe('Retainer mensile');
    expect(data.importoCentesimi).toBe(100000);
    expect(data.frequenza).toBe('mensile');
  });
});

describe('POST /contratti-ricorrenti/:id/genera-fattura — cancelli', () => {
  it('contratto inesistente → 404, nessuna fattura', async () => {
    stato.contratto = null;
    const res = await generaFattura();
    expect(res.statusCode).toBe(404);
    expect(stato.createFattura).toHaveLength(0);
  });

  it('dati fiscali del cliente mancanti → 409, nessuna fattura', async () => {
    stato.contratto = contract({ cliente: { id: 'cli-1', nome: 'Senza P.IVA', piva: '', codiceFiscale: '', sedeLegale: '' } });
    const res = await generaFattura();
    expect(res.statusCode).toBe(409);
    expect(stato.createFattura).toHaveLength(0);
  });
});

describe('POST /contratti-ricorrenti/:id/genera-fattura — canone generato', () => {
  it('fattura emessa con numero progressivo, IVA 22%, una rata pari al netto', async () => {
    stato.contratto = contract({ importoCentesimi: 100000, frequenza: 'mensile' });
    const res = await generaFattura();
    expect(res.statusCode).toBe(200);

    expect(stato.createFattura).toHaveLength(1);
    const data = stato.createFattura[0].data;
    expect(data.stato).toBe('emessa');                 // il canone nasce emesso, non bozza
    expect(data.numero).toMatch(/^FT-\d{4}\/001$/);    // progressivo legale
    expect(data.totaleImponibileCentesimi).toBe(100000);
    expect(data.totaleIvaCentesimi).toBe(22000);        // IVA 22%
    expect(data.nettoAPagareCentesimi).toBe(122000);
    expect(data.contrattoRicorrenteId).toBe('contr-1');

    const rata = data.scadenzeIncasso.create[0];
    expect(rata.importoCentesimi).toBe(122000);
    expect(rata.stato).toBe('in_attesa');
  });

  it('dopo il canone mensile la prossima fatturazione avanza di un mese', async () => {
    stato.contratto = contract({ frequenza: 'mensile', prossimaFatturazione: new Date('2026-12-01') });
    await generaFattura();
    const nuovaData = stato.updateContratto[0].data.prossimaFatturazione as Date;
    expect(nuovaData.getMonth()).toBe(0); // gennaio (2027-01)
    expect(nuovaData.getFullYear()).toBe(2027);
  });

  it('canone trimestrale: la prossima fatturazione avanza di tre mesi', async () => {
    stato.contratto = contract({ frequenza: 'trimestrale', prossimaFatturazione: new Date('2026-12-01') });
    await generaFattura();
    const nuovaData = stato.updateContratto[0].data.prossimaFatturazione as Date;
    expect(nuovaData.getMonth()).toBe(2); // marzo 2027
  });

  it('il progressivo riparte dopo l\'ultima emessa dell\'anno (002)', async () => {
    stato.contratto = contract();
    stato.ultimaFattura = { numeroProgressivoSerie: 1 };
    await generaFattura();
    expect(stato.createFattura[0].data.numeroProgressivoSerie).toBe(2);
    expect(stato.createFattura[0].data.numero).toMatch(/\/002$/);
  });
});
