// Rotte delle «note della beta»: chi lavora nello studio scrive cosa non va; il responsabile le
// gestisce.   GET/POST /note-beta, PATCH/DELETE /note-beta/:id
// Permessi espliciti: scrivere/leggere una pagina = staff; elenco completo, «risolta», riapertura =
// advisor/super_admin; eliminare = chi l'ha scritta se aperta, oppure advisor/super_admin.
// Senza database: gli argomenti scritti a Prisma sono l'oggetto delle asserzioni.
import { describe, it, expect, beforeEach, vi } from 'vitest';

const stato = vi.hoisted(() => ({
  ruoloSessione: 'advisor' as string,
  userId: 'usr-test',
  nota: null as any,
  elenco: [] as any[],
  create: [] as any[],
  update: [] as any[],
  delete: [] as any[],
}));

vi.mock('../util/prismaClient.js', async importOriginal => {
  const reale = await importOriginal<typeof import('../util/prismaClient.js')>();
  const base = reale.prisma as any;
  const client: any = {
    ...base,
    user: {
      ...(base.user ?? {}),
      findFirst: async () => ({ ruolo: stato.ruoloSessione, stato: 'attivo', sessionVersion: 0 }),
      findUnique: async () => ({ nome: 'Utente Test', email: 'u@test.it' }),
    },
    // Guard di sessione per il ruolo cliente: interroga `cliente.findFirst` con sessionVersion.
    cliente: {
      ...(base.cliente ?? {}),
      findFirst: async (args: any) =>
        args?.select?.sessionVersion !== undefined && !args?.select?.nome ? { sessionVersion: 0 } : null,
    },
    notaBeta: {
      ...(base.notaBeta ?? {}),
      findMany: async () => stato.elenco,
      findFirst: async () => stato.nota,
      create: async (args: any) => { stato.create.push(args); return { id: 'nb-1', ...args?.data }; },
      update: async (args: any) => { stato.update.push(args); return { id: args?.where?.id, ...args?.data }; },
      delete: async (args: any) => { stato.delete.push(args); return {}; },
    },
  };
  client.$transaction = async (fn: any) => fn(client);
  client.$executeRaw = async () => 1;
  return { ...reale, prisma: client };
});

import { buildServer } from '../server.js';
import { signJwt } from '../util/jwt.js';

const TENANT = '00000000-0000-0000-0000-000000000001';
async function call(method: string, url: string, payload?: any, ruolo = 'advisor', userId = 'usr-test') {
  stato.ruoloSessione = ruolo;
  stato.userId = userId;
  // Per il ruolo cliente il guard esige l'identità `client-<clienteId>`.
  const uid = ruolo === 'cliente' ? `client-cli-1` : userId;
  const token = signJwt({ userId: uid, tenantId: TENANT, ruolo: ruolo as any, email: `${ruolo}@test.it`, sessionVersion: 0 });
  const server = await buildServer({} as any);
  return server.inject({ method: method as any, url, headers: { authorization: `Bearer ${token}`, 'x-tenant-id': TENANT, 'content-type': 'application/json' }, payload });
}

beforeEach(() => {
  stato.nota = null;
  stato.elenco = [];
  stato.create.length = 0;
  stato.update.length = 0;
  stato.delete.length = 0;
});

describe('GET /note-beta — elenco completo', () => {
  it('un cliente del portale non accede alle note → 403', async () => {
    const res = await call('GET', '/note-beta', undefined, 'cliente');
    expect(res.statusCode).toBe(403);
  });

  it('elenco completo senza filtro pagina → riservato al responsabile (collaboratore 403)', async () => {
    const res = await call('GET', '/note-beta', undefined, 'collaboratore_interno');
    expect(res.statusCode).toBe(403);
  });

  it('filtro stato non valido → 400', async () => {
    const res = await call('GET', '/note-beta?pagina=/primanota&stato=boh');
    expect(res.statusCode).toBe(400);
  });

  it('un collaboratore legge le note di UNA pagina → 200', async () => {
    stato.elenco = [{ id: 'nb-1', pagina: '/primanota', stato: 'aperta' }];
    const res = await call('GET', '/note-beta?pagina=/primanota', undefined, 'collaboratore_interno');
    expect(res.statusCode).toBe(200);
  });
});

describe('POST /note-beta — scrivere una nota', () => {
  it('un cliente non può scrivere note → 403', async () => {
    const res = await call('POST', '/note-beta', { percorso: '/', testo: 'ciao' }, 'cliente');
    expect(res.statusCode).toBe(403);
    expect(stato.create).toHaveLength(0);
  });

  it('percorso che non inizia con / → 400', async () => {
    const res = await call('POST', '/note-beta', { percorso: 'primanota', testo: 'ciao mondo' }, 'collaboratore_interno');
    expect(res.statusCode).toBe(400);
    expect(stato.create).toHaveLength(0);
  });

  it('testo troppo corto → 400', async () => {
    const res = await call('POST', '/note-beta', { percorso: '/', testo: 'ab' }, 'collaboratore_interno');
    expect(res.statusCode).toBe(400);
    expect(stato.create).toHaveLength(0);
  });

  it('nota valida → 201', async () => {
    const res = await call('POST', '/note-beta', { percorso: '/primanota', tipo: 'miglioramento', testo: 'Il bottone non risponde' }, 'collaboratore_interno');
    expect(res.statusCode).toBe(201);
    expect(stato.create).toHaveLength(1);
  });
});

describe('PATCH /note-beta/:id — segnare risolta', () => {
  it('un collaboratore non può segnare risolta → 403', async () => {
    const res = await call('PATCH', '/note-beta/nb-1', { stato: 'risolta' }, 'collaboratore_interno');
    expect(res.statusCode).toBe(403);
    expect(stato.update).toHaveLength(0);
  });

  it('stato non valido → 400', async () => {
    const res = await call('PATCH', '/note-beta/nb-1', { stato: 'chiusa' });
    expect(res.statusCode).toBe(400);
  });

  it('nota inesistente → 404', async () => {
    stato.nota = null;
    const res = await call('PATCH', '/note-beta/nb-1', { stato: 'risolta' });
    expect(res.statusCode).toBe(404);
  });

  it('lo studio segna risolta → 200', async () => {
    stato.nota = { id: 'nb-1', stato: 'aperta' };
    const res = await call('PATCH', '/note-beta/nb-1', { stato: 'risolta' });
    expect(res.statusCode).toBe(200);
    expect(stato.update[0].data.stato).toBe('risolta');
  });
});

describe('DELETE /note-beta/:id — eliminare', () => {
  it('un cliente non può eliminare → 403', async () => {
    const res = await call('DELETE', '/note-beta/nb-1', undefined, 'cliente');
    expect(res.statusCode).toBe(403);
    expect(stato.delete).toHaveLength(0);
  });

  it('nota inesistente → 404', async () => {
    stato.nota = null;
    const res = await call('DELETE', '/note-beta/nb-1');
    expect(res.statusCode).toBe(404);
  });

  it('un collaboratore NON può eliminare la nota di un altro (o una già risolta) → 403', async () => {
    stato.nota = { id: 'nb-1', userId: 'altro-utente', stato: 'aperta', pagina: '/' , autoreNome: 'X' };
    const res = await call('DELETE', '/note-beta/nb-1', undefined, 'collaboratore_interno', 'usr-test');
    expect(res.statusCode).toBe(403);
    expect(stato.delete).toHaveLength(0);
  });

  it('il collaboratore può eliminare la PROPRIA nota ancora aperta → 200', async () => {
    stato.nota = { id: 'nb-1', userId: 'usr-test', stato: 'aperta', pagina: '/', autoreNome: 'Io' };
    const res = await call('DELETE', '/note-beta/nb-1', undefined, 'collaboratore_interno', 'usr-test');
    expect(res.statusCode).toBe(200);
    expect(stato.delete).toHaveLength(1);
  });

  it('l\'advisor può eliminare qualunque nota → 200', async () => {
    stato.nota = { id: 'nb-1', userId: 'altro-utente', stato: 'risolta', pagina: '/', autoreNome: 'X' };
    const res = await call('DELETE', '/note-beta/nb-1', undefined, 'advisor', 'usr-test');
    expect(res.statusCode).toBe(200);
    expect(stato.delete).toHaveLength(1);
  });
});
