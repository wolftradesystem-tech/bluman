import { randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { buildServer } from './server.js';
import { InMemoryApp } from './adapters/inMemoryApp.js';
import { hashPassword } from './util/password.js';

const testDb = vi.hoisted(() => ({
  utente: null as null | {
    id: string;
    tenantId: string | null;
    nome: string;
    email: string;
    ruolo: 'collaboratore_interno' | 'advisor' | 'super_admin';
    stato: 'invitato' | 'attivo';
    sessionVersion: number;
    passwordHash: string;
  },
  leggiProgetti: vi.fn(async () => []),
}));

vi.mock('./util/prismaClient.js', async importOriginal => {
  const reale = await importOriginal<typeof import('./util/prismaClient.js')>();
  const findUtente = async ({ where }: { where: { id?: string; email?: string; tenantId?: string } }) => {
    const utente = testDb.utente;
    if (!utente || (where.id && utente.id !== where.id) || (where.email && utente.email !== where.email)
        || (where.tenantId && utente.tenantId !== where.tenantId)) return null;
    return { ...utente };
  };
  const prisma = {
    user: {
      findFirst: findUtente,
      findUnique: findUtente,
      update: async ({ where, data }: { where: { id: string }; data: { passwordHash: string; stato: 'attivo'; sessionVersion: { increment: number } } }) => {
        const utente = await findUtente({ where });
        if (!utente) throw new Error('Utente di prova non trovato');
        testDb.utente = { ...utente, ...data, sessionVersion: utente.sessionVersion + data.sessionVersion.increment };
        return { ...testDb.utente };
      },
    },
    tenant: { findUnique: async () => ({ stato: 'attivo' }) },
    auditLog: { create: async () => ({}) },
    permessoModulo: { findUnique: async () => null },
    progetto: { findMany: testDb.leggiProgetti },
  };
  return { ...reale, prisma, prismaAmministrativo: () => prisma };
});

const intestazioni = (token: string) => ({ Authorization: `Bearer ${token}` });

describe('primo accesso dello studio', () => {
  it.each(['collaboratore_interno', 'advisor', 'super_admin'] as const)('la sessione di %s resta limitata fino al cambio password', async (ruolo) => {
    const email = 'primo-accesso@collaudo.example';
    const provvisoria = randomBytes(10).toString('hex');
    const definitiva = randomBytes(14).toString('hex');
    testDb.leggiProgetti.mockClear();
    testDb.utente = {
      id: 'utente-primo-accesso',
      tenantId: ruolo === 'super_admin' ? null : '00000000-0000-0000-0000-000000000001',
      nome: 'Utente di collaudo', email, ruolo, stato: 'invitato', sessionVersion: 0,
      passwordHash: hashPassword(provvisoria),
    };
    const server = buildServer(new InMemoryApp());
    const login = (password: string) => server.inject({ method: 'POST', url: '/auth/login', payload: { email, password } });
    try {
      const primoLogin = await login(provvisoria);
      expect(primoLogin.statusCode).toBe(200);
      expect(primoLogin.json().user.mustChangePassword).toBe(true);
      const headers = intestazioni(primoLogin.json().token);

      const identita = await server.inject({ method: 'GET', url: '/auth/me', headers });
      expect(identita.statusCode).toBe(200);
      expect(identita.json().user.mustChangePassword).toBe(true);
      for (const url of ['/progetti', '/uploads/collaudo.txt', '/docs']) {
        const vietato = await server.inject({ method: 'GET', url, headers });
        expect(vietato.statusCode, url).toBe(403);
      }
      expect(testDb.leggiProgetti).not.toHaveBeenCalled();

      const cambiaPassword = (newPassword: string) => server.inject({
        method: 'POST', url: '/auth/change-password', headers, payload: { currentPassword: provvisoria, newPassword },
      });
      expect((await cambiaPassword(provvisoria)).statusCode).toBe(400);
      expect(testDb.utente?.stato).toBe('invitato');

      const cambio = await cambiaPassword(definitiva);
      expect(cambio.statusCode).toBe(200);
      expect((await server.inject({ method: 'GET', url: '/auth/me', headers })).statusCode).toBe(401);
      const progetti = await server.inject({ method: 'GET', url: '/progetti', headers: intestazioni(cambio.json().token) });
      expect(progetti.statusCode).toBe(200);
      expect(testDb.leggiProgetti).toHaveBeenCalledOnce();

      expect((await login(provvisoria)).statusCode).toBe(401);
      for (const tentativo of [await login(definitiva), await login(definitiva)]) {
        expect(tentativo.statusCode).toBe(200);
        expect(tentativo.json().user.mustChangePassword).toBe(false);
      }
    } finally {
      await server.close();
    }
  });
});
