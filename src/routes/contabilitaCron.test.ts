// Rotte del cron e della preparazione SDI manuale:
//   POST /cron/esegui-notifiche-scadenze
//   POST /invoices/:id/prepara-invio-manuale
//
// Il servizio delle notifiche è simulato (il suo comportamento ha i propri test); la preparazione
// SDI manuale è una funzione pura che non tocca il database. Si verificano i cancelli della rotta.
import { describe, it, expect, beforeEach, vi } from 'vitest';

const stato = vi.hoisted(() => ({
  /** Fattura letta da `findUnique` per la preparazione. `null` = 404. */
  fattura: null as null | { id: string; numero: string | null },
  /** Report finto del cron ragionevole. */
  report: { notificheInviate: 3, elaborati: 5 } as any,
}));

vi.mock('../util/prismaClient.js', async importOriginal => {
  const reale = await importOriginal<typeof import('../util/prismaClient.js')>();
  const base = reale.prisma as any;
  const client: any = {
    ...base,
    user: { ...(base.user || {}), findFirst: async () => ({ ruolo: 'advisor', stato: 'attivo', sessionVersion: 0 }) },
    fattura: { ...(base.fattura || {}), findUnique: async () => stato.fattura },
  };
  client.$transaction = async (fn: any) => fn(client);
  client.$executeRaw = async () => 1;
  return { ...reale, prisma: client };
});

vi.mock('../services/cronService.js', async importOriginal => {
  const reale = await importOriginal<typeof import('../services/cronService.js')>();
  return { ...reale, runDailyNotificationCron: async () => stato.report };
});

import { buildServer } from '../server.js';
import { signJwt } from '../util/jwt.js';

const TENANT = '00000000-0000-0000-0000-000000000001';
const token = signJwt({ userId: 'usr-test', tenantId: TENANT, ruolo: 'advisor', email: 'advisor@test.it', sessionVersion: 0 });

async function post(url: string) {
  const server = await buildServer({} as any);
  return server.inject({
    method: 'POST', url,
    headers: { authorization: `Bearer ${token}`, 'x-tenant-id': TENANT, 'content-type': 'application/json' },
    payload: {},
  });
}

beforeEach(() => {
  stato.fattura = null;
  stato.report = { notificheInviate: 3, elaborati: 5 };
});

describe('POST /cron/esegui-notifiche-scadenze', () => {
  it('esegue la scansione e riporta il numero di notifiche inviate', async () => {
    const res = await post('/cron/esegui-notifiche-scadenze');
    expect(res.statusCode).toBe(200);
    expect(res.json().report).toEqual({ notificheInviate: 3, elaborati: 5 });
    expect(res.json().message).toMatch(/Elaborate 3 notifiche/);
  });
});

describe('POST /invoices/:id/prepara-invio-manuale', () => {
  it('fattura inesistente → 404, nessuna preparazione', async () => {
    stato.fattura = null;
    const res = await post('/invoices/fatt-1/prepara-invio-manuale');
    expect(res.statusCode).toBe(404);
  });

  it('fattura senza numero di emissione → 400 (solo il numero vero, mai uno inventato)', async () => {
    stato.fattura = { id: 'fatt-1', numero: null };
    const res = await post('/invoices/fatt-1/prepara-invio-manuale');
    expect(res.statusCode).toBe(400);
    expect(res.json().errore).toMatch(/numero/i);
  });

  it('fattura emessa → 200 con un riferimento di preparazione LOCALE (non un id SdI)', async () => {
    stato.fattura = { id: 'fatt-1', numero: 'FT-2026/001' };
    const res = await post('/invoices/fatt-1/prepara-invio-manuale');
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.ok).toBe(true);
    expect(body.riferimentoPreparazione).toMatch(/^PREP-\d{4}-[0-9A-F]+$/);
    expect(body.dataPreparazione).toBeTruthy();
    // Il messaggio deve dire che NON è stato inviato nulla a SdI.
    expect(body.message).toMatch(/NON ha inviato/i);
  });
});
