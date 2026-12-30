// Rotte addendum del portale: il cliente chiede di aggiungere una prestazione/modulo su un
// progetto; lo studio gestisce la richiesta (in_preparazione / pronta / rifiutata).
//   GET/POST /portal/addendum  (lato cliente)
//   GET /addendum, POST /addendum/:id/stato  (lato studio)
// Senza database: gli argomenti scritti a Prisma sono l'oggetto delle asserzioni.
import { describe, it, expect, beforeEach, vi } from 'vitest';

const stato = vi.hoisted(() => ({
  progetto: null as any,       // progetto del cliente (per la richiesta addendum)
  clienteLang: null as any,    // { nome } risalito per la notifica
  richiestaStudio: null as any, // richiesta letta per aggiornare lo stato
  elenco: [] as any[],
  createAddendum: [] as any[],
  updateAddendum: [] as any[],
}));

vi.mock('../util/prismaClient.js', async importOriginal => {
  const reale = await importOriginal<typeof import('../util/prismaClient.js')>();
  const base = reale.prisma as any;
  const client: any = {
    ...base,
    user: { ...(base.user || {}), findFirst: async () => ({ ruolo: 'advisor', stato: 'attivo', sessionVersion: 0 }) },
    cliente: {
      ...(base.cliente || {}),
      findFirst: async (args: any) => {
        if (args?.select?.sessionVersion !== undefined && !args?.select?.nome) return { sessionVersion: 0 };
        return stato.clienteLang;
      },
    },
    progetto: { ...(base.progetto || {}), findFirst: async () => stato.progetto },
    richiestaAddendum: {
      ...(base.richiestaAddendum || {}),
      findMany: async () => stato.elenco,
      findFirst: async () => stato.richiestaStudio,
      create: async (args: any) => { stato.createAddendum.push(args); return { id: 'add-1', ...args?.data }; },
      update: async (args: any) => { stato.updateAddendum.push(args); return { id: args?.where?.id, ...args?.data }; },
    },
  };
  client.$transaction = async (fn: any) => fn(client);
  client.$executeRaw = async () => 1;
  return { ...reale, prisma: client };
});

import { buildServer } from '../server.js';
import { signJwt } from '../util/jwt.js';

const TENANT = '00000000-0000-0000-0000-000000000001';
const tokenCliente = signJwt({ userId: 'client-cli-1', tenantId: TENANT, ruolo: 'cliente', email: 'cliente@test.it', sessionVersion: 0 });
const tokenStaff = signJwt({ userId: 'usr-test', tenantId: TENANT, ruolo: 'advisor', email: 'advisor@test.it', sessionVersion: 0 });

async function call(method: string, url: string, token: string, payload?: any) {
  const server = await buildServer({} as any);
  return server.inject({
    method: method as any, url,
    headers: { authorization: `Bearer ${token}`, 'x-tenant-id': TENANT, 'content-type': 'application/json' },
    payload,
  });
}

beforeEach(() => {
  stato.progetto = { id: 'proj-1', nome: 'Progetto Cliente' };
  stato.clienteLang = { nome: 'Holding Test' };
  stato.richiestaStudio = null;
  stato.elenco = [];
  stato.createAddendum.length = 0;
  stato.updateAddendum.length = 0;
});

describe('POST /portal/addendum — il cliente chiede un addendum', () => {
  it('testo vuoto → 400, nessuna scrittura', async () => {
    const res = await call('POST', '/portal/addendum', tokenCliente, { progettoId: 'proj-1', testoRichiesta: '   ' });
    expect(res.statusCode).toBe(400);
    expect(stato.createAddendum).toHaveLength(0);
  });

  it('nessun progetto del cliente (o progetto di un altro) → 404', async () => {
    stato.progetto = null; // nessun progetto che appartenga al cliente
    const res = await call('POST', '/portal/addendum', tokenCliente, { progettoId: 'proj-altrui', testoRichiesta: 'Aggiungi modulo X' });
    expect(res.statusCode).toBe(404);
    expect(stato.createAddendum).toHaveLength(0);
  });

  it('richiesta valida → 201 con stato "richiesta" e clienteId dalla sessione', async () => {
    const res = await call('POST', '/portal/addendum', tokenCliente, { progettoId: 'proj-1', testoRichiesta: 'Aggiungi modulo X' });
    expect(res.statusCode).toBe(201);
    const data = stato.createAddendum[0].data;
    expect(data.progettoId).toBe('proj-1');
    expect(data.testoRichiesta).toBe('Aggiungi modulo X');
    expect(data.stato).toBe('richiesta');
    expect(data.clienteId).toBe('cli-1');
  });

  it('senza progettoId usa il progetto più recente del cliente (la query filtra per clienteId)', async () => {
    const res = await call('POST', '/portal/addendum', tokenCliente, { testoRichiesta: 'Aggiungi modulo Y' });
    expect(res.statusCode).toBe(201);
    expect(stato.createAddendum[0].data.progettoId).toBe('proj-1');
  });
});

describe('GET /portal/addendum — il cliente legge le proprie richieste', () => {
  it('ritorna le richieste del cliente → 200', async () => {
    stato.elenco = [{ id: 'add-1', stato: 'richiesta' }];
    const res = await call('GET', '/portal/addendum', tokenCliente);
    expect(res.statusCode).toBe(200);
    expect(res.json().richieste).toHaveLength(1);
  });
});

describe('GET /addendum — lato studio', () => {
  it('un cliente non può elencare le richieste dello studio → 403', async () => {
    const res = await call('GET', '/addendum', tokenCliente);
    expect(res.statusCode).toBe(403);
  });

  it('lo studio vede le richieste → 200', async () => {
    stato.elenco = [{ id: 'add-1', stato: 'richiesta' }];
    const res = await call('GET', '/addendum', tokenStaff);
    expect(res.statusCode).toBe(200);
    expect(res.json().richieste).toHaveLength(1);
  });
});

describe('POST /addendum/:id/stato — lo studio aggiorna', () => {
  it('un cliente non può aggiornare → 403', async () => {
    const res = await call('POST', '/addendum/add-1/stato', tokenCliente, { stato: 'pronta' });
    expect(res.statusCode).toBe(403);
    expect(stato.updateAddendum).toHaveLength(0);
  });

  it('stato non valido → 400', async () => {
    stato.richiestaStudio = { id: 'add-1', stato: 'richiesta' };
    const res = await call('POST', '/addendum/add-1/stato', tokenStaff, { stato: 'inventato' });
    expect(res.statusCode).toBe(400);
    expect(stato.updateAddendum).toHaveLength(0);
  });

  it('richiesta inesistente → 404', async () => {
    stato.richiestaStudio = null;
    const res = await call('POST', '/addendum/add-1/stato', tokenStaff, { stato: 'pronta' });
    expect(res.statusCode).toBe(404);
  });

  it('aggiornamento valido → 200, stato e risposta studio salvati', async () => {
    stato.richiestaStudio = { id: 'add-1', stato: 'richiesta' };
    const res = await call('POST', '/addendum/add-1/stato', tokenStaff, { stato: 'pronta', rispostaStudio: 'Pronto, puoi procedere' });
    expect(res.statusCode).toBe(200);
    expect(stato.updateAddendum[0].data.stato).toBe('pronta');
    expect(stato.updateAddendum[0].data.rispostaStudio).toBe('Pronto, puoi procedere');
  });

  it('unico aggiornamento della sola risposta (senza stato) è accettato', async () => {
    stato.richiestaStudio = { id: 'add-1', stato: 'in_preparazione' };
    const res = await call('POST', '/addendum/add-1/stato', tokenStaff, { rispostaStudio: 'In lavorazione' });
    expect(res.statusCode).toBe(200);
    // lo stato non cambia se non inviato
    expect(stato.updateAddendum[0].data.stato).toBeUndefined();
    expect(stato.updateAddendum[0].data.rispostaStudio).toBe('In lavorazione');
  });
});
