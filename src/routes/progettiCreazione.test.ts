// Rotta di creazione progetto: POST /progetti.
//
// Il progetto nasce in stato `pre_project`, con `valoreTotale` a 0 (lo alza l'accettazione del
// preventivo, §16) e un `numeroContratto` progressivo assegnato dal BACKEND (§2.8) — non dal client.
// Verifica di validazione, numerazione e dei cancelli senza database; gli argomenti scritti a Prisma
// sono l'oggetto delle asserzioni. Il motore di stato ha i suoi test (`stateEngine.test.ts`).
import { describe, it, expect, beforeEach, vi } from 'vitest';

const stato = vi.hoisted(() => ({
  /** Progetti già esistenti (per la numerazione del contratto). */
  esistenti: [] as Array<{ numeroContratto: string | null }>,
  /** Se true, `progetto.create` lancia la violazione di chiave esterna (P2003: cliente inesistente). */
  clienteInesistente: false,
  create: [] as any[],
}));

vi.mock('../util/prismaClient.js', async importOriginal => {
  const reale = await importOriginal<typeof import('../util/prismaClient.js')>();
  const base = reale.prisma as any;
  const client: any = {
    ...base,
    user: { ...(base.user || {}), findFirst: async () => ({ ruolo: 'advisor', stato: 'attivo', sessionVersion: 0 }) },
    progetto: {
      ...(base.progetto || {}),
      // Il mock rispetta il filtro `startsWith` del numero contratto, come farebbe il database:
      // senza questo la numerazione vedrebbe anche gli anni precedenti.
      findMany: async (args: any) => {
        const prefisso = args?.where?.numeroContratto?.startsWith;
        return prefisso
          ? stato.esistenti.filter((p) => (p.numeroContratto ?? '').startsWith(prefisso))
          : stato.esistenti;
      },
      create: async (args: any) => {
        if (stato.clienteInesistente) {
          const err: any = new Error('FK violation');
          err.code = 'P2003';
          throw err;
        }
        stato.create.push(args);
        return { id: 'proj-nuovo', ...args?.data, cliente: { id: args?.data?.clienteId }, giurisdizionePrimaria: null };
      },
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

async function crea(payload: any) {
  const server = await buildServer({} as any);
  return server.inject({
    method: 'POST', url: '/progetti',
    headers: { authorization: `Bearer ${token}`, 'x-tenant-id': TENANT, 'content-type': 'application/json' },
    payload,
  });
}

beforeEach(() => {
  stato.esistenti = [];
  stato.clienteInesistente = false;
  stato.create.length = 0;
});

describe('POST /progetti — validazione', () => {
  it('senza clienteId → 400, nessuna scrittura', async () => {
    const res = await crea({ nome: 'Progetto senza cliente' });
    expect(res.statusCode).toBe(400);
    expect(stato.create).toHaveLength(0);
  });

  it('senza nome → 400', async () => {
    const res = await crea({ clienteId: 'cli-1' });
    expect(res.statusCode).toBe(400);
    expect(stato.create).toHaveLength(0);
  });

  it('nome vuoto → 400', async () => {
    const res = await crea({ clienteId: 'cli-1', nome: '' });
    expect(res.statusCode).toBe(400);
    expect(stato.create).toHaveLength(0);
  });
});

describe('POST /progetti — cliente inesistente (P2003)', () => {
  it('cliente che non esiste → 400 con messaggio chiaro, non un 201 costruito in memoria', async () => {
    stato.clienteInesistente = true;
    const res = await crea({ clienteId: 'cli-fantasma', nome: 'Progetto orfano' });
    expect(res.statusCode).toBe(400);
    expect(res.json().errore).toMatch(/cliente indicato non esiste/i);
    expect(stato.create).toHaveLength(0);
  });
});

describe('POST /progetti — stato iniziale e numerazione', () => {
  it('il progetto nasce pre_project con valoreTotale 0 (lo alza il preventivo)', async () => {
    const res = await crea({ clienteId: 'cli-1', nome: 'Nuovo incarico' });
    expect(res.statusCode).toBe(201);
    const data = stato.create[0].data;
    expect(data.stato).toBe('pre_project');
    expect(data.valoreTotale).toBe(0);
    expect(data.clienteId).toBe('cli-1');
    expect(data.nome).toBe('Nuovo incarico');
  });

  it('primo progetto dell\'anno: numero contratto EL-<anno>-001', async () => {
    stato.esistenti = [];
    await crea({ clienteId: 'cli-1', nome: 'Primo' });
    const anno = new Date().getUTCFullYear();
    expect(stato.create[0].data.numeroContratto).toBe(`EL-${anno}-001`);
  });

  it('numerazione progressiva: dopo 001 e 005 esistenti, il prossimo è 006', async () => {
    const anno = new Date().getUTCFullYear();
    stato.esistenti = [
      { numeroContratto: `EL-${anno}-001` },
      { numeroContratto: `EL-${anno}-005` },
      { numeroContratto: `EL-${anno - 1}-099` }, // anno precedente: ignorato
    ];
    await crea({ clienteId: 'cli-1', nome: 'Nuovo' });
    expect(stato.create[0].data.numeroContratto).toBe(`EL-${anno}-006`);
  });

  it('la giurisdizione primaria prevale su giurisdizioneId', async () => {
    await crea({ clienteId: 'cli-1', nome: 'X', giurisdizioneId: 'g-vecchia', giurisdizionePrimariaId: 'g-primaria' });
    expect(stato.create[0].data.giurisdizionePrimariaId).toBe('g-primaria');
  });
});
