// Rotte dello scadenzario — POST /invoices/scadenze/:id/incassi.
//
// Verifica i cancelli e il calcolo senza un database vero: gli argomenti scritti a Prisma (la
// registrazione, lo stato della rata, il movimento di Prima Nota) sono l'oggetto delle asserzioni.
// Il motore del saldo (`primaNotaMovimento`) e le transizioni di stato (`stornoIncasso`) hanno i
// loro test; qui si verifica che la ROTTA li usi bene e che rifiuti i casi sbagliati.
import { describe, it, expect, beforeEach, vi } from 'vitest';

const stato = vi.hoisted(() => ({
  /** La rata letta dalla transazione. `null` = non trovata (404). */
  scadenza: null as any,
  /** Risultato di `contoBancario.findFirst` fuori e dentro la transazione (il conto dello studio). */
  contoEsistente: true,
  /** Il conto "haConti" per la guardia quando `contoBancarioId` manca. */
  studioHaConti: true,
  /** Argomenti scritti, per le asserzioni. */
  createIncasso: [] as any[],
  updateRata: [] as any[],
  updateFattura: [] as any[],
  createMovimento: [] as any[],
  updateSaldo: [] as any[],
  /** Riga di rata restituita da findMany (per il calcolo "tutte saldate"). */
  tutteLeRate: [] as any[],
}));

vi.mock('../util/prismaClient.js', async importOriginal => {
  const reale = await importOriginal<typeof import('../util/prismaClient.js')>();
  const base = reale.prisma as any;
  const client: any = {
    ...base,
    user: { ...(base.user || {}), findFirst: async () => ({ ruolo: 'advisor', stato: 'attivo', sessionVersion: 0 }) },
    scadenzaIncasso: {
      ...(base.scadenzaIncasso || {}),
      findUnique: async () => stato.scadenza,
      findMany: async () => stato.tutteLeRate,
      update: async (args: any) => { stato.updateRata.push(args); return {}; },
    },
    contoBancario: {
      ...(base.contoBancario || {}),
      // Due chiamate diverse: la guardia "lo studio ha almeno un conto" interroga `{ tenantId }`
      // (risponde a studioHaConti); la verifica "questo conto è dello studio" interroga `{ id }`
      // (risponde a contoEsistente).
      findFirst: async (args: any) => {
        if (args?.where?.id) return stato.contoEsistente ? { id: 'conto-1' } : null;
        return stato.studioHaConti ? { id: 'conto-1' } : null;
      },
      update: async (args: any) => { stato.updateSaldo.push(args); return {}; },
    },
    registrazioneIncasso: {
      ...(base.registrazioneIncasso || {}),
      create: async (args: any) => { stato.createIncasso.push(args); return { id: 'inc-1', ...args?.data }; },
    },
    fattura: {
      ...(base.fattura || {}),
      update: async (args: any) => { stato.updateFattura.push(args); return {}; },
    },
    movimentoPrimaNota: {
      ...(base.movimentoPrimaNota || {}),
      create: async (args: any) => { stato.createMovimento.push(args); return { id: 'mov-1', ...args?.data }; },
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

function rata(over: Record<string, any> = {}) {
  return {
    id: 'scad-1',
    tenantId: TENANT,
    fatturaId: 'fatt-1',
    numeroRata: 1,
    importoCentesimi: 122000,
    stato: 'in_attesa',
    registrazioniRegistrate: [] as any[],
    fattura: {
      id: 'fatt-1', stato: 'emessa', numero: 'FT-2026/001', clienteId: 'cli-1',
      cliente: { id: 'cli-1', nome: 'Holding Test' }, progetto: null,
    },
    ...over,
  };
}

async function incassa(body: any) {
  const server = await buildServer({} as any);
  return server.inject({
    method: 'POST',
    url: '/invoices/scadenze/scad-1/incassi',
    headers: { authorization: `Bearer ${token}`, 'x-tenant-id': TENANT, 'content-type': 'application/json' },
    payload: body,
  });
}

beforeEach(() => {
  stato.scadenza = rata();
  stato.contoEsistente = true;
  stato.studioHaConti = true;
  stato.tutteLeRate = [];
  for (const k of ['createIncasso', 'updateRata', 'updateFattura', 'createMovimento', 'updateSaldo'] as const) stato[k].length = 0;
});

describe('POST /invoices/scadenze/:id/incassi — validazione e cancelli', () => {
  it('importo mancante o non positivo → 400, nessuna scrittura', async () => {
    const res = await incassa({ contoBancarioId: 'conto-1' });
    expect(res.statusCode).toBe(400);
    expect(stato.createIncasso).toHaveLength(0);
  });

  it('importo negativo → 400', async () => {
    const res = await incassa({ importoIncassatoCentesimi: -100, contoBancarioId: 'conto-1' });
    expect(res.statusCode).toBe(400);
    expect(stato.createIncasso).toHaveLength(0);
  });

  it('data futura → 400 (un incasso non si registra nel futuro)', async () => {
    const domani = new Date(Date.now() + 2 * 86_400_000).toISOString();
    const res = await incassa({ importoIncassatoCentesimi: 1000, contoBancarioId: 'conto-1', dataIncasso: domani });
    expect(res.statusCode).toBe(400);
    expect(res.json().errore).toMatch(/futura/i);
    expect(stato.createIncasso).toHaveLength(0);
  });

  it('senza conto ma lo studio ne ha uno → 400 CONTO_OBBLIGATORIO, nessuna scrittura', async () => {
    const res = await incassa({ importoIncassatoCentesimi: 1000 });
    expect(res.statusCode).toBe(400);
    expect(res.json().codice).toBe('CONTO_OBBLIGATORIO');
    expect(stato.createIncasso).toHaveLength(0);
  });

  it('senza conto e lo studio non ne ha → 409 NESSUN_CONTO', async () => {
    stato.studioHaConti = false;
    const res = await incassa({ importoIncassatoCentesimi: 1000 });
    expect(res.statusCode).toBe(409);
    expect(res.json().codice).toBe('NESSUN_CONTO');
  });

  it('rata inesistente → 404', async () => {
    stato.scadenza = null;
    const res = await incassa({ importoIncassatoCentesimi: 1000, contoBancarioId: 'conto-1' });
    expect(res.statusCode).toBe(404);
    expect(stato.createIncasso).toHaveLength(0);
  });

  it('fattura in bozza → 409, nessuna scrittura', async () => {
    stato.scadenza = rata({ fattura: { ...rata().fattura, stato: 'bozza' } });
    const res = await incassa({ importoIncassatoCentesimi: 1000, contoBancarioId: 'conto-1' });
    expect(res.statusCode).toBe(409);
    expect(res.json().errore).toMatch(/bozza/i);
    expect(stato.createIncasso).toHaveLength(0);
  });

  it('fattura annullata (da Nota di Credito) → 409: non si resuscita', async () => {
    stato.scadenza = rata({ fattura: { ...rata().fattura, stato: 'annullata' } });
    const res = await incassa({ importoIncassatoCentesimi: 1000, contoBancarioId: 'conto-1' });
    expect(res.statusCode).toBe(409);
    expect(res.json().errore).toMatch(/annullata/i);
    expect(stato.createIncasso).toHaveLength(0);
  });

  it('rata già stornata da Nota di Credito → 409', async () => {
    stato.scadenza = rata({ stato: 'stornata' });
    const res = await incassa({ importoIncassatoCentesimi: 1000, contoBancarioId: 'conto-1' });
    expect(res.statusCode).toBe(409);
    expect(res.json().errore).toMatch(/stornata/i);
    expect(stato.createIncasso).toHaveLength(0);
  });

  it('conto indicato ma non dello studio → 400, nessuna scrittura', async () => {
    stato.contoEsistente = false;
    const res = await incassa({ importoIncassatoCentesimi: 1000, contoBancarioId: 'conto-altrui' });
    expect(res.statusCode).toBe(400);
    expect(res.json().errore).toMatch(/conto/i);
    expect(stato.createIncasso).toHaveLength(0);
  });
});

describe('POST /invoices/scadenze/:id/incassi — over-incasso', () => {
  it('importo oltre il residuo → 400, e il messaggio nomina il residuo esatto', async () => {
    // Rata 1.220€, già 220€ incassati → residuo 1.000€; si prova a versare 1.500€.
    stato.scadenza = rata({
      importoCentesimi: 122000,
      registrazioniRegistrate: [{ importoIncassatoCentesimi: 22000 }],
    });
    const res = await incassa({ importoIncassatoCentesimi: 150000, contoBancarioId: 'conto-1' });
    expect(res.statusCode).toBe(400);
    expect(res.json().errore).toMatch(/1000\.00/); // residuo formattato
    expect(stato.createIncasso).toHaveLength(0);
  });

  it('un incasso parziale entro il residuo passa (201) e la rata diventa "parziale"', async () => {
    stato.scadenza = rata({ importoCentesimi: 122000, registrazioniRegistrate: [] });
    stato.tutteLeRate = [{ id: 'scad-1', stato: 'in_attesa' }];
    const res = await incassa({ importoIncassatoCentesimi: 50000, contoBancarioId: 'conto-1' });
    expect(res.statusCode).toBe(201);
    expect(stato.updateRata[0]?.data?.stato).toBe('parziale');
    // Non essendo l'unica rata saldata, la fattura resta 'emessa'.
    expect(stato.updateFattura[0]?.data?.stato).toBe('emessa');
  });
});

describe('POST /invoices/scadenze/:id/incassi — effetto contabile', () => {
  it('incasso che salda la rata: registrazione, rata "incassato", fattura "incassata", Prima Nota e saldo', async () => {
    stato.scadenza = rata({ importoCentesimi: 122000, registrazioniRegistrate: [] });
    stato.tutteLeRate = [{ id: 'scad-1', stato: 'in_attesa' }];
    const res = await incassa({ importoIncassatoCentesimi: 122000, contoBancarioId: 'conto-1', metodoPagamento: 'bonifico' });
    expect(res.statusCode).toBe(201);

    // 1. Registrazione scritta con l'importo e il conto giusti.
    expect(stato.createIncasso).toHaveLength(1);
    expect(stato.createIncasso[0].data.importoIncassatoCentesimi).toBe(122000);
    expect(stato.createIncasso[0].data.fatturaId).toBe('fatt-1');

    // 2. Rata portata a "incassato".
    expect(stato.updateRata[0].data.stato).toBe('incassato');

    // 3. Fattura portata a "incassata" (tutte le rate saldate).
    expect(stato.updateFattura[0].data.stato).toBe('incassata');

    // 4. Movimento di Prima Nota in entrata, legato all'incasso.
    expect(stato.createMovimento).toHaveLength(1);
    expect(stato.createMovimento[0].data.tipo).toBe('entrata');
    expect(stato.createMovimento[0].data.importoCentesimi).toBe(122000);
    expect(stato.createMovimento[0].data.registrazioneIncassoId).toBe('inc-1');

    // 5. Saldo del conto incrementato dello stesso importo.
    expect(stato.updateSaldo).toHaveLength(1);
    expect(stato.updateSaldo[0].data.saldoAttuale.increment).toBe(122000);
  });

  it('saldo del conto: l\'incremento equivale all\'importo incassato', async () => {
    stato.scadenza = rata({ importoCentesimi: 50000 });
    stato.tutteLeRate = [{ id: 'scad-1', stato: 'in_attesa' }];
    await incassa({ importoIncassatoCentesimi: 30000, contoBancarioId: 'conto-1' });
    expect(stato.updateSaldo[0].data.saldoAttuale.increment).toBe(30000);
  });
});
