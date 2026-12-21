// Rotta di salvataggio della liquidazione IVA periodica (LIPE): POST /liquidazione-iva/salva.
//
// La rotta calcola la LIPE dai documenti del periodo e la salva (upsert). Il calcolo in sé è nel
// motore (`lipeEngine.test.ts`); qui si verifica che la ROTTA lo usi, che non sovrascriva una
// liquidazione già versata, e che l'upsert porti a Prisma gli importi giusti. Senza database.
import { describe, it, expect, beforeEach, vi } from 'vitest';

const stato = vi.hoisted(() => ({
  /** La liquidazione già salvata per il periodo (per la guardia "già versata"). `null` = nessuna. */
  esistente: null as null | { versata: boolean },
  /** Fatture attive del periodo (vendite). */
  fattureAttive: [] as any[],
  /** Fatture passive del periodo (acquisti). */
  fatturePassive: [] as any[],
  upsert: [] as any[],
}));

vi.mock('../util/prismaClient.js', async importOriginal => {
  const reale = await importOriginal<typeof import('../util/prismaClient.js')>();
  const base = reale.prisma as any;
  const client: any = {
    ...base,
    user: { ...(base.user || {}), findFirst: async () => ({ ruolo: 'advisor', stato: 'attivo', sessionVersion: 0 }) },
    liquidazioneIva: {
      ...(base.liquidazioneIva || {}),
      findFirst: async () => stato.esistente,
      upsert: async (args: any) => { stato.upsert.push(args); return { id: 'lipe-1', ...args?.create, ...args?.update }; },
    },
    fattura: { ...(base.fattura || {}), findMany: async () => stato.fattureAttive },
    fatturaRicevuta: { ...(base.fatturaRicevuta || {}), findMany: async () => stato.fatturePassive },
  };
  client.$transaction = async (fn: any) => fn(client);
  client.$executeRaw = async () => 1;
  return { ...reale, prisma: client };
});

import { buildServer } from '../server.js';
import { signJwt } from '../util/jwt.js';

const TENANT = '00000000-0000-0000-0000-000000000001';
const token = signJwt({ userId: 'usr-test', tenantId: TENANT, ruolo: 'advisor', email: 'advisor@test.it', sessionVersion: 0 });

async function salva(body: any) {
  const server = await buildServer({} as any);
  return server.inject({
    method: 'POST',
    url: '/liquidazione-iva/salva',
    headers: { authorization: `Bearer ${token}`, 'x-tenant-id': TENANT, 'content-type': 'application/json' },
    payload: body,
  });
}

beforeEach(() => {
  stato.esistente = null;
  stato.fattureAttive = [];
  stato.fatturePassive = [];
  stato.upsert.length = 0;
});

describe('POST /liquidazione-iva/salva — validazione', () => {
  it('senza periodo → 400, nessun salvataggio', async () => {
    const res = await salva({});
    expect(res.statusCode).toBe(400);
    expect(stato.upsert).toHaveLength(0);
  });

  it('periodo troppo corto → 400', async () => {
    const res = await salva({ periodo: '26' });
    expect(res.statusCode).toBe(400);
    expect(stato.upsert).toHaveLength(0);
  });
});

describe('POST /liquidazione-iva/salva — guardia "già versata"', () => {
  it('liquidazione già versata → 409, e l\'upsert non viene chiamato (non si ricalcola)', async () => {
    stato.esistente = { versata: true };
    const res = await salva({ periodo: '2026-Q4' });
    expect(res.statusCode).toBe(409);
    expect(res.json().errore).toMatch(/già versata/i);
    expect(stato.upsert).toHaveLength(0);
  });

  it('liquidazione non versata → si salva (upsert)', async () => {
    stato.esistente = { versata: false };
    const res = await salva({ periodo: '2026-Q4' });
    expect(res.statusCode).toBe(200);
    expect(stato.upsert).toHaveLength(1);
  });

  it('nessuna liquidazione esistente → si crea (upsert)', async () => {
    stato.esistente = null;
    const res = await salva({ periodo: '2026-Q4' });
    expect(res.statusCode).toBe(200);
    expect(stato.upsert).toHaveLength(1);
  });
});

describe('POST /liquidazione-iva/salva — importi scritti', () => {
  it('vendite con IVA a debito: l\'upsert porta debito e saldo coerenti', async () => {
    // Vendita 1.000€ imponibile, IVA 22% = 220€ → debito 22.000 cent, saldo 22.000 cent.
    stato.fattureAttive = [
      { id: 'f1', numero: 'FT-1', totaleImponibileCentesimi: 100000, totaleIvaCentesimi: 22000, esigibilitaIva: 'immediata', stato: 'emessa', tipoDocumento: 'fattura' },
    ];
    const res = await salva({ periodo: '2026-Q4' });
    expect(res.statusCode).toBe(200);
    const dati = stato.upsert[0];
    expect(dati.create.ivaDebitoCentesimi).toBe(22000);
    expect(dati.create.ivaCreditoCentesimi).toBe(0);
    expect(dati.create.saldoCentesimi).toBe(22000);
    expect(dati.create.versata).toBe(false);
  });

  it('acquisti compensano il debito: il saldo è debito − credito', async () => {
    // Vendite IVA 22.000; acquisti IVA 5.000 → saldo 17.000 (a debito).
    stato.fattureAttive = [
      { id: 'f1', numero: 'FT-1', totaleImponibileCentesimi: 100000, totaleIvaCentesimi: 22000, esigibilitaIva: 'immediata', stato: 'emessa', tipoDocumento: 'fattura' },
    ];
    stato.fatturePassive = [{ imponibileCentesimi: 22727, ivaCentesimi: 5000 }];
    const res = await salva({ periodo: '2026-Q4' });
    expect(res.statusCode).toBe(200);
    const dati = stato.upsert[0];
    expect(dati.create.ivaCreditoCentesimi).toBe(5000);
    expect(dati.create.saldoCentesimi).toBe(17000);
  });

  it('la nota di credito riduce il debito (segno negativo dal motore)', async () => {
    // Fattura 22.000 a debito + NC 11.000 → debito netto 11.000, saldo 11.000.
    stato.fattureAttive = [
      { id: 'f1', numero: 'FT-1', totaleImponibileCentesimi: 100000, totaleIvaCentesimi: 22000, esigibilitaIva: 'immediata', stato: 'emessa', tipoDocumento: 'fattura' },
      { id: 'nc1', numero: 'NC-1', totaleImponibileCentesimi: 50000, totaleIvaCentesimi: 11000, esigibilitaIva: 'immediata', stato: 'emessa', tipoDocumento: 'nota_credito' },
    ];
    const res = await salva({ periodo: '2026-Q4' });
    expect(res.statusCode).toBe(200);
    expect(stato.upsert[0].create.ivaDebitoCentesimi).toBe(11000);
  });

  it('il credito precedente abbatte il saldo da versare', async () => {
    stato.fattureAttive = [
      { id: 'f1', numero: 'FT-1', totaleImponibileCentesimi: 100000, totaleIvaCentesimi: 22000, esigibilitaIva: 'immediata', stato: 'emessa', tipoDocumento: 'fattura' },
    ];
    // Credito precedente 10.000 cent → saldo 22.000 − 10.000 = 12.000.
    const res = await salva({ periodo: '2026-Q4', creditoPrecedenteCent: 10000 });
    expect(res.statusCode).toBe(200);
    expect(stato.upsert[0].create.saldoCentesimi).toBe(12000);
  });
});
