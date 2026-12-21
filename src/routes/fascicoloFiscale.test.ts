// Rotte del fascicolo fiscale per il commercialista:
//   GET /contabilita/export-fascicolo-commercialista  (ZIP)
//   GET /contabilita/anteprima-fascicolo-commercialista (conteggi)
//
// Regola centrale: il fascicolo è la contabilità di TUTTO lo studio, quindi un token cliente non
// deve poterlo scaricare (vedrebbe i dati di tutti gli altri clienti). Poi la validazione dei
// parametri di periodo (un valore inventato è un 400, non un export silenzioso dell'anno intero).
// Senza database: il motore ZIP è sostituito.
import { describe, it, expect, beforeEach, vi } from 'vitest';

const stato = vi.hoisted(() => ({
  ruoloSessione: 'advisor' as string,
  zipChiamate: [] as any[],
  anteprimaChiamate: [] as any[],
}));

vi.mock('../util/prismaClient.js', async importOriginal => {
  const reale = await importOriginal<typeof import('../util/prismaClient.js')>();
  const base = reale.prisma as any;
  const client: any = {
    ...base,
    user: { ...(base.user ?? {}), findFirst: async () => ({ ruolo: stato.ruoloSessione, stato: 'attivo', sessionVersion: 0 }) },
    cliente: { ...(base.cliente ?? {}), findFirst: async (a: any) => (a?.select?.sessionVersion !== undefined && !a?.select?.nome ? { sessionVersion: 0 } : null) },
  };
  client.$transaction = async (fn: any) => fn(client);
  client.$executeRaw = async () => 1;
  return { ...reale, prisma: client };
});

vi.mock('../services/fascicoloFiscaleZipEngine.js', async importOriginal => {
  const reale = await importOriginal<typeof import('../services/fascicoloFiscaleZipEngine.js')>();
  return {
    ...reale,
    generaFascicoloFiscaleZip: async (p: any) => {
      stato.zipChiamate.push(p);
      return { nomeFile: `fascicolo_${p.anno}.zip`, buffer: Buffer.from('ZIPDATA'), conteggioFattureAttive: 2, conteggioFatturePassive: 1, conteggioXmlAttiviGenerati: 2 };
    },
    calcolaAnteprimaFascicoloFiscale: async (p: any) => {
      stato.anteprimaChiamate.push(p);
      return { ok: true, anno: p.anno, tipo: p.tipo, fattureAttive: 2 };
    },
  };
});

import { buildServer } from '../server.js';
import { signJwt } from '../util/jwt.js';

const TENANT = '00000000-0000-0000-0000-000000000001';
async function get(url: string, ruolo = 'advisor') {
  stato.ruoloSessione = ruolo;
  const uid = ruolo === 'cliente' ? 'client-cli-1' : 'usr-test';
  const token = signJwt({ userId: uid, tenantId: TENANT, ruolo: ruolo as any, email: `${ruolo}@test.it`, sessionVersion: 0 });
  const server = await buildServer({} as any);
  return server.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}`, 'x-tenant-id': TENANT } });
}

beforeEach(() => {
  stato.ruoloSessione = 'advisor';
  stato.zipChiamate.length = 0;
  stato.anteprimaChiamate.length = 0;
});

describe('Autorizzazione — il fascicolo è della contabilità dell\'intero studio', () => {
  it('un cliente non può scaricare il fascicolo → 403, nessuna generazione', async () => {
    const res = await get('/contabilita/export-fascicolo-commercialista?anno=2026&tipo=mensile&mese=11', 'cliente');
    expect(res.statusCode).toBe(403);
    expect(stato.zipChiamate).toHaveLength(0);
  });

  it('un cliente non può leggere l\'anteprima → 403', async () => {
    const res = await get('/contabilita/anteprima-fascicolo-commercialista?anno=2026&tipo=mensile&mese=11', 'cliente');
    expect(res.statusCode).toBe(403);
    expect(stato.anteprimaChiamate).toHaveLength(0);
  });
});

describe('Validazione dei parametri di periodo', () => {
  it('anno fuori intervallo (1999) → 400', async () => {
    const res = await get('/contabilita/export-fascicolo-commercialista?anno=1999');
    expect(res.statusCode).toBe(400);
    expect(res.json().errore).toMatch(/anno/i);
    expect(stato.zipChiamate).toHaveLength(0);
  });

  it('tipo inventato → 400 (non esporta l\'anno intero in silenzio)', async () => {
    const res = await get('/contabilita/export-fascicolo-commercialista?anno=2026&tipo=qualsiasi');
    expect(res.statusCode).toBe(400);
    expect(res.json().errore).toMatch(/tipo/i);
    expect(stato.zipChiamate).toHaveLength(0);
  });

  it('mese fuori range (13) → 400', async () => {
    const res = await get('/contabilita/export-fascicolo-commercialista?anno=2026&tipo=mensile&mese=13');
    expect(res.statusCode).toBe(400);
    expect(res.json().errore).toMatch(/mese/i);
  });

  it('trimestre fuori range (5) → 400', async () => {
    const res = await get('/contabilita/export-fascicolo-commercialista?anno=2026&tipo=trimestrale&trimestre=5');
    expect(res.statusCode).toBe(400);
    expect(res.json().errore).toMatch(/trimestre/i);
  });
});

describe('Export ZIP e anteprima validi', () => {
  it('export valido → 200 con content-type zip e allegato', async () => {
    const res = await get('/contabilita/export-fascicolo-commercialista?anno=2026&tipo=mensile&mese=11');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch(/application\/zip/);
    expect(res.headers['content-disposition']).toMatch(/attachment; filename=".*\.zip"/);
    expect(stato.zipChiamate).toHaveLength(1);
    expect(stato.zipChiamate[0]).toMatchObject({ anno: 2026, tipo: 'mensile', mese: 11 });
  });

  it('anteprima valida → 200 con i conteggi', async () => {
    const res = await get('/contabilita/anteprima-fascicolo-commercialista?anno=2026&tipo=mensile&mese=11');
    expect(res.statusCode).toBe(200);
    expect(res.json().ok).toBe(true);
    expect(stato.anteprimaChiamate).toHaveLength(1);
  });

  it('parametri omessi → default (anno corrente, mensile, mese corrente)', async () => {
    const res = await get('/contabilita/anteprima-fascicolo-commercialista');
    expect(res.statusCode).toBe(200);
    const p = stato.anteprimaChiamate[0];
    expect(p.tipo).toBe('mensile');
    expect(p.anno).toBe(new Date().getFullYear());
  });
});
