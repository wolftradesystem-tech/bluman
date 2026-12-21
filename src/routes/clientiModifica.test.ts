// Rotta di modifica anagrafica cliente: PUT /clienti/:id.
//
// La regola che questa rotta deve far rispettare: le credenziali NON si cambiano da qui (solo dalla
// rotta dedicata, riservata ad advisor/super_admin). E la modifica è parziale: un campo non
// menzionato nel corpo non deve essere azzerato. Verifica senza database: l'oggetto scritto a
// Prisma è l'oggetto delle asserzioni.
import { describe, it, expect, beforeEach, vi } from 'vitest';

const stato = vi.hoisted(() => ({
  update: [] as any[],
  /** Cosa `prisma.cliente.update` restituisce (il record "aggiornato"). */
  risultato: {} as any,
}));

vi.mock('../util/prismaClient.js', async importOriginal => {
  const reale = await importOriginal<typeof import('../util/prismaClient.js')>();
  const base = reale.prisma as any;
  const client: any = {
    ...base,
    user: { ...(base.user || {}), findFirst: async () => ({ ruolo: 'advisor', stato: 'attivo', sessionVersion: 0 }) },
    cliente: {
      ...(base.cliente || {}),
      update: async (args: any) => {
        stato.update.push(args);
        return { id: args?.where?.id, nome: 'Aggiornato', piva: 'IT1', ...stato.risultato, ...args?.data };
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

async function modifica(payload: any) {
  const server = await buildServer({} as any);
  return server.inject({
    method: 'PUT', url: '/clienti/cli-1',
    headers: { authorization: `Bearer ${token}`, 'x-tenant-id': TENANT, 'content-type': 'application/json' },
    payload,
  });
}

beforeEach(() => {
  stato.update.length = 0;
  stato.risultato = {};
});

describe('PUT /clienti/:id — credenziali fuori dall\'anagrafica', () => {
  it('un corpo con `password` è rifiutato (400): si cambia solo dalla rotta dedicata', async () => {
    const res = await modifica({ nome: 'Nuovo nome', password: 'segreta123' });
    expect(res.statusCode).toBe(400);
    expect(res.json().errore).toMatch(/procedura dedicata|password/i);
    expect(stato.update).toHaveLength(0);
  });

  it('il rifiuto scatta sul corpo grezzo, anche con password più corta dello schema', async () => {
    const res = await modifica({ password: 'x' });
    expect(res.statusCode).toBe(400);
    expect(stato.update).toHaveLength(0);
  });
});

describe('PUT /clienti/:id — validazione', () => {
  it('email malformata → 400, nessuna scrittura', async () => {
    const res = await modifica({ email: 'non-una-email' });
    expect(res.statusCode).toBe(400);
    expect(stato.update).toHaveLength(0);
  });

  it('tipo cliente non valido → 400', async () => {
    const res = await modifica({ tipo: 'azienda' });
    expect(res.statusCode).toBe(400);
    expect(stato.update).toHaveLength(0);
  });

  it('aliquota IVA fuori range (150) → 400', async () => {
    const res = await modifica({ aliquotaIvaDefault: 150 });
    expect(res.statusCode).toBe(400);
    expect(stato.update).toHaveLength(0);
  });
});

describe('PUT /clienti/:id — modifica parziale (non azzera campi non menzionati)', () => {
  it('cambiando solo il nome, gli altri campi restano `undefined` (intatti a database)', async () => {
    const res = await modifica({ nome: 'Nuova Ragione S.r.l.' });
    expect(res.statusCode).toBe(200);
    const data = stato.update[0].data;
    expect(data.nome).toBe('Nuova Ragione S.r.l.');
    // Non menzionati → undefined (Prisma non li tocca), non null/''.
    expect(data.piva).toBeUndefined();
    expect(data.iban).toBeUndefined();
    expect(data.sdiCode).toBeUndefined();
    expect(data.aliquotaIvaDefault).toBeUndefined();
  });

  it('cambiando l\'email, la normalizza in minuscolo e la salva nella colonna', async () => {
    const res = await modifica({ email: 'Mario.Rossi@HoldingBeta.IT' });
    expect(res.statusCode).toBe(200);
    expect(stato.update[0].data.email).toBe('mario.rossi@holdingbeta.it');
  });

  it('`sedeLegale` e i sinonimi (`sede`) finiscono nella stessa colonna', async () => {
    await modifica({ sede: 'Via Sinonimo 2' });
    expect(stato.update[0].data.sedeLegale).toBe('Via Sinonimo 2');
  });

  it('`codFisc` (sinonimo) va in `codiceFiscale`', async () => {
    await modifica({ codFisc: 'RSSMRA80A01H501X' });
    expect(stato.update[0].data.codiceFiscale).toBe('RSSMRA80A01H501X');
  });

  it('i dati fiscali espliciti si salvano così come arrivano', async () => {
    const res = await modifica({ piva: 'IT09876543210', iban: 'IT60X0542811101000000123456', sdiCode: 'SUBM70N' });
    expect(res.statusCode).toBe(200);
    const data = stato.update[0].data;
    expect(data.piva).toBe('IT09876543210');
    expect(data.iban).toBe('IT60X0542811101000000123456');
    expect(data.sdiCode).toBe('SUBM70N');
  });

  it('la risposta non contiene mai `passwordHash` né `password`', async () => {
    stato.risultato = { id: 'cli-1', nome: 'X', passwordHash: 'abc:def' };
    const res = await modifica({ nome: 'X' });
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain('passwordHash');
    expect(res.body).not.toContain('abc:def');
  });
});
