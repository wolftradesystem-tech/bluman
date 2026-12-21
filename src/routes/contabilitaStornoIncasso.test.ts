// Rotte dello storno di un incasso — POST /invoices/scadenze/:id/incassi/:incassoId/storno.
//
// Lo storno non cancella: scrive una riga contraria (importo negativo) che nomina l'incasso
// annullato, riapre la rata, riporta la fattura a «emessa» se non è più saldata, e registra
// l'uscita in Prima Nota muovendo il saldo del conto. Verifica dei cancelli e degli effetti
// contabili senza un database vero: gli argomenti scritti a Prisma sono l'oggetto delle asserzioni.
import { describe, it, expect, beforeEach, vi } from 'vitest';

const stato = vi.hoisted(() => ({
  /** Rata letta dalla transazione (con le sue registrazioni e la fattura). `null` = 404. */
  scadenza: null as any,
  /** Movimenti di Prima Nota trovati per la fattura (per riconoscere il movimento dell'incasso). */
  movimenti: [] as any[],
  /** Riga di rata restituita da findMany (calcolo "fattura saldata" dopo lo storno). */
  tutteLeRate: [] as any[],
  createStorno: [] as any[],
  updateRata: [] as any[],
  updateFattura: [] as any[],
  updateMovimento: [] as any[],
  createMovimento: [] as any[],
  updateSaldo: [] as any[],
}));

vi.mock('../util/prismaClient.js', async importOriginal => {
  const reale = await importOriginal<typeof import('../util/prismaClient.js')>();
  const base = reale.prisma as any;
  const client: any = {
    ...base,
    user: { ...(base.user || {}), findFirst: async () => ({ ruolo: 'advisor', stato: 'attivo', sessionVersion: 0 }) },
    scadenzaIncasso: {
      ...(base.scadenzaIncasso || {}),
      findFirst: async () => stato.scadenza,
      findMany: async () => stato.tutteLeRate,
      update: async (args: any) => { stato.updateRata.push(args); return {}; },
    },
    movimentoPrimaNota: {
      ...(base.movimentoPrimaNota || {}),
      findMany: async () => stato.movimenti,
      create: async (args: any) => { stato.createMovimento.push(args); return { id: 'mov-storno', ...args?.data }; },
      update: async (args: any) => { stato.updateMovimento.push(args); return {}; },
    },
    registrazioneIncasso: {
      ...(base.registrazioneIncasso || {}),
      create: async (args: any) => { stato.createStorno.push(args); return { id: 'storno-1', ...args?.data }; },
    },
    fattura: {
      ...(base.fattura || {}),
      update: async (args: any) => { stato.updateFattura.push(args); return {}; },
    },
    contoBancario: {
      ...(base.contoBancario || {}),
      update: async (args: any) => { stato.updateSaldo.push(args); return {}; },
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

function incasso(over: Record<string, any> = {}) {
  return {
    id: 'inc-1', importoIncassatoCentesimi: 122000, dataIncasso: new Date('2026-12-01'),
    metodoPagamento: 'bonifico', riferimentoTransazione: null, stornoDiId: null,
    ...over,
  };
}

function scadenza(over: Record<string, any> = {}) {
  return {
    id: 'scad-1', tenantId: TENANT, fatturaId: 'fatt-1', numeroRata: 1, importoCentesimi: 122000, stato: 'incassato',
    registrazioniRegistrate: [incasso()],
    fattura: { id: 'fatt-1', stato: 'incassata', numero: 'FT-2026/001', clienteId: 'cli-1' },
    ...over,
  };
}

async function storna(body: any, incassoId = 'inc-1') {
  const server = await buildServer({} as any);
  return server.inject({
    method: 'POST',
    url: `/invoices/scadenze/scad-1/incassi/${incassoId}/storno`,
    headers: { authorization: `Bearer ${token}`, 'x-tenant-id': TENANT, 'content-type': 'application/json' },
    payload: body,
  });
}

beforeEach(() => {
  stato.scadenza = scadenza();
  stato.movimenti = [
    { id: 'mov-orig', registrazioneIncassoId: 'inc-1', contoBancarioId: 'conto-1', importoCentesimi: 122000, data: new Date('2026-12-01') },
  ];
  stato.tutteLeRate = [{ id: 'scad-1', stato: 'in_attesa' }];
  for (const k of ['createStorno', 'updateRata', 'updateFattura', 'updateMovimento', 'createMovimento', 'updateSaldo'] as const) stato[k].length = 0;
});

describe('POST storno incasso — validazione', () => {
  it('senza motivo → 400 (il motivo è ciò che resta nel registro)', async () => {
    const res = await storna({});
    expect(res.statusCode).toBe(400);
    expect(stato.createStorno).toHaveLength(0);
  });

  it('motivo troppo corto → 400', async () => {
    const res = await storna({ motivo: 'x' });
    expect(res.statusCode).toBe(400);
    expect(stato.createStorno).toHaveLength(0);
  });
});

describe('POST storno incasso — incasso non trovato', () => {
  it('rata inesistente → 404', async () => {
    stato.scadenza = null;
    const res = await storna({ motivo: 'Pagato per errore' });
    expect(res.statusCode).toBe(404);
    expect(stato.createStorno).toHaveLength(0);
  });

  it('incassoId che non è tra le registrazioni della rata → 404', async () => {
    const res = await storna({ motivo: 'Pagato per errore' }, 'inc-inesistente');
    expect(res.statusCode).toBe(404);
    expect(stato.createStorno).toHaveLength(0);
  });
});

describe('POST storno incasso — motivi di rifiuto', () => {
  it('lo storno di uno storno è rifiutato (409)', async () => {
    stato.scadenza = scadenza({ registrazioniRegistrate: [incasso({ stornoDiId: 'inc-0' })] });
    const res = await storna({ motivo: 'Tentativo di storno su storno' });
    expect(res.statusCode).toBe(409);
    expect(res.json().errore).toMatch(/storno/i);
    expect(stato.createStorno).toHaveLength(0);
  });

  it('incasso già stornato da un\'altra riga → 409', async () => {
    stato.scadenza = scadenza({
      registrazioniRegistrate: [incasso(), incasso({ id: 'storno-precedente', importoIncassatoCentesimi: -122000, stornoDiId: 'inc-1' })],
    });
    const res = await storna({ motivo: 'Già stornato prima' });
    expect(res.statusCode).toBe(409);
    expect(res.json().errore).toMatch(/già stato stornato/i);
    expect(stato.createStorno).toHaveLength(0);
  });

  it('fattura annullata con Nota di Credito → 409', async () => {
    stato.scadenza = scadenza({ fattura: { ...scadenza().fattura, stato: 'annullata' } });
    const res = await storna({ motivo: 'Fattura annullata da NC' });
    expect(res.statusCode).toBe(409);
    expect(res.json().errore).toMatch(/annullata/i);
    expect(stato.createStorno).toHaveLength(0);
  });

  it('rata chiusa da Nota di Credito → 409', async () => {
    stato.scadenza = scadenza({ stato: 'stornata' });
    const res = await storna({ motivo: 'Rata chiusa da NC' });
    expect(res.statusCode).toBe(409);
    expect(res.json().errore).toMatch(/rata/i);
    expect(stato.createStorno).toHaveLength(0);
  });
});

describe('POST storno incasso — movimento non riconosciuto', () => {
  it('nessun movimento di Prima Nota riconducibile all\'incasso → 409 MOVIMENTO_NON_RICONOSCIUTO, niente scritto', async () => {
    stato.movimenti = []; // nessun movimento entrata della fattura
    const res = await storna({ motivo: 'Pagato per errore' });
    expect(res.statusCode).toBe(409);
    expect(res.json().codice).toBe('MOVIMENTO_NON_RICONOSCIUTO');
    expect(stato.createStorno).toHaveLength(0);
  });
});

describe('POST storno incasso — storno riuscito e effetti contabili', () => {
  it('scrive la riga contraria, riapre la rata, riporta la fattura a "emessa", uscita in Prima Nota e saldo ridotto', async () => {
    stato.scadenza = scadenza();
    stato.tutteLeRate = [{ id: 'scad-1', stato: 'in_attesa' }];
    const res = await storna({ motivo: 'Cliente ha pagato due volte' });
    expect(res.statusCode).toBe(201);

    // 1. Riga contraria: importo negativo, nomina l'incasso annullato, nota col motivo.
    expect(stato.createStorno).toHaveLength(1);
    const storno = stato.createStorno[0].data;
    expect(storno.importoIncassatoCentesimi).toBe(-122000);
    expect(storno.stornoDiId).toBe('inc-1');
    expect(storno.noteOperatore).toMatch(/Storno: Cliente ha pagato due volte/);

    // 2. Rata riaperta: non più "incassato" ma "in_attesa" (nulla resta incassato).
    expect(stato.updateRata[0].data.stato).toBe('in_attesa');

    // 3. Fattura non più saldata → "emessa".
    expect(stato.updateFattura[0].data.stato).toBe('emessa');

    // 4. Uscita contraria in Prima Nota, sullo stesso conto, per lo stesso importo.
    expect(stato.createMovimento).toHaveLength(1);
    const mov = stato.createMovimento[0].data;
    expect(mov.tipo).toBe('uscita');
    expect(mov.importoCentesimi).toBe(122000);
    expect(mov.contoBancarioId).toBe('conto-1');
    expect(mov.registrazioneIncassoId).toBe('storno-1');

    // 5. Saldo del conto ridotto (incremento negativo) dello stesso importo.
    expect(stato.updateSaldo).toHaveLength(1);
    expect(stato.updateSaldo[0].data.saldoAttuale.increment).toBe(-122000);
  });

  it('storno parziale di una rata con due incassi: la rata torna "parziale", non "in_attesa"', async () => {
    // Rata 1.220€ con due incassi da 610€: stornandone uno resta 610€ → "parziale".
    stato.scadenza = scadenza({
      importoCentesimi: 122000,
      registrazioniRegistrate: [
        incasso({ id: 'inc-1', importoIncassatoCentesimi: 61000 }),
        incasso({ id: 'inc-2', importoIncassatoCentesimi: 61000 }),
      ],
    });
    stato.movimenti = [
      { id: 'mov-1', registrazioneIncassoId: 'inc-1', contoBancarioId: 'conto-1', importoCentesimi: 61000, data: new Date('2026-12-01') },
      { id: 'mov-2', registrazioneIncassoId: 'inc-2', contoBancarioId: 'conto-1', importoCentesimi: 61000, data: new Date('2026-12-02') },
    ];
    stato.tutteLeRate = [{ id: 'scad-1', stato: 'incassato' }];
    const res = await storna({ motivo: 'Uno dei due bonifici era doppio' });
    expect(res.statusCode).toBe(201);
    expect(stato.updateRata[0].data.stato).toBe('parziale');
  });

  it('movimento d\'incasso di prima del 28/11 (senza registrazioneIncassoId) viene legato allo storno', async () => {
    stato.movimenti = [
      { id: 'mov-legacy', registrazioneIncassoId: null, contoBancarioId: 'conto-1', importoCentesimi: 122000, data: new Date('2026-12-01') },
    ];
    const res = await storna({ motivo: 'Incasso registrato per errore' });
    expect(res.statusCode).toBe(201);
    expect(stato.updateMovimento).toHaveLength(1);
    expect(stato.updateMovimento[0].data.registrazioneIncassoId).toBe('inc-1');
  });
});
