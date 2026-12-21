// Rotte dei report: GET /reports/:tipo e GET /reports/:tipo/export.
//
// Si verifica la validazione al bordo (tipo sconosciuto 404, formato/anno non validi 400) e che
// un tipo valido produca il report. `costruisciReport` e i generatori di export sono sostituiti:
// il calcolo dei report ha i suoi test; qui si verifica che la ROTTA li usi e rifiuti il resto.
import { describe, it, expect, beforeEach, vi } from 'vitest';

const stato = vi.hoisted(() => ({
  report: { chiave: 'ore-operatori', titolo: 'Ore per Operatore', intestazioni: [], righe: [] } as any,
  chiamate: [] as string[],
  generaPdf: 0,
  generaExcel: 0,
}));

vi.mock('../util/prismaClient.js', async importOriginal => {
  const reale = await importOriginal<typeof import('../util/prismaClient.js')>();
  const base = reale.prisma as any;
  const client: any = {
    ...base,
    user: { ...(base.user || {}), findFirst: async () => ({ ruolo: 'advisor', stato: 'attivo', sessionVersion: 0 }) },
  };
  client.$transaction = async (fn: any) => fn(client);
  client.$executeRaw = async () => 1;
  return { ...reale, prisma: client };
});

vi.mock('../services/reportsService.js', async importOriginal => {
  const reale = await importOriginal<typeof import('../services/reportsService.js')>();
  return { ...reale, costruisciReport: async (_t: string, chiave: string) => { stato.chiamate.push(chiave); return stato.report; } };
});

vi.mock('../services/reportExport.js', async importOriginal => {
  const reale = await importOriginal<typeof import('../services/reportExport.js')>();
  return {
    ...reale,
    generaPdfReport: async () => { stato.generaPdf++; return Buffer.from('PDF'); },
    generaExcelReport: async () => { stato.generaExcel++; return Buffer.from('XLSX'); },
  };
});

import { buildServer } from '../server.js';
import { signJwt } from '../util/jwt.js';

const TENANT = '00000000-0000-0000-0000-000000000001';
const token = signJwt({ userId: 'usr-test', tenantId: TENANT, ruolo: 'advisor', email: 'advisor@test.it', sessionVersion: 0 });

async function get(url: string) {
  const server = await buildServer({} as any);
  return server.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}`, 'x-tenant-id': TENANT } });
}

beforeEach(() => {
  stato.chiamate.length = 0;
  stato.generaPdf = 0;
  stato.generaExcel = 0;
});

describe('GET /reports/:tipo', () => {
  it('tipo sconosciuto → 404 e nomina i report disponibili', async () => {
    const res = await get('/reports/non-esiste');
    expect(res.statusCode).toBe(404);
    expect(res.json().errore).toMatch(/non disponibile/i);
    expect(stato.chiamate).toHaveLength(0); // non costruisce niente
  });

  it('tipo valido → 200 con il report', async () => {
    const res = await get('/reports/ore-operatori');
    expect(res.statusCode).toBe(200);
    expect(res.json().chiave).toBe('ore-operatori');
    expect(stato.chiamate).toEqual(['ore-operatori']);
  });

  it('anno fuori intervallo (1999) → 400', async () => {
    const res = await get('/reports/ore-operatori?anno=1999');
    expect(res.statusCode).toBe(400);
    expect(res.json().errore).toMatch(/anno/i);
  });

  it('anno non numerico → 400', async () => {
    const res = await get('/reports/ore-operatori?anno=abc');
    expect(res.statusCode).toBe(400);
  });
});

describe('GET /reports/:tipo/export', () => {
  it('tipo sconosciuto → 404', async () => {
    const res = await get('/reports/non-esiste/export?formato=pdf');
    expect(res.statusCode).toBe(404);
  });

  it('formato non valido → 400 (solo pdf o xlsx)', async () => {
    const res = await get('/reports/ore-operatori/export?formato=csv');
    expect(res.statusCode).toBe(400);
    expect(res.json().errore).toMatch(/pdf|xlsx/i);
  });

  it('export PDF valido → 200 con content-type application/pdf e allegato', async () => {
    const res = await get('/reports/ore-operatori/export?formato=pdf');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch(/application\/pdf/);
    expect(res.headers['content-disposition']).toMatch(/attachment; filename=".*\.pdf"/);
    expect(stato.generaPdf).toBe(1);
  });

  it('export Excel valido → 200 con il content-type dello spreadsheet', async () => {
    const res = await get('/reports/ore-operatori/export?formato=xlsx');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch(/spreadsheetml/);
    expect(stato.generaExcel).toBe(1);
  });

  it('formato omesso → default PDF', async () => {
    const res = await get('/reports/ore-operatori/export');
    expect(res.statusCode).toBe(200);
    expect(stato.generaPdf).toBe(1);
  });

  it('anno non valido nell\'export → 400', async () => {
    const res = await get('/reports/ore-operatori/export?formato=pdf&anno=3000');
    expect(res.statusCode).toBe(400);
  });
});
