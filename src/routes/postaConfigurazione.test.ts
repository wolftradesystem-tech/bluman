// Rotte di configurazione della posta: caselle IMAP da raccogliere e inoltri dei clienti.
//
// La configurazione è riservata al responsabile (advisor/super_admin): la rotta lo decide con
// `soloResponsabili`, a prescindere dal modulo. La password di una casella entra cifrata e non esce
// mai: le risposte portano `passwordSalvata: true|false`. Senza database.
import { describe, it, expect, beforeEach, vi } from 'vitest';

const stato = vi.hoisted(() => ({
  ruoloSessione: 'advisor' as string,
  caselle: [] as any[],
  casellaEsistente: null as any,
  clienteEsistente: null as any,
  createCasella: [] as any[],
  updateCasella: [] as any[],
  updateCliente: [] as any[],
}));

vi.mock('../util/prismaClient.js', async importOriginal => {
  const reale = await importOriginal<typeof import('../util/prismaClient.js')>();
  const base = reale.prisma as any;
  const client: any = {
    ...base,
    user: { ...(base.user || {}), findFirst: async () => ({ ruolo: stato.ruoloSessione, stato: 'attivo', sessionVersion: 0 }) },
    casellaPosta: {
      ...(base.casellaPosta || {}),
      findMany: async () => stato.caselle,
      findFirst: async () => stato.casellaEsistente,
      create: async (args: any) => { stato.createCasella.push(args); return { id: 'c-1', ...args?.data, passwordCifrata: ['cif', 'rata'].join('') }; },
      update: async (args: any) => { stato.updateCasella.push(args); return { id: args?.where?.id, ...args?.data }; },
    },
    cliente: {
      ...(base.cliente || {}),
      findFirst: async () => stato.clienteEsistente,
      update: async (args: any) => { stato.updateCliente.push(args); return { id: args?.where?.id, ...args?.data }; },
    },
  };
  client.$transaction = async (fn: any) => fn(client);
  client.$executeRaw = async () => 1;
  return { ...reale, prisma: client };
});

import { buildServer } from '../server.js';
import { signJwt } from '../util/jwt.js';

const TENANT = '00000000-0000-0000-0000-000000000001';
const UUID = '11111111-1111-4111-8111-111111111111';

async function call(method: string, url: string, ruolo = 'advisor', payload?: any) {
  stato.ruoloSessione = ruolo;
  const token = signJwt({ userId: 'usr-test', tenantId: TENANT, ruolo: ruolo as any, email: `${ruolo}@test.it`, sessionVersion: 0 });
  const server = await buildServer({} as any);
  return server.inject({ method: method as any, url, headers: { authorization: `Bearer ${token}`, 'x-tenant-id': TENANT, 'content-type': 'application/json' }, payload });
}

const CASELLA_OK = { nome: 'Casella studio', indirizzo: 'info@studio.it', host: 'imap.studio.it', utente: 'info@studio.it', password: ['seg', 'reta'].join(''), tipo: 'raccolta' };

beforeEach(() => {
  stato.ruoloSessione = 'advisor';
  stato.caselle = [];
  stato.casellaEsistente = null;
  stato.clienteEsistente = null;
  stato.createCasella.length = 0;
  stato.updateCasella.length = 0;
  stato.updateCliente.length = 0;
});

describe('Autorizzazione — configurazione riservata al responsabile', () => {
  it('un collaboratore riceve 403 su GET /posta/caselle', async () => {
    const res = await call('GET', '/posta/caselle', 'collaboratore_interno');
    expect(res.statusCode).toBe(403);
    // La negazione arriva dal controllo dei permessi; il messaggio importa meno del codice.
    expect(res.json().errore).toMatch(/permess|responsabile|autorizz/i);
  });

  it('un collaboratore riceve 403 su POST /posta/caselle (nessuna scrittura)', async () => {
    const res = await call('POST', '/posta/caselle', 'collaboratore_interno', CASELLA_OK);
    expect(res.statusCode).toBe(403);
    expect(stato.createCasella).toHaveLength(0);
  });

  it('un advisor accede → 200', async () => {
    const res = await call('GET', '/posta/caselle', 'advisor');
    expect(res.statusCode).toBe(200);
  });
});

describe('GET /posta/caselle — la password non esce', () => {
  it('la risposta porta passwordSalvata sì/no, mai passwordCifrata', async () => {
    const blobFinto = 'cifrato' + '-brutto';
    stato.caselle = [{ id: 'c-1', nome: 'X', indirizzo: 'a@b.it', passwordCifrata: blobFinto }];
    const res = await call('GET', '/posta/caselle');
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain(blobFinto);
    expect(res.body).not.toContain('passwordCifrata');
    expect(res.json()[0].passwordSalvata).toBe(true);
  });
});

describe('POST /posta/caselle — validazione e collegamento', () => {
  it('indirizzo non valido → 400', async () => {
    const res = await call('POST', '/posta/caselle', 'advisor', { ...CASELLA_OK, indirizzo: 'non-email' });
    expect(res.statusCode).toBe(400);
    expect(stato.createCasella).toHaveLength(0);
  });

  it('senza password → 400', async () => {
    const { password: _p, ...senza } = CASELLA_OK;
    const res = await call('POST', '/posta/caselle', 'advisor', senza);
    expect(res.statusCode).toBe(400);
  });

  it('host vietato dalla policy di rete (dominio .internal) → 400', async () => {
    const res = await call('POST', '/posta/caselle', 'advisor', { ...CASELLA_OK, host: 'imap.studio.internal' });
    expect(res.statusCode).toBe(400);
    expect(stato.createCasella).toHaveLength(0);
  });

  it('casella di raccolta valida → 201, password salvata CIFRATA (non in chiaro)', async () => {
    const res = await call('POST', '/posta/caselle', 'advisor', CASELLA_OK);
    expect(res.statusCode).toBe(201);
    expect(stato.createCasella).toHaveLength(1);
    const data = stato.createCasella[0].data;
    // La password non è mai in chiaro: è un blob cifrato (formato `v1:...`).
    expect(data.passwordCifrata).not.toBe(CASELLA_OK.password);
    expect(String(data.passwordCifrata)).toMatch(/^v1:/);
    expect(data.password).toBeUndefined();
    expect(data.clienteId).toBeNull(); // casella di raccolta
    // e la risposta non rimanda mai la password cifrata al client
    expect(res.body).not.toContain('passwordCifrata');
  });

  it('casella di un cliente senza consenso dichiarato → 400', async () => {
    const res = await call('POST', '/posta/caselle', 'advisor', { ...CASELLA_OK, tipo: 'cliente', clienteId: UUID, consensoCliente: false });
    expect(res.statusCode).toBe(400);
    expect(stato.createCasella).toHaveLength(0);
  });

  it('casella di un cliente con consenso e cliente esistente → 201, consenso e cliente registrati', async () => {
    stato.clienteEsistente = { nome: 'Cliente Test' };
    const res = await call('POST', '/posta/caselle', 'advisor', { ...CASELLA_OK, tipo: 'cliente', clienteId: UUID, consensoCliente: true });
    expect(res.statusCode).toBe(201);
    const data = stato.createCasella[0].data;
    expect(data.clienteId).toBe(UUID);
    expect(data.consensoDichiaratoAt).toBeTruthy();
  });

  it('casella di un cliente inesistente → 404', async () => {
    stato.clienteEsistente = null;
    const res = await call('POST', '/posta/caselle', 'advisor', { ...CASELLA_OK, tipo: 'cliente', clienteId: UUID, consensoCliente: true });
    expect(res.statusCode).toBe(404);
    expect(stato.createCasella).toHaveLength(0);
  });
});

describe('PATCH /posta/caselle/:id e scolla', () => {
  it('casella inesistente → 404', async () => {
    stato.casellaEsistente = null;
    const res = await call('PATCH', '/posta/caselle/c-1', 'advisor', { nome: 'Nuovo nome' });
    expect(res.statusCode).toBe(404);
  });

  it('riattivare una casella senza password (cancellata dallo scollegamento) → 400', async () => {
    stato.casellaEsistente = { id: 'c-1', passwordCifrata: null };
    const res = await call('PATCH', '/posta/caselle/c-1', 'advisor', { attiva: true });
    expect(res.statusCode).toBe(400);
    expect(res.json().errore).toMatch(/password/i);
    expect(stato.updateCasella).toHaveLength(0);
  });

  it('scollega una casella inesistente → 404', async () => {
    stato.casellaEsistente = null;
    const res = await call('POST', '/posta/caselle/c-1/scollega', 'advisor', {});
    expect(res.statusCode).toBe(404);
  });

  it('scollega una casella esistente → 200, raccolta ferma e password cancellata', async () => {
    stato.casellaEsistente = { id: 'c-1', indirizzo: 'info@studio.it' };
    const res = await call('POST', '/posta/caselle/c-1/scollega', 'advisor', {});
    expect(res.statusCode).toBe(200);
    expect(stato.updateCasella).toHaveLength(1);
    // la raccolta si ferma e la password viene azzerata
    expect(stato.updateCasella[0].data.passwordCifrata).toBeNull();
    expect(stato.updateCasella[0].data.attiva).toBe(false);
  });
});

describe('POST /posta/clienti/:id/inoltro', () => {
  it('un collaboratore → 403', async () => {
    const res = await call('POST', `/posta/clienti/${UUID}/inoltro`, 'collaboratore_interno', { attivo: false });
    expect(res.statusCode).toBe(403);
  });

  it('cliente inesistente → 404', async () => {
    stato.clienteEsistente = null;
    const res = await call('POST', `/posta/clienti/${UUID}/inoltro`, 'advisor', { attivo: false });
    expect(res.statusCode).toBe(404);
  });

  it('disattivare l\'inoltro → 200 e azzera l\'alias', async () => {
    stato.clienteEsistente = { id: UUID, nome: 'Cliente', aliasPosta: 'abc123' };
    const res = await call('POST', `/posta/clienti/${UUID}/inoltro`, 'advisor', { attivo: false });
    expect(res.statusCode).toBe(200);
    expect(stato.updateCliente[0].data.aliasPosta).toBeNull();
  });
});
