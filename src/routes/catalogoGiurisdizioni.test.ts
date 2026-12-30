// Rotte delle giurisdizioni (catalogo): GET /giurisdizioni, POST, PUT /:id, DELETE /:id.
//
// Le giurisdizioni si possono modificare solo con il livello `write` sul modulo 'library' (o dal
// super_admin): il guard `puoScrivereGiurisdizioni` è ciò che si verifica. Inoltre gli errori di
// Prisma sono tradotti: P2025 (non trovata/altro tenant) → 404, P2003 (referenziata) → 409.
// Senza database: Prisma e `livelloModuloUtente` sono sostituiti.
import { describe, it, expect, beforeEach, vi } from 'vitest';

const stato = vi.hoisted(() => ({
  livello: 'write' as 'none' | 'read' | 'write',
  elenco: [] as any[],
  erroreUpdate: null as string | null,
  erroreDelete: null as string | null,
  create: [] as any[],
  update: [] as any[],
  delete: [] as any[],
}));

vi.mock('../util/prismaClient.js', async importOriginal => {
  const reale = await importOriginal<typeof import('../util/prismaClient.js')>();
  const base = reale.prisma as any;
  const client: any = {
    ...base,
    user: { ...(base.user || {}), findFirst: async () => ({ ruolo: 'advisor', stato: 'attivo', sessionVersion: 0 }) },
    giurisdizione: {
      ...(base.giurisdizione || {}),
      findMany: async () => stato.elenco,
      create: async (args: any) => { stato.create.push(args); return { id: 'g-1', ...args?.data }; },
      update: async (args: any) => {
        if (stato.erroreUpdate) { const e: any = new Error('not found'); e.code = stato.erroreUpdate; throw e; }
        stato.update.push(args);
        return { id: args?.where?.id, ...args?.data };
      },
      delete: async (args: any) => {
        if (stato.erroreDelete) { const e: any = new Error('conflict'); e.code = stato.erroreDelete; throw e; }
        stato.delete.push(args);
        return {};
      },
    },
  };
  client.$transaction = async (fn: any) => fn(client);
  client.$executeRaw = async () => 1;
  return { ...reale, prisma: client };
});

// `livelloModuloUtente` decide il guard `puoScrivereGiurisdizioni`: lo si pilota.
vi.mock('../util/permessiModulo.js', async importOriginal => {
  const reale = await importOriginal<typeof import('../util/permessiModulo.js')>();
  return { ...reale, livelloModuloUtente: async () => stato.livello };
});

import { buildServer } from '../server.js';
import { signJwt } from '../util/jwt.js';

const TENANT = '00000000-0000-0000-0000-000000000001';
const token = signJwt({ userId: 'usr-test', tenantId: TENANT, ruolo: 'advisor', email: 'advisor@test.it', sessionVersion: 0 });

async function call(method: string, url: string, payload?: any, tok = token) {
  const server = await buildServer({} as any);
  return server.inject({
    method: method as any, url,
    headers: { authorization: `Bearer ${tok}`, 'x-tenant-id': TENANT, 'content-type': 'application/json' },
    payload,
  });
}

beforeEach(() => {
  stato.livello = 'write';
  stato.elenco = [];
  stato.erroreUpdate = null;
  stato.erroreDelete = null;
  stato.create.length = 0;
  stato.update.length = 0;
  stato.delete.length = 0;
});

describe('GET /giurisdizioni', () => {
  it('ritorna l\'elenco del tenant (200)', async () => {
    stato.elenco = [{ id: 'g-1', nome: 'Malta', codice: 'MT', tipo: 'ue' }];
    const res = await call('GET', '/giurisdizioni');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toHaveLength(1);
  });
});

describe('POST /giurisdizioni — guard di scrittura', () => {
  it('senza livello write sul modulo library → 403, nessuna scrittura', async () => {
    stato.livello = 'read';
    const res = await call('POST', '/giurisdizioni', { nome: 'Italia', codice: 'IT', tipo: 'ue' });
    expect(res.statusCode).toBe(403);
    expect(res.json().errore).toMatch(/library|write/i);
    expect(stato.create).toHaveLength(0);
  });

  it('con livello write → 201, giurisdizione creata col tenant corrente', async () => {
    stato.livello = 'write';
    const res = await call('POST', '/giurisdizioni', { nome: 'Italia', codice: 'IT', tipo: 'ue' });
    expect(res.statusCode).toBe(201);
    expect(stato.create).toHaveLength(1);
    expect(stato.create[0].data.tenantId).toBe(TENANT);
    expect(stato.create[0].data.codice).toBe('IT');
  });

  it('tipo omesso → default "ue"', async () => {
    stato.livello = 'write';
    await call('POST', '/giurisdizioni', { nome: 'X', codice: 'XX' });
    expect(stato.create[0].data.tipo).toBe('ue');
  });
});

describe('PUT /giurisdizioni/:id', () => {
  it('senza livello write → 403', async () => {
    stato.livello = 'read';
    const res = await call('PUT', '/giurisdizioni/g-1', { nome: 'Nuovo' });
    expect(res.statusCode).toBe(403);
    expect(stato.update).toHaveLength(0);
  });

  it('giurisdizione non trovata / di un altro tenant (P2025) → 404', async () => {
    stato.erroreUpdate = 'P2025';
    const res = await call('PUT', '/giurisdizioni/g-1', { nome: 'Nuovo' });
    expect(res.statusCode).toBe(404);
    expect(res.json().errore).toMatch(/non trovata/i);
  });

  it('modifica valida → 200', async () => {
    stato.livello = 'write';
    const res = await call('PUT', '/giurisdizioni/g-1', { nome: 'Nuovo Nome' });
    expect(res.statusCode).toBe(200);
    expect(stato.update[0].data.nome).toBe('Nuovo Nome');
  });
});

describe('DELETE /giurisdizioni/:id', () => {
  it('senza livello write → 403', async () => {
    stato.livello = 'none';
    const res = await call('DELETE', '/giurisdizioni/g-1');
    expect(res.statusCode).toBe(403);
    expect(stato.delete).toHaveLength(0);
  });

  it('giurisdizione non trovata / di un altro tenant (P2025) → 404', async () => {
    stato.erroreDelete = 'P2025';
    const res = await call('DELETE', '/giurisdizioni/g-1');
    expect(res.statusCode).toBe(404);
  });

  it('giurisdizione referenziata da moduli o progetti (P2003) → 409, non si elimina', async () => {
    stato.erroreDelete = 'P2003';
    const res = await call('DELETE', '/giurisdizioni/g-1');
    expect(res.statusCode).toBe(409);
    expect(res.json().errore).toMatch(/referenziata|impossibile/i);
    expect(stato.delete).toHaveLength(0);
  });

  it('eliminazione valida → 200 con success', async () => {
    stato.erroreDelete = null;
    const res = await call('DELETE', '/giurisdizioni/g-1');
    expect(res.statusCode).toBe(200);
    expect(res.json().success).toBe(true);
    expect(stato.delete).toHaveLength(1);
  });
});
