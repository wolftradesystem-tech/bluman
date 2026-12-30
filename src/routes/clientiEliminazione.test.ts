// Rotta di eliminazione cliente: DELETE /clienti/:id.
//
// Eliminare un cliente è distruttivo: solo advisor e super_admin. La RLS ferma il cross-tenant,
// non l'autorizzazione DENTRO lo studio — senza il guard un collaboratore cancellerebbe qualunque
// cliente. Verifica del guard di ruolo e della chiamata a Prisma senza database.
import { describe, it, expect, beforeEach, vi } from 'vitest';

const stato = vi.hoisted(() => ({
  delete: [] as any[],
  /** Se true, `cliente.delete` lancia (es. FK: cliente con fatture collegate). */
  erroreDb: false,
  /** Ruolo che il guard di sessione deve trovare sull'utente (coerente col token del test). */
  ruoloSessione: 'advisor' as string,
}));

vi.mock('../util/prismaClient.js', async importOriginal => {
  const reale = await importOriginal<typeof import('../util/prismaClient.js')>();
  const base = reale.prisma as any;
  const client: any = {
    ...base,
    // Il guard di sessione verifica che `utente.ruolo` coincida col ruolo del JWT: il ruolo del
    // token del test è quello che l'utente deve riportare.
    user: { ...(base.user || {}), findFirst: async () => ({ ruolo: stato.ruoloSessione, stato: 'attivo', sessionVersion: 0 }) },
    cliente: {
      ...(base.cliente || {}),
      delete: async (args: any) => {
        if (stato.erroreDb) {
          const err: any = new Error('violates foreign key constraint');
          err.code = 'P2003';
          throw err;
        }
        stato.delete.push(args);
        return {};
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

function tokenConRuolo(ruolo: string) {
  stato.ruoloSessione = ruolo;
  return signJwt({ userId: 'usr-test', tenantId: TENANT, ruolo: ruolo as any, email: `${ruolo}@test.it`, sessionVersion: 0 });
}

async function elimina(token: string, id = 'cli-1') {
  const server = await buildServer({} as any);
  return server.inject({
    method: 'DELETE', url: `/clienti/${id}`,
    headers: { authorization: `Bearer ${token}`, 'x-tenant-id': TENANT },
  });
}

beforeEach(() => {
  stato.delete.length = 0;
  stato.erroreDb = false;
});

describe('DELETE /clienti/:id — autorizzazione', () => {
  it('un collaboratore è respinto (403) e il cliente NON viene cancellato', async () => {
    // Il guard di sessione (mock user) fa passare la richiesta; la rotta decide sul ruolo del JWT.
    const res = await elimina(tokenConRuolo('collaboratore_interno'));
    expect(res.statusCode).toBe(403);
    expect(stato.delete).toHaveLength(0);
  });

  it('un advisor può eliminare (200)', async () => {
    const res = await elimina(tokenConRuolo('advisor'));
    expect(res.statusCode).toBe(200);
    expect(res.json().ok).toBe(true);
    expect(stato.delete).toHaveLength(1);
    expect(stato.delete[0].where.id).toBe('cli-1');
  });

  it('un super_admin può eliminare (200)', async () => {
    const res = await elimina(tokenConRuolo('super_admin'));
    expect(res.statusCode).toBe(200);
    expect(stato.delete).toHaveLength(1);
  });
});

describe('DELETE /clienti/:id — errore database', () => {
  it('se il cliente ha record collegati (FK), la rotta risponde 500 col messaggio, non un 200 finto', async () => {
    stato.erroreDb = true;
    const res = await elimina(tokenConRuolo('advisor'));
    expect(res.statusCode).toBe(500);
    expect(res.json().errore).toBeTruthy();
    expect(stato.delete).toHaveLength(0);
  });
});
