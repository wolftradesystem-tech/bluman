// Rotta di registrazione manuale in Prima Nota: POST /prima-nota.
//
// Registra un movimento libero (entrata/uscita) e muove il saldo del conto in un atto solo.
// Verifica dei cancelli e degli argomenti scritti a Prisma senza database. Il saldo (`primaNotaMovimento`)
// e l'eliminazione (`primaNotaEliminazione.test.ts`) hanno i loro test; qui si verifica la ROTTA.
import { describe, it, expect, beforeEach, vi } from 'vitest';

const stato = vi.hoisted(() => ({
  /** Documento collegato (`fattura.findFirst`): `null` = non trovato (404). */
  documento: null as null | { stato: string },
  createMovimento: [] as any[],
  updateSaldo: [] as any[],
}));

vi.mock('../util/prismaClient.js', async importOriginal => {
  const reale = await importOriginal<typeof import('../util/prismaClient.js')>();
  const base = reale.prisma as any;
  const client: any = {
    ...base,
    user: { ...(base.user || {}), findFirst: async () => ({ ruolo: 'advisor', stato: 'attivo', sessionVersion: 0 }) },
    fattura: { ...(base.fattura || {}), findFirst: async () => stato.documento },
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

import { buildServer } from '../server.js';
import { signJwt } from '../util/jwt.js';

const TENANT = '00000000-0000-0000-0000-000000000001';
const token = signJwt({ userId: 'usr-test', tenantId: TENANT, ruolo: 'advisor', email: 'advisor@test.it', sessionVersion: 0 });

async function crea(body: any) {
  const server = await buildServer({} as any);
  return server.inject({
    method: 'POST',
    url: '/prima-nota',
    headers: { authorization: `Bearer ${token}`, 'x-tenant-id': TENANT, 'content-type': 'application/json' },
    payload: body,
  });
}

beforeEach(() => {
  stato.documento = null;
  stato.createMovimento.length = 0;
  stato.updateSaldo.length = 0;
});

describe('POST /prima-nota — validazione', () => {
  it('senza descrizione → 400, nessuna scrittura', async () => {
    const res = await crea({ tipo: 'entrata', importoCentesimi: 10000 });
    expect(res.statusCode).toBe(400);
    expect(stato.createMovimento).toHaveLength(0);
  });

  it('senza importo (o importo 0) → 400', async () => {
    const res = await crea({ tipo: 'entrata', descrizione: 'Incasso vario', importoCentesimi: 0 });
    expect(res.statusCode).toBe(400);
    expect(stato.createMovimento).toHaveLength(0);
  });

  it('tipo non valido → 400', async () => {
    const res = await crea({ tipo: 'boh', descrizione: 'x', importoCentesimi: 1000 });
    expect(res.statusCode).toBe(400);
    expect(stato.createMovimento).toHaveLength(0);
  });
});

describe('POST /prima-nota — collegamento a documento', () => {
  it('fattura collegata inesistente → 404, nessuna scrittura', async () => {
    stato.documento = null;
    const res = await crea({ tipo: 'entrata', descrizione: 'x', importoCentesimi: 10000, fatturaId: 'fatt-inesistente' });
    expect(res.statusCode).toBe(404);
    expect(stato.createMovimento).toHaveLength(0);
  });

  it('fattura collegata in bozza → 409 (non si collegare un movimento a una bozza)', async () => {
    stato.documento = { stato: 'bozza' };
    const res = await crea({ tipo: 'entrata', descrizione: 'x', importoCentesimi: 10000, fatturaId: 'fatt-1' });
    expect(res.statusCode).toBe(409);
    expect(res.json().errore).toMatch(/bozza/i);
    expect(stato.createMovimento).toHaveLength(0);
  });
});

describe('POST /prima-nota — movimento scritto e saldo aggiornato', () => {
  it('entrata su un conto: movimento in entrata e saldo incrementato dello stesso importo', async () => {
    const res = await crea({ tipo: 'entrata', descrizione: 'Accredito', importoCentesimi: 50000, contoBancarioId: 'conto-1', categoria: 'altro' });
    expect(res.statusCode).toBe(201);

    expect(stato.createMovimento).toHaveLength(1);
    const mov = stato.createMovimento[0].data;
    expect(mov.tipo).toBe('entrata');
    expect(mov.importoCentesimi).toBe(50000);
    expect(mov.contoBancarioId).toBe('conto-1');
    expect(mov.categoria).toBe('altro');

    expect(stato.updateSaldo).toHaveLength(1);
    expect(stato.updateSaldo[0].data.saldoAttuale.increment).toBe(50000);
  });

  it('uscita su un conto: saldo decrementato dello stesso importo', async () => {
    const res = await crea({ tipo: 'uscita', descrizione: 'Spesa', importoCentesimi: 20000, contoBancarioId: 'conto-1', categoria: 'spese_generali' });
    expect(res.statusCode).toBe(201);
    expect(stato.updateSaldo[0].data.saldoAttuale.increment).toBe(-20000);
  });

  it('movimento senza conto: si registra ma non muove nessun saldo', async () => {
    const res = await crea({ tipo: 'entrata', descrizione: 'Senza conto', importoCentesimi: 10000 });
    expect(res.statusCode).toBe(201);
    expect(stato.createMovimento).toHaveLength(1);
    expect(stato.updateSaldo).toHaveLength(0);
  });

  it('movimento collegato a una fattura emessa: si registra (201)', async () => {
    stato.documento = { stato: 'emessa' };
    const res = await crea({ tipo: 'entrata', descrizione: 'Incasso fattura', importoCentesimi: 10000, contoBancarioId: 'conto-1', fatturaId: 'fatt-1', categoria: 'incasso_fattura' });
    expect(res.statusCode).toBe(201);
    expect(stato.createMovimento.length).toBeGreaterThanOrEqual(1);
  });
});
