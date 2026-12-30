// Rotte dei solleciti di pagamento: insoluti, anteprima del testo e invio.
//   GET  /invoices/solleciti/insoluti
//   POST /invoices/scadenze/:id/anteprima-sollecito
//   POST /invoices/scadenze/:id/invia-sollecito
// Senza database e senza canali esterni: i servizi email/WhatsApp e Prisma sono sostituiti.
import { describe, it, expect, beforeEach, vi } from 'vitest';

const stato = vi.hoisted(() => ({
  scadenze: [] as any[],
  scadenza: null as any,
  tenant: null as any, // { ragioneSociale } per l'anteprima/invio
  sollecitiPrecedenti: [] as any[],
  invii: [] as any[],
}));

vi.mock('../util/prismaClient.js', async importOriginal => {
  const reale = await importOriginal<typeof import('../util/prismaClient.js')>();
  const base = reale.prisma as any;
  const client: any = {
    ...base,
    user: { ...(base.user ?? {}), findFirst: async () => ({ ruolo: 'advisor', stato: 'attivo', sessionVersion: 0 }) },
    scadenzaIncasso: {
      ...(base.scadenzaIncasso ?? {}),
      findMany: async () => stato.scadenze,
      findFirst: async () => stato.scadenza,
    },
    tenant: { ...(base.tenant ?? {}), findUnique: async () => stato.tenant },
    sollecito: {
      ...(base.sollecito ?? {}),
      findMany: async () => stato.sollecitiPrecedenti,
      create: async (args: any) => { stato.invii.push(args); return { id: 's-1', ...args?.data }; },
    },
  };
  client.$transaction = async (fn: any) => fn(client);
  client.$executeRaw = async () => 1;
  return { ...reale, prisma: client };
});

vi.mock('../services/emailService.js', async importOriginal => {
  const reale = await importOriginal<typeof import('../services/emailService.js')>();
  return { ...reale, inviaEmail: async () => ({ ok: true }) };
});

import { buildServer } from '../server.js';
import { signJwt } from '../util/jwt.js';

const TENANT = '00000000-0000-0000-0000-000000000001';
const token = signJwt({ userId: 'usr-test', tenantId: TENANT, ruolo: 'advisor', email: 'advisor@test.it', sessionVersion: 0 });

async function call(method: string, url: string, payload?: any) {
  const server = await buildServer({} as any);
  return server.inject({ method: method as any, url, headers: { authorization: `Bearer ${token}`, 'x-tenant-id': TENANT, 'content-type': 'application/json' }, payload });
}

function scadenza(over: Record<string, any> = {}) {
  return {
    id: 'scad-1', tenantId: TENANT, fatturaId: 'fatt-1', importoCentesimi: 122000, stato: 'in_attesa',
    dataScadenza: new Date('2026-01-01'),
    registrazioniRegistrate: [],
    fattura: { id: 'fatt-1', numero: 'FT-2026/001', clienteId: 'cli-1', cliente: { id: 'cli-1', nome: 'Holding Test', email: 'cliente@test.it' }, contoAccredito: null },
    ...over,
  };
}

beforeEach(() => {
  stato.scadenze = [];
  stato.scadenza = null;
  stato.tenant = { ragioneSociale: 'Studio Test S.r.l.' };
  stato.sollecitiPrecedenti = [];
  stato.invii.length = 0;
});

describe('GET /invoices/solleciti/insoluti', () => {
  it('lista vuota → 200 con array vuoto', async () => {
    stato.scadenze = [];
    const res = await call('GET', '/invoices/solleciti/insoluti');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([]);
  });

  it('una rata insoluta → 200 con la scadenza e il residuo calcolato', async () => {
    stato.scadenze = [scadenza({ registrazioniRegistrate: [{ importoIncassatoCentesimi: 22000 }] })];
    const res = await call('GET', '/invoices/solleciti/insoluti');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toHaveLength(1);
    // residuo = 122000 − 22000 = 100000
    expect(res.json()[0].capitaleResiduoCent).toBe(100000);
    expect(res.json()[0].importoIncassatoCent).toBe(22000);
  });
});

describe('POST /invoices/scadenze/:id/anteprima-sollecito', () => {
  it('scadenza inesistente → 404', async () => {
    stato.scadenza = null;
    const res = await call('POST', '/invoices/scadenze/scad-1/anteprima-sollecito', {});
    expect(res.statusCode).toBe(404);
  });

  it('studio senza ragione sociale → 409 (non si genera un sollecito senza intestatario)', async () => {
    stato.scadenza = scadenza();
    stato.tenant = { ragioneSociale: '' };
    const res = await call('POST', '/invoices/scadenze/scad-1/anteprima-sollecito', {});
    expect(res.statusCode).toBe(409);
    expect(res.json().errore).toMatch(/ragione sociale/i);
  });

  it('anteprima valida → 200 con il testo generato', async () => {
    stato.scadenza = scadenza();
    const res = await call('POST', '/invoices/scadenze/scad-1/anteprima-sollecito', { livello: '1_avviso_bonario' });
    expect(res.statusCode).toBe(200);
    // la risposta contiene il testo del sollecito (campo testo o simile)
    expect(JSON.stringify(res.json())).toMatch(/Holding Test|FT-2026\/001|sollecit/i);
  });
});

describe('POST /invoices/scadenze/:id/invia-sollecito', () => {
  it('livello non valido → 400 (validazione schema)', async () => {
    const res = await call('POST', '/invoices/scadenze/scad-1/invia-sollecito', { livello: 'inventato' });
    expect(res.statusCode).toBe(400);
    expect(stato.invii).toHaveLength(0);
  });

  it('scadenza inesistente → 404', async () => {
    stato.scadenza = null;
    const res = await call('POST', '/invoices/scadenze/scad-1/invia-sollecito', { livello: '1_avviso_bonario' });
    expect(res.statusCode).toBe(404);
  });

  it('studio senza ragione sociale → 409', async () => {
    stato.scadenza = scadenza();
    stato.tenant = { ragioneSociale: '' };
    const res = await call('POST', '/invoices/scadenze/scad-1/invia-sollecito', { livello: '1_avviso_bonario' });
    expect(res.statusCode).toBe(409);
  });

  it('canale email senza recapito → 400 (non si manda a un indirizzo inventato)', async () => {
    stato.scadenza = scadenza({ fattura: { id: 'fatt-1', numero: 'FT-2026/001', clienteId: 'cli-1', cliente: { id: 'cli-1', nome: 'Senza Email', email: '' }, contoAccredito: null } });
    const res = await call('POST', '/invoices/scadenze/scad-1/invia-sollecito', { livello: '1_avviso_bonario', canale: 'email' });
    expect(res.statusCode).toBe(400);
    expect(res.json().errore).toMatch(/indirizzo email/i);
    expect(stato.invii).toHaveLength(0);
  });
});
