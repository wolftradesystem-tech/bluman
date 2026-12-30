// Rotte della firma «a nome dello studio» e delle richieste di modifica documento.
//   POST  /documenti/:id/firma-studio
//   POST  /documenti/:id/nuova-versione
//   GET   /documenti/:id/richieste-modifica
//   PATCH /documenti/richieste-modifica/:rid
//
// Regola di autorizzazione centrale: firmare a nome dello studio lo può solo il responsabile
// (advisor/super_admin). Il resto sono i cancelli di validazione del documento. Senza database.
import { describe, it, expect, beforeEach, vi } from 'vitest';

const stato = vi.hoisted(() => ({
  ruoloSessione: 'advisor' as string,
  documento: null as any,
  richiesta: null as any,
  elenco: [] as any[],
  updateRichiesta: [] as any[],
}));

vi.mock('../util/prismaClient.js', async importOriginal => {
  const reale = await importOriginal<typeof import('../util/prismaClient.js')>();
  const base = reale.prisma as any;
  const client: any = {
    ...base,
    user: { ...(base.user ?? {}), findFirst: async () => ({ ruolo: stato.ruoloSessione, stato: 'attivo', sessionVersion: 0 }) },
    documento: { ...(base.documento ?? {}), findFirst: async () => stato.documento },
    richiestaModificaDocumento: {
      ...(base.richiestaModificaDocumento ?? {}),
      findMany: async () => stato.elenco,
      findFirst: async () => stato.richiesta,
      update: async (args: any) => { stato.updateRichiesta.push(args); return { id: args?.where?.id, ...args?.data }; },
    },
  };
  client.$transaction = async (fn: any) => fn(client);
  client.$executeRaw = async () => 1;
  return { ...reale, prisma: client };
});

import { buildServer } from '../server.js';
import { signJwt } from '../util/jwt.js';

const TENANT = '00000000-0000-0000-0000-000000000001';
async function call(method: string, url: string, payload?: any, ruolo = 'advisor') {
  stato.ruoloSessione = ruolo;
  const token = signJwt({ userId: 'usr-test', tenantId: TENANT, ruolo: ruolo as any, email: `${ruolo}@test.it`, sessionVersion: 0 });
  const server = await buildServer({} as any);
  return server.inject({ method: method as any, url, headers: { authorization: `Bearer ${token}`, 'x-tenant-id': TENANT, 'content-type': 'application/json' }, payload });
}

beforeEach(() => {
  stato.ruoloSessione = 'advisor';
  stato.documento = null;
  stato.richiesta = null;
  stato.elenco = [];
  stato.updateRichiesta.length = 0;
});

describe('POST /documenti/:id/firma-studio — solo il responsabile firma a nome dello studio', () => {
  it('un collaboratore interno non può firmare a nome dello studio → 403', async () => {
    const res = await call('POST', '/documenti/doc-1/firma-studio', { modalita: 'grafometrica' }, 'collaboratore_interno');
    expect(res.statusCode).toBe(403);
    // Il 403 può arrivare dal controllo dei permessi del modulo o dal guard di ruolo della rotta:
    // quello che conta è che il collaboratore sia respinto.
    expect(res.json().errore).toMatch(/permess|responsabile|autorizz/i);
  });

  it('modalità di firma non valida → 400 (anche per l\'advisor)', async () => {
    stato.documento = { id: 'doc-1' };
    const res = await call('POST', '/documenti/doc-1/firma-studio', { modalita: 'inventata' }, 'advisor');
    expect(res.statusCode).toBe(400);
    expect(res.json().errore).toMatch(/modalità/i);
  });

  it('documento inesistente → 404', async () => {
    stato.documento = null;
    const res = await call('POST', '/documenti/doc-1/firma-studio', { modalita: 'grafometrica' }, 'advisor');
    expect(res.statusCode).toBe(404);
  });
});

describe('POST /documenti/:id/nuova-versione — validazione', () => {
  it('senza filename/contentBase64 → 400', async () => {
    const res = await call('POST', '/documenti/doc-1/nuova-versione', {}, 'advisor');
    expect(res.statusCode).toBe(400);
    expect(res.json().errore).toMatch(/obbligatori/i);
  });

  it('documento padre inesistente → 404', async () => {
    stato.documento = null;
    const res = await call('POST', '/documenti/doc-1/nuova-versione', { filename: 'v2.pdf', contentBase64: 'QQ==' }, 'advisor');
    expect(res.statusCode).toBe(404);
  });
});

describe('GET /documenti/:id/richieste-modifica', () => {
  it('ritorna le richieste di modifica del documento → 200', async () => {
    stato.elenco = [{ id: 'r-1', stato: 'aperta' }];
    const res = await call('GET', '/documenti/doc-1/richieste-modifica');
    expect(res.statusCode).toBe(200);
    expect(res.json().richieste).toHaveLength(1);
  });
});

describe('PATCH /documenti/richieste-modifica/:rid', () => {
  it('richiesta inesistente → 404', async () => {
    stato.richiesta = null;
    const res = await call('PATCH', '/documenti/richieste-modifica/r-1', { stato: 'risolta' });
    expect(res.statusCode).toBe(404);
    expect(stato.updateRichiesta).toHaveLength(0);
  });

  it('aggiorna stato e risposta studio → 200', async () => {
    stato.richiesta = { id: 'r-1', stato: 'aperta' };
    const res = await call('PATCH', '/documenti/richieste-modifica/r-1', { stato: 'risolta', rispostaStudio: 'Fatto' });
    expect(res.statusCode).toBe(200);
    expect(stato.updateRichiesta[0].data.stato).toBe('risolta');
    expect(stato.updateRichiesta[0].data.rispostaStudio).toBe('Fatto');
    expect(stato.updateRichiesta[0].data.rispostoAt).toBeTruthy();
  });
});
