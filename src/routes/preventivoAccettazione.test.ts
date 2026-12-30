// Rotta di accettazione del preventivo: POST /preventivi/:id/accetta.
//
// Questa rotta fa due cose: fa passare dal gate KYC (§8.1) l'avvio dell'incarico, poi delega
// l'istanziazione completa all'adapter (`app.accettaPreventivoEIstanzia`, che ha i suoi test).
// Qui si verifica la ROTTA: che il gate blocchi quando deve, che senza KYC passi, e che in ogni
// caso positivo l'istanziazione sia chiamata con l'id giusto. L'adapter è iniettato e spiato.
import { describe, it, expect, beforeEach, vi } from 'vitest';

const stato = vi.hoisted(() => ({
  /** Preventivo letto dal gate KYC (clienteId). `null` = nessun cliente, gate non applicabile. */
  preventivo: null as null | { clienteId: string },
  /** Modulo KYC attivo per lo studio. */
  kycAttivo: true,
  /** Fascicolo del cliente (stato). `null` = nessuna dipendenza KYC → non blocca. */
  fascicolo: null as null | { id: string; stato: string },
  /** Quante volte l'istanziazione dell'adapter è stata chiamata. */
  chiamateIstanziazione: [] as string[],
}));

vi.mock('../util/prismaClient.js', async importOriginal => {
  const reale = await importOriginal<typeof import('../util/prismaClient.js')>();
  const base = reale.prisma as any;
  const client: any = {
    ...base,
    user: { ...(base.user || {}), findFirst: async () => ({ ruolo: 'advisor', stato: 'attivo', sessionVersion: 0 }) },
    tenant: { ...base.tenant, findUnique: async () => ({ moduliConcessi: stato.kycAttivo ? ['kyc'] : [], moduliDisattivati: [] }) },
    tenantComplianceSettings: { ...(base.tenantComplianceSettings || {}), findUnique: async () => ({ regulatoryProfile: 'CSP_MFSA' }) },
    fascicoloKyc: { ...(base.fascicoloKyc || {}), findFirst: async () => stato.fascicolo },
    overrideKyc: { ...(base.overrideKyc || {}), findFirst: async () => null },
    preventivo: { ...(base.preventivo || {}), findFirst: async () => stato.preventivo },
  };
  client.$transaction = async (fn: any) => fn(client);
  client.$executeRaw = async () => 1;
  return { ...reale, prisma: client };
});

import { buildServer } from '../server.js';
import { signJwt } from '../util/jwt.js';

const TENANT = '00000000-0000-0000-0000-000000000001';
const token = signJwt({ userId: 'usr-test', tenantId: TENANT, ruolo: 'advisor', email: 'advisor@test.it', sessionVersion: 0 });

/** Adapter finto: registra le chiamate di istanziazione e risponde con un esito plausibile. */
function appFinta() {
  return {
    accettaPreventivoEIstanzia: async (id: string) => {
      stato.chiamateIstanziazione.push(id);
      return { moduliProgettoIds: ['m1', 'm2'] };
    },
  } as any;
}

async function accetta(id = 'prev-1') {
  const server = await buildServer(appFinta());
  return server.inject({
    method: 'POST', url: `/preventivi/${id}/accetta`,
    headers: { authorization: `Bearer ${token}`, 'x-tenant-id': TENANT, 'content-type': 'application/json' },
    payload: {},
  });
}

beforeEach(() => {
  stato.preventivo = { clienteId: 'cli-1' };
  stato.kycAttivo = true;
  stato.fascicolo = null;
  stato.chiamateIstanziazione.length = 0;
});

describe('POST /preventivi/:id/accetta — gate KYC (§8.1)', () => {
  it('KYC attivo + fascicolo del cliente non approvato → 409, e NON si istanzia', async () => {
    stato.kycAttivo = true;
    stato.fascicolo = { id: 'kyc-1', stato: 'in_raccolta' };
    const res = await accetta();
    expect(res.statusCode).toBe(409);
    expect(res.json().errore).toMatch(/KYC/i);
    expect(stato.chiamateIstanziazione).toHaveLength(0);
  });

  it('KYC attivo + fascicolo approvato → l\'istanziazione è chiamata (l\'incarico parte)', async () => {
    stato.kycAttivo = true;
    stato.fascicolo = { id: 'kyc-1', stato: 'approvato' };
    const res = await accetta('prev-ok');
    expect(res.statusCode).toBe(200);
    expect(stato.chiamateIstanziazione).toEqual(['prev-ok']);
  });

  it('KYC attivo + cliente senza pratica → non blocca, l\'istanziazione è chiamata', async () => {
    stato.kycAttivo = true;
    stato.fascicolo = null;
    const res = await accetta();
    expect(res.statusCode).toBe(200);
    expect(stato.chiamateIstanziazione).toHaveLength(1);
  });

  it('KYC spento per lo studio → il gate non si applica, l\'istanziazione è chiamata', async () => {
    stato.kycAttivo = false;
    stato.fascicolo = { id: 'kyc-1', stato: 'in_raccolta' }; // anche se esiste, non blocca
    const res = await accetta();
    expect(res.statusCode).toBe(200);
    expect(stato.chiamateIstanziazione).toHaveLength(1);
  });

  it('delega sempre all\'adapter con l\'id della rotta (niente logica duplicata)', async () => {
    stato.kycAttivo = false;
    await accetta('prev-xyz');
    expect(stato.chiamateIstanziazione).toEqual(['prev-xyz']);
  });
});
