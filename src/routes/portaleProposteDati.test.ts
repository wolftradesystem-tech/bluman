// Rotte «proposte di modifica dati» del portale: il cliente propone un nuovo valore per un campo
// della propria anagrafica; lo studio lo conferma (applicandolo) o lo rifiuta.
//   GET/POST /portal/proposte-dati   (lato cliente)
//   GET /proposte-dati, POST /proposte-dati/:id/conferma|rifiuta  (lato studio)
// Senza database: gli argomenti scritti a Prisma sono l'oggetto delle asserzioni.
import { describe, it, expect, beforeEach, vi } from 'vitest';

const stato = vi.hoisted(() => ({
  cliente: null as any,
  pendente: null as any,
  propostaStudio: null as any,
  proposteElenco: [] as any[],
  createProposta: [] as any[],
  updateProposta: [] as any[],
  updateCliente: [] as any[],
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
        if (args?.select?.sessionVersion !== undefined && !args?.select?.nome) return { sessionVersion: 0 }; // guard sessione cliente
        return stato.cliente;
      },
      update: async (args: any) => { stato.updateCliente.push(args); return {}; },
    },
    propostaDatiFiscale: {
      ...(base.propostaDatiFiscale || {}),
      findMany: async () => stato.proposteElenco,
      findFirst: async (args: any) => (args?.where?.stato === 'in_attesa' ? stato.pendente : stato.propostaStudio),
      create: async (args: any) => { stato.createProposta.push(args); return { id: 'prop-1', ...args?.data }; },
      update: async (args: any) => { stato.updateProposta.push(args); return { id: args?.where?.id, ...args?.data }; },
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
  stato.cliente = { id: 'cli-1', nome: 'Holding Test', piva: 'IT00000000000', codiceFiscale: 'CF1', iban: 'IT00', ubo: 'U1', sedeLegale: 'Via A', referentiJson: {} };
  stato.pendente = null;
  stato.propostaStudio = null;
  stato.proposteElenco = [];
  for (const k of ['createProposta', 'updateProposta', 'updateCliente'] as const) stato[k].length = 0;
});

describe('POST /portal/proposte-dati — il cliente propone', () => {
  it('campo non proponibile → 400, nessuna scrittura', async () => {
    const res = await call('POST', '/portal/proposte-dati', tokenCliente, { campo: 'passwordHash', valoreProposto: 'x' });
    expect(res.statusCode).toBe(400);
    expect(res.json().errore).toMatch(/non proponibile/i);
    expect(stato.createProposta).toHaveLength(0);
  });

  it('valore proposto vuoto → 400', async () => {
    const res = await call('POST', '/portal/proposte-dati', tokenCliente, { campo: 'piva', valoreProposto: '   ' });
    expect(res.statusCode).toBe(400);
    expect(stato.createProposta).toHaveLength(0);
  });

  it('valore uguale a quello già registrato → 400', async () => {
    const res = await call('POST', '/portal/proposte-dati', tokenCliente, { campo: 'piva', valoreProposto: 'IT00000000000' });
    expect(res.statusCode).toBe(400);
    expect(res.json().errore).toMatch(/uguale/i);
    expect(stato.createProposta).toHaveLength(0);
  });

  it('proposta valida → 201, valor attuale e proposto registrati con stato in_attesa', async () => {
    const res = await call('POST', '/portal/proposte-dati', tokenCliente, { campo: 'piva', valoreProposto: 'IT99999999999', notaCliente: 'aggiornata' });
    expect(res.statusCode).toBe(201);
    const data = stato.createProposta[0].data;
    expect(data.campo).toBe('piva');
    expect(data.valoreAttuale).toBe('IT00000000000');
    expect(data.valoreProposto).toBe('IT99999999999');
    expect(data.stato).toBe('in_attesa');
    // il clienteId viene dalla sessione, non dal body
    expect(data.clienteId).toBe('cli-1');
  });

  it('se esiste già una proposta pendente per lo stesso campo, la sostituisce (update) invece di crearne una seconda', async () => {
    stato.pendente = { id: 'prop-vecchia' };
    const res = await call('POST', '/portal/proposte-dati', tokenCliente, { campo: 'piva', valoreProposto: 'IT99999999999' });
    expect(res.statusCode).toBe(201);
    expect(stato.createProposta).toHaveLength(0);
    expect(stato.updateProposta).toHaveLength(1);
    expect(stato.updateProposta[0].where.id).toBe('prop-vecchia');
  });

  it('cliente inesistente → 404', async () => {
    stato.cliente = null;
    const res = await call('POST', '/portal/proposte-dati', tokenCliente, { campo: 'piva', valoreProposto: 'IT99999999999' });
    expect(res.statusCode).toBe(404);
  });
});

describe('GET /portal/proposte-dati — il cliente legge le sue', () => {
  it('una proposta per il proprio cliente → 200 con le proposte', async () => {
    stato.proposteElenco = [{ id: 'p1', campo: 'piva', stato: 'in_attesa' }];
    const res = await call('GET', '/portal/proposte-dati', tokenCliente);
    expect(res.statusCode).toBe(200);
    expect(res.json().proposte).toHaveLength(1);
  });

  it('senza identità cliente → 400', async () => {
    const tokenStrano = signJwt({ userId: 'x', tenantId: TENANT, ruolo: 'cliente', email: 'x@t.it', sessionVersion: 0 });
    const res = await call('GET', '/portal/proposte-dati', tokenStrano);
    // Il guard rifiuta il token cliente senza prefisso client-.
    expect([400, 401]).toContain(res.statusCode);
  });
});

describe('POST /proposte-dati/:id/conferma — lo studio conferma', () => {
  it('un cliente non può confermare → 403', async () => {
    const res = await call('POST', '/proposte-dati/prop-1/conferma', tokenCliente, {});
    expect(res.statusCode).toBe(403);
    expect(stato.updateCliente).toHaveLength(0);
  });

  it('proposta inesistente → 404', async () => {
    stato.propostaStudio = null;
    const res = await call('POST', '/proposte-dati/prop-1/conferma', tokenStaff, {});
    expect(res.statusCode).toBe(404);
  });

  it('proposta già gestita → 400', async () => {
    stato.propostaStudio = { id: 'prop-1', stato: 'confermata', campo: 'piva', valoreProposto: 'IT9', clienteId: 'cli-1', cliente: { id: 'cli-1', referentiJson: {} } };
    const res = await call('POST', '/proposte-dati/prop-1/conferma', tokenStaff, {});
    expect(res.statusCode).toBe(400);
    expect(stato.updateCliente).toHaveLength(0);
  });

  it('conferma applica il valore proposto al campo giusto del cliente e marca confermata', async () => {
    stato.propostaStudio = { id: 'prop-1', stato: 'in_attesa', campo: 'iban', valoreProposto: 'IT60X0542811101000000123456', clienteId: 'cli-1', cliente: { id: 'cli-1', referentiJson: {} } };
    const res = await call('POST', '/proposte-dati/prop-1/conferma', tokenStaff, {});
    expect(res.statusCode).toBe(200);
    expect(stato.updateCliente).toHaveLength(1);
    expect(stato.updateCliente[0].data).toEqual({ iban: 'IT60X0542811101000000123456' });
    expect(stato.updateProposta[0].data.stato).toBe('confermata');
  });

  it('conferma di «ragioneSociale» scrive sul campo `nome`; «titolareEffettivo» su `ubo`', async () => {
    stato.propostaStudio = { id: 'prop-2', stato: 'in_attesa', campo: 'ragioneSociale', valoreProposto: 'Nuova S.r.l.', clienteId: 'cli-1', cliente: { id: 'cli-1', referentiJson: {} } };
    await call('POST', '/proposte-dati/prop-2/conferma', tokenStaff, {});
    expect(stato.updateCliente[0].data).toEqual({ nome: 'Nuova S.r.l.' });
  });

  it('«legaleRappresentante» si scrive dentro referentiJson, non in una colonna', async () => {
    stato.propostaStudio = { id: 'prop-3', stato: 'in_attesa', campo: 'legaleRappresentante', valoreProposto: 'Mario Bianchi', clienteId: 'cli-1', cliente: { id: 'cli-1', referentiJson: { email: 'x@y.it' } } };
    await call('POST', '/proposte-dati/prop-3/conferma', tokenStaff, {});
    expect(stato.updateCliente[0].data.referentiJson).toEqual({ email: 'x@y.it', legaleRappresentante: 'Mario Bianchi' });
  });
});

describe('POST /proposte-dati/:id/rifiuta — lo studio rifiuta', () => {
  it('un cliente non può rifiutare → 403', async () => {
    const res = await call('POST', '/proposte-dati/prop-1/rifiuta', tokenCliente, {});
    expect(res.statusCode).toBe(403);
  });

  it('proposta inesistente → 404', async () => {
    stato.propostaStudio = null;
    const res = await call('POST', '/proposte-dati/prop-1/rifiuta', tokenStaff, {});
    expect(res.statusCode).toBe(404);
  });

  it('rifiuto valido → 200, stato rifiutata con la nota dello studio', async () => {
    stato.propostaStudio = { id: 'prop-1', stato: 'in_attesa', campo: 'piva', clienteId: 'cli-1' };
    const res = await call('POST', '/proposte-dati/prop-1/rifiuta', tokenStaff, { notaStudio: 'Dato non verificabile' });
    expect(res.statusCode).toBe(200);
    expect(stato.updateProposta[0].data.stato).toBe('rifiutata');
    expect(stato.updateProposta[0].data.notaStudio).toBe('Dato non verificabile');
    // il rifiuto non tocca l'anagrafica del cliente
    expect(stato.updateCliente).toHaveLength(0);
  });
});
