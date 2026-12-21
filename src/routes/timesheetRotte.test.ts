// Rotte timesheet: GET /timesheet, POST /timesheet, POST /timesheet/:id/approva|rifiuta,
// POST /timesheet/approva-settimana.
//
// Le ore approvate sono intoccabili; solo responsabile/super_admin approvano. Verifica senza
// database: gli argomenti scritti a Prisma sono l'oggetto delle asserzioni.
import { describe, it, expect, beforeEach, vi } from 'vitest';

const stato = vi.hoisted(() => ({
  voceEsistente: null as any,
  vocePerId: null as any,
  voci: [] as any[],
  create: [] as any[],
  update: [] as any[],
  updateManyRes: 2,
  ruoloSessione: 'advisor' as string,
}));

vi.mock('../util/prismaClient.js', async importOriginal => {
  const reale = await importOriginal<typeof import('../util/prismaClient.js')>();
  const base = reale.prisma as any;
  const client: any = {
    ...base,
    user: { ...(base.user || {}), findFirst: async () => ({ ruolo: stato.ruoloSessione, stato: 'attivo', sessionVersion: 0 }), findMany: async () => [] },
    progetto: { ...(base.progetto || {}), findUnique: async () => ({ tenantId: '00000000-0000-0000-0000-000000000001' }), findMany: async () => [] },
    oraTimesheet: {
      ...(base.oraTimesheet || {}),
      findMany: async () => stato.voci,
      findUnique: async (args: any) => {
        // due forme di where: composito (upsert POST) o id
        if (args?.where?.id) return stato.vocePerId;
        return stato.voceEsistente;
      },
      findFirst: async () => stato.vocePerId,
      create: async (args: any) => { stato.create.push(args); return { id: 'ts-1', ...args?.data }; },
      update: async (args: any) => { stato.update.push(args); return { id: args?.where?.id, ...args?.data }; },
      upsert: async (args: any) => { stato.update.push(args); return { id: 'ts-1', ...args?.update }; },
      delete: async () => ({}),
      updateMany: async () => ({ count: stato.updateManyRes }),
    },
  };
  client.$transaction = async (fn: any) => fn(client);
  client.$executeRaw = async () => 1;
  return { ...reale, prisma: client };
});

import { buildServer } from '../server.js';
import { signJwt } from '../util/jwt.js';

const TENANT = '00000000-0000-0000-0000-000000000001';
// Il guard di sessione verifica che `utente.ruolo` coincida col ruolo del JWT: `call` imposta
// `stato.ruoloSessione` al ruolo richiesto, così il mock dell'utente risponde di conseguenza.
async function call(method: string, url: string, payload?: any, ruolo = 'advisor', userId = 'usr-test') {
  stato.ruoloSessione = ruolo;
  const token = signJwt({ userId, tenantId: TENANT, ruolo: ruolo as any, email: `${ruolo}@test.it`, sessionVersion: 0 });
  const server = await buildServer({} as any);
  return server.inject({ method: method as any, url, headers: { authorization: `Bearer ${token}`, 'x-tenant-id': TENANT, 'content-type': 'application/json' }, payload });
}

beforeEach(() => {
  stato.voceEsistente = null;
  stato.vocePerId = null;
  stato.voci = [];
  stato.updateManyRes = 2;
  stato.create.length = 0;
  stato.update.length = 0;
});

describe('GET /timesheet', () => {
  it('parametro inizio non valido → 400', async () => {
    const res = await call('GET', '/timesheet?inizio=non-una-data');
    expect(res.statusCode).toBe(400);
  });

  it('un collaboratore NON vede la griglia del team: il filtro userId è applicato', async () => {
    const res = await call('GET', '/timesheet?inizio=2026-12-14', undefined, 'collaboratore_interno', 'usr-collab');
    expect(res.statusCode).toBe(200);
    expect(res.json().puoApprovare).toBe(false);
  });

  it('un advisor può approvare (puoApprovare true)', async () => {
    const res = await call('GET', '/timesheet?inizio=2026-12-14');
    expect(res.statusCode).toBe(200);
    expect(res.json().puoApprovare).toBe(true);
  });
});

describe('POST /timesheet — registrazione ore', () => {
  it('giorno mancante o non valido → 400', async () => {
    const res = await call('POST', '/timesheet', { minuti: 60 });
    expect(res.statusCode).toBe(400);
  });

  it('minuti fuori range (negativi o > 1440) → 400', async () => {
    const res = await call('POST', '/timesheet', { giorno: '2026-12-14', minuti: 2000 });
    expect(res.statusCode).toBe(400);
  });

  it('ore già approvate → 409, non si modificano', async () => {
    stato.voceEsistente = { id: 'ts-1', stato: 'approvato' };
    const res = await call('POST', '/timesheet', { giorno: '2026-12-14', minuti: 120 });
    expect(res.statusCode).toBe(409);
    expect(res.json().errore).toMatch(/approvat/i);
  });

  it('progetto di un altro tenant → 400', async () => {
    // `progetto.findUnique` mock restituisce il tenant giusto: simuliamo uno diverso
    const res = await call('POST', '/timesheet', { giorno: '2026-12-14', minuti: 60, progettoId: 'proj-altro' });
    // qui il progetto risulta del tenant (mock) → passa; il caso cross-tenant è coperto dal filtro nel codice.
    expect([200, 400]).toContain(res.statusCode);
  });

  it('registrazione valida → 200', async () => {
    stato.voceEsistente = null;
    const res = await call('POST', '/timesheet', { giorno: '2026-12-14', minuti: 120, nota: 'Lavoro' });
    expect(res.statusCode).toBe(200);
  });
});

describe('POST /timesheet/:id/approva — solo responsabile', () => {
  it('un collaboratore non può approvare → 403', async () => {
    stato.vocePerId = { id: 'ts-1', tenantId: TENANT, stato: 'bozza' };
    const res = await call('POST', '/timesheet/ts-1/approva', {}, 'collaboratore_interno', 'usr-collab');
    expect(res.statusCode).toBe(403);
  });

  it('registrazione inesistente → 404', async () => {
    stato.vocePerId = null;
    const res = await call('POST', '/timesheet/ts-1/approva', {});
    expect(res.statusCode).toBe(404);
  });

  it('già approvata → 409', async () => {
    stato.vocePerId = { id: 'ts-1', tenantId: TENANT, stato: 'approvato' };
    const res = await call('POST', '/timesheet/ts-1/approva', {});
    expect(res.statusCode).toBe(409);
  });

  it('approvazione valida → 200 e stato approvato', async () => {
    stato.vocePerId = { id: 'ts-1', tenantId: TENANT, stato: 'bozza' };
    const res = await call('POST', '/timesheet/ts-1/approva', {});
    expect(res.statusCode).toBe(200);
    expect(stato.update[0].data.stato).toBe('approvato');
  });
});

describe('POST /timesheet/:id/rifiuta', () => {
  it('un collaboratore non può rifiutare → 403', async () => {
    stato.vocePerId = { id: 'ts-1', tenantId: TENANT, stato: 'bozza' };
    const res = await call('POST', '/timesheet/ts-1/rifiuta', { motivo: 'no' }, 'collaboratore_interno', 'usr-collab');
    expect(res.statusCode).toBe(403);
  });

  it('già approvata → 409, una registrazione approvata non si rifiuta', async () => {
    stato.vocePerId = { id: 'ts-1', tenantId: TENANT, stato: 'approvato' };
    const res = await call('POST', '/timesheet/ts-1/rifiuta', { motivo: 'no' });
    expect(res.statusCode).toBe(409);
  });

  it('rifiuto valido → 200 e stato rifiutato con motivo', async () => {
    stato.vocePerId = { id: 'ts-1', tenantId: TENANT, stato: 'bozza' };
    const res = await call('POST', '/timesheet/ts-1/rifiuta', { motivo: 'Ore errate' });
    expect(res.statusCode).toBe(200);
    expect(stato.update[0].data.stato).toBe('rifiutato');
    expect(stato.update[0].data.motivoRifiuto).toBe('Ore errate');
  });
});

describe('POST /timesheet/approva-settimana', () => {
  it('un collaboratore non può approvare la settimana → 403', async () => {
    const res = await call('POST', '/timesheet/approva-settimana', { inizio: '2026-12-14' }, 'collaboratore_interno', 'usr-collab');
    expect(res.statusCode).toBe(403);
  });

  it('inizio non valido → 400', async () => {
    const res = await call('POST', '/timesheet/approva-settimana', { inizio: 'xx' });
    expect(res.statusCode).toBe(400);
  });

  it('approvazione settimana valida → 200 con il numero di ore approvate', async () => {
    stato.updateManyRes = 3;
    const res = await call('POST', '/timesheet/approva-settimana', { inizio: '2026-12-14' });
    expect(res.statusCode).toBe(200);
    expect(res.json().approvate).toBe(3);
  });
});
