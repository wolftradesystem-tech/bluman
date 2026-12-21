// Rotte di creazione fattura (POST /invoices) — i casi che si possono verificare senza un database
// vero: validazione dell'input, cliente inesistente, gate KYC che blocca, e il calcolo fiscale
// (quello che arriva a Prisma nella creazione della bozza).
//
// L'asserzione è sugli ARGOMENTI passati a Prisma, non sul corpo della risposta costruita dal mock:
// guardando cosa la rotta chiede di scrivere si verifica il comportamento vero — gli importi
// calcolati al centesimo — senza un database. Il motore fiscale in sé ha già i suoi test
// (`fatturaEngine.test.ts`); qui si verifica che la ROTTA lo usi bene e che i cancelli chiudano.
import { describe, it, expect, beforeEach, vi } from 'vitest';

const stato = vi.hoisted(() => ({
  /** `null` = nessun cliente trovato (404); altrimenti il cliente che la rotta deve vedere. */
  cliente: null as null | Record<string, unknown>,
  /** Quadro del gate KYC: modulo attivo, profilo studio, fascicolo del cliente, override. */
  moduliConcessi: ['kyc'] as string[],
  moduliDisattivati: [] as string[],
  profilo: null as string | null, // profilo regolatorio: null in avviso, ma non blocca
  fascicolo: null as null | { id: string; stato: string },
  /** Argomenti delle chiamate a Prisma su `fattura.create`, per verificare cosa la rotta scrive. */
  createFattura: [] as any[],
  /** Argomenti di `$transaction` quando la transazione non è disponibile: la rotta usa il client. */
}));

vi.mock('../util/prismaClient.js', async importOriginal => {
  const reale = await importOriginal<typeof import('../util/prismaClient.js')>();
  const base = reale.prisma as any;
  const client: any = {
    ...base,
    // Il guard di autenticazione (§23) rilegge l'utente e verifica ruolo/stato/sessionVersion:
    // con questo trova la sessione del token di test come valida.
    user: {
      ...(base.user || {}),
      findFirst: async () => ({ ruolo: 'advisor', stato: 'attivo', sessionVersion: 0 }),
    },
    tenant: {
      ...base.tenant,
      findUnique: async () => ({
        moduliConcessi: stato.moduliConcessi,
        moduliDisattivati: stato.moduliDisattivati,
      }),
    },
    tenantComplianceSettings: {
      ...(base.tenantComplianceSettings || {}),
      findUnique: async () => ({ regulatoryProfile: stato.profilo }),
    },
    fascicoloKyc: {
      ...(base.fascicoloKyc || {}),
      findFirst: async () => stato.fascicolo,
    },
    overrideKyc: {
      ...(base.overrideKyc || {}),
      findFirst: async () => null,
    },
    cliente: {
      ...base.cliente,
      findFirst: async () => stato.cliente,
    },
    fattura: {
      ...(base.fattura || {}),
      findFirst: async () => null, // nessuna fattura precedente: progressivo parte da 1
      create: async (args: any) => {
        stato.createFattura.push(args);
        return {
          id: 'fattura-test',
          numero: args?.data?.numero,
          stato: args?.data?.stato,
          ...args?.data,
          righe: args?.data?.righe?.create ?? [],
        };
      },
    },
  };
  // La creazione bozza gira in `$transaction(async tx => ...)`: si passa lo stesso client finto
  // come `tx`, così le query dentro la transazione colpiscono i mock definiti qui sopra.
  client.$transaction = async (fn: any) => fn(client);
  // `conContestoInTransazione` imposta il tenant RLS con `$executeRaw`: senza mock tenterebbe
  // una vera connessione al database. Non serve un risultato, che non lanci.
  client.$executeRaw = async () => 1;
  return { ...reale, prisma: client };
});

import { buildServer } from '../server.js';
import { signJwt } from '../util/jwt.js';

const TENANT = '00000000-0000-0000-0000-000000000001';
const token = signJwt({
  userId: 'usr-test',
  tenantId: TENANT,
  ruolo: 'advisor',
  email: 'advisor@test.it',
  sessionVersion: 0,
});

async function post(payload: any) {
  const server = await buildServer({} as any);
  return server.inject({
    method: 'POST',
    url: '/invoices',
    headers: { authorization: `Bearer ${token}`, 'x-tenant-id': TENANT, 'content-type': 'application/json' },
    payload,
  });
}

const CLIENTE_OK = {
  id: 'cli-1',
  nome: 'Holding Test S.r.l.',
  tipo: 'company',
  piva: 'IT12345678901',
  codiceFiscale: '12345678901',
  sdiCode: 'SUBM70N',
};

beforeEach(() => {
  stato.cliente = { ...CLIENTE_OK };
  stato.moduliConcessi = [];        // KYC spento di default: i casi base non passano dal gate
  stato.moduliDisattivati = [];
  stato.profilo = null;
  stato.fascicolo = null;
  stato.createFattura.length = 0;
});

describe('POST /invoices — validazione input', () => {
  it('senza clienteId risponde 400 e non tocca il database', async () => {
    const res = await post({ righe: [{ descrizione: 'x', prezzoUnitarioCent: 1000 }] });
    expect(res.statusCode).toBe(400);
    expect(stato.createFattura).toHaveLength(0);
  });

  it('senza righe risponde 400 (almeno una riga è obbligatoria)', async () => {
    const res = await post({ clienteId: 'cli-1', righe: [] });
    expect(res.statusCode).toBe(400);
    expect(stato.createFattura).toHaveLength(0);
  });

  it('una riga con descrizione vuota è rifiutata (400) prima di arrivare a Prisma', async () => {
    const res = await post({
      clienteId: 'cli-1',
      righe: [{ descrizione: '', prezzoUnitarioCent: 1000 }],
    });
    expect(res.statusCode).toBe(400);
    expect(stato.createFattura).toHaveLength(0);
  });

  it('creare una nota di credito da questa rotta è rifiutato (400): nasce dalla fattura di origine', async () => {
    const res = await post({
      clienteId: 'cli-1',
      tipoDocumento: 'nota_credito',
      righe: [{ descrizione: 'x', prezzoUnitarioCent: 1000 }],
    });
    expect(res.statusCode).toBe(400);
    expect(stato.createFattura).toHaveLength(0);
    expect(res.json().errore).toMatch(/nota di credito/i);
  });

  it('una riga con prezzo negativo è rifiutata (400)', async () => {
    const res = await post({
      clienteId: 'cli-1',
      righe: [{ descrizione: 'x', prezzoUnitarioCent: -100 }],
    });
    expect(res.statusCode).toBe(400);
  });
});

describe('POST /invoices — cliente inesistente', () => {
  it('clienteId di un cliente che non esiste → 404, e nessuna fattura scritta', async () => {
    stato.cliente = null;
    const res = await post({
      clienteId: 'cli-fantasma',
      righe: [{ descrizione: 'x', prezzoUnitarioCent: 1000 }],
    });
    expect(res.statusCode).toBe(404);
    expect(res.json().errore).toMatch(/cliente non trovato/i);
    expect(stato.createFattura).toHaveLength(0);
  });
});

describe('POST /invoices — gate KYC (§8.1)', () => {
  it('KYC attivo + fascicolo in raccolta → 409, e nessuna fattura scritta', async () => {
    stato.moduliConcessi = ['kyc'];
    stato.fascicolo = { id: 'kyc-1', stato: 'in_raccolta' };
    const res = await post({
      clienteId: 'cli-1',
      righe: [{ descrizione: 'x', prezzoUnitarioCent: 1000 }],
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().errore).toMatch(/KYC/i);
    expect(stato.createFattura).toHaveLength(0);
  });

  it('KYC attivo + fascicolo approvato → la fattura si crea (201)', async () => {
    stato.moduliConcessi = ['kyc'];
    stato.fascicolo = { id: 'kyc-1', stato: 'approvato' };
    const res = await post({
      clienteId: 'cli-1',
      righe: [{ descrizione: 'x', prezzoUnitarioCent: 1000 }],
    });
    expect(res.statusCode).toBe(201);
    expect(stato.createFattura).toHaveLength(1);
  });

  it('KYC spento + nessun fascicolo → la fattura si crea (201): nessuna dipendenza KYC', async () => {
    stato.moduliConcessi = [];
    const res = await post({
      clienteId: 'cli-1',
      righe: [{ descrizione: 'x', prezzoUnitarioCent: 1000 }],
    });
    expect(res.statusCode).toBe(201);
    expect(stato.createFattura).toHaveLength(1);
  });
});

describe('POST /invoices — calcolo fiscale scritto a database', () => {
  it('IVA 22% su 1.000€: imponibile 100000, IVA 22000, totale 122000 (tutto al centesimo)', async () => {
    const res = await post({
      clienteId: 'cli-1',
      condizionePagamento: 'bonifico_30gg',
      righe: [{ descrizione: 'Consulenza', quantita: 1, prezzoUnitarioCent: 100000, aliquotaIva: 22 }],
    });
    expect(res.statusCode).toBe(201);
    const data = stato.createFattura[0]?.data;
    expect(data.totaleImponibileCentesimi).toBe(100000);
    expect(data.totaleIvaCentesimi).toBe(22000);
    expect(data.totaleDocumentoCentesimi).toBe(122000);
    expect(data.nettoAPagareCentesimi).toBe(122000);
    expect(data.stato).toBe('bozza');
    expect(data.numero).toBe('BOZZA-FT-1');
  });

  it('cassa 4% + ritenuta 20%: la rotta scrive cassa/ritenuta e il netto corretto', async () => {
    const res = await post({
      clienteId: 'cli-1',
      tipoCassa: 'cassa_commercialisti',
      aliquotaCassa: 4,
      aliquotaRitenuta: 20,
      righe: [{ descrizione: 'Parcella', quantita: 1, prezzoUnitarioCent: 100000, aliquotaIva: 22, applicaCassa: true, applicaRitenuta: true }],
    });
    expect(res.statusCode).toBe(201);
    const data = stato.createFattura[0]?.data;
    // cassa 4000, IVA su 104000 = 22880, doc 126880, ritenuta 20000 (su imponibile), netto 106880.
    expect(data.totaleCassaCentesimi).toBe(4000);
    expect(data.totaleIvaCentesimi).toBe(22880);
    expect(data.totaleRitenutaCentesimi).toBe(20000);
    expect(data.nettoAPagareCentesimi).toBe(106880);
  });

  it('split payment: netto a pagare esclude l\'IVA', async () => {
    const res = await post({
      clienteId: 'cli-1',
      esigibilitaIva: 'split',
      righe: [{ descrizione: 'Fornitura PA', quantita: 1, prezzoUnitarioCent: 100000, aliquotaIva: 22 }],
    });
    expect(res.statusCode).toBe(201);
    const data = stato.createFattura[0]?.data;
    expect(data.totaleDocumentoCentesimi).toBe(122000);
    expect(data.nettoAPagareCentesimi).toBe(100000); // 122000 − 22000 IVA
  });

  it('esente con natura + IVA 0 oltre soglia: aggiunge il bollo virtuale di 2€', async () => {
    const res = await post({
      clienteId: 'cli-1',
      righe: [{ descrizione: 'Esente', quantita: 1, prezzoUnitarioCent: 100000, aliquotaIva: 0, naturaEsenzione: 'N4' }],
    });
    expect(res.statusCode).toBe(201);
    const data = stato.createFattura[0]?.data;
    expect(data.totaleBolloCentesimi).toBe(200);
    expect(data.totaleDocumentoCentesimi).toBe(100200);
  });

  it('la riga scritta porta gli importi calcolati, non quelli grezzi in ingresso', async () => {
    await post({
      clienteId: 'cli-1',
      righe: [{ descrizione: 'Scontata', quantita: 1, prezzoUnitarioCent: 100000, aliquotaIva: 22, scontoPercentuale: 10 }],
    });
    const riga = stato.createFattura[0]?.data?.righe?.create?.[0];
    expect(riga.imponibileCentesimi).toBe(90000); // 1000€ − 10%
    expect(riga.ivaCentesimi).toBe(19800);
    expect(riga.ordine).toBe(1);
  });
});
