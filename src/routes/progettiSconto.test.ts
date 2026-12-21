// Rotta dello sconto di progetto: PUT /progetti/:id/sconto.
//
// Lo sconto è un importo in centesimi: solo il responsabile può scriverlo, deve essere intero e
// non negativo, non può essere pari o superiore alla somma dei moduli, e su un progetto senza
// moduli il valore non si sconta (si scrive direttamente). Senza database.
import { describe, it, expect, beforeEach, vi } from 'vitest';

const stato = vi.hoisted(() => ({
  ruoloSessione: 'advisor' as string,
  progetto: null as any,
  updateProgetto: [] as any[],
}));

vi.mock('../util/prismaClient.js', async importOriginal => {
  const reale = await importOriginal<typeof import('../util/prismaClient.js')>();
  const base = reale.prisma as any;
  const client: any = {
    ...base,
    user: { ...(base.user ?? {}), findFirst: async () => ({ ruolo: stato.ruoloSessione, stato: 'attivo', sessionVersion: 0 }) },
    progetto: {
      ...(base.progetto ?? {}),
      findFirst: async () => stato.progetto,
      update: async (args: any) => { stato.updateProgetto.push(args); return {}; },
    },
  };
  client.$transaction = async (fn: any) => fn(client);
  client.$executeRaw = async () => 1;
  return { ...reale, prisma: client };
});

vi.mock('../services/valoreProgetto.js', async importOriginal => {
  const reale = await importOriginal<typeof import('../services/valoreProgetto.js')>();
  // Il valore totale dopo lo sconto: somma moduli − sconto.
  return {
    ...reale,
    riallineaValoreProgetto: async (_tx: any, _id: string) => (stato.progetto?.moduli?.reduce((t: number, m: any) => t + m.prezzo, 0) ?? 0) - (stato.updateProgetto.at(-1)?.data?.scontoCentesimi ?? 0),
  };
});

import { buildServer } from '../server.js';
import { signJwt } from '../util/jwt.js';

const TENANT = '00000000-0000-0000-0000-000000000001';
async function put(payload: any, ruolo = 'advisor') {
  stato.ruoloSessione = ruolo;
  const token = signJwt({ userId: 'usr-test', tenantId: TENANT, ruolo: ruolo as any, email: `${ruolo}@test.it`, sessionVersion: 0 });
  const server = await buildServer({} as any);
  return server.inject({ method: 'PUT', url: '/progetti/proj-1/sconto', headers: { authorization: `Bearer ${token}`, 'x-tenant-id': TENANT, 'content-type': 'application/json' }, payload });
}

beforeEach(() => {
  stato.ruoloSessione = 'advisor';
  stato.progetto = { id: 'proj-1', nome: 'Progetto', scontoCentesimi: 0, moduli: [{ prezzo: 100000 }, { prezzo: 50000 }] };
  stato.updateProgetto.length = 0;
});

describe('PUT /progetti/:id/sconto — autorizzazione', () => {
  it('un collaboratore non può scrivere lo sconto → 403', async () => {
    const res = await put({ scontoCentesimi: 10000 }, 'collaboratore_interno');
    expect(res.statusCode).toBe(403);
    expect(stato.updateProgetto).toHaveLength(0);
  });

  it('un advisor può scrivere lo sconto', async () => {
    const res = await put({ scontoCentesimi: 10000 }, 'advisor');
    expect(res.statusCode).toBe(200);
  });
});

describe('PUT /progetti/:id/sconto — validazione', () => {
  it('sconto non numerico / negativo / non intero → 400', async () => {
    for (const v of ['100', -100, 1.5, null]) {
      const res = await put({ scontoCentesimi: v });
      expect(res.statusCode).toBe(400);
      expect(stato.updateProgetto).toHaveLength(0);
    }
  });
});

describe('PUT /progetti/:id/sconto — regole sul progetto', () => {
  it('progetto inesistente → 404', async () => {
    stato.progetto = null;
    const res = await put({ scontoCentesimi: 10000 });
    expect(res.statusCode).toBe(404);
  });

  it('progetto senza moduli → 409 (non c\'è una somma da scontare)', async () => {
    stato.progetto = { id: 'proj-1', nome: 'Vuoto', scontoCentesimi: 0, moduli: [] };
    const res = await put({ scontoCentesimi: 10000 });
    expect(res.statusCode).toBe(409);
    expect(stato.updateProgetto).toHaveLength(0);
  });

  it('sconto pari o superiore alla somma dei moduli → 400', async () => {
    // somma moduli = 150000; sconto 150000 non è uno sconto
    const res = await put({ scontoCentesimi: 150000 });
    expect(res.statusCode).toBe(400);
    expect(res.json().errore).toMatch(/più basso/i);
    expect(stato.updateProgetto).toHaveLength(0);
  });

  it('sconto 0 è ammesso (toglie lo sconto)', async () => {
    const res = await put({ scontoCentesimi: 0 });
    expect(res.statusCode).toBe(200);
    expect(stato.updateProgetto[0].data.scontoCentesimi).toBe(0);
  });

  it('sconto valido → 200, salva lo sconto e restituisce il valore totale ricalcolato', async () => {
    const res = await put({ scontoCentesimi: 20000 });
    expect(res.statusCode).toBe(200);
    expect(stato.updateProgetto[0].data.scontoCentesimi).toBe(20000);
    expect(res.json().sommaModuliCentesimi).toBe(150000);
    expect(res.json().valoreTotale).toBe(130000); // 150000 − 20000
  });
});
