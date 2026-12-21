// Rotta GET /portal/canali-firma: i canali OTP con cui il firmatario può verificarsi.
//
// Era senza alcun test. La risposta non deve mai esporre il recapito in chiaro: al browser basta
// che il firmatario si riconosca, quindi i recapiti escono mascherati e Telegram diventa una frase,
// non una chat id. Si verifica anche che l'identità del cliente venga dalla sessione, non da un
// parametro libero per un ruolo non-cliente.
import { describe, it, expect, beforeEach, vi } from 'vitest';

const stato = vi.hoisted(() => ({
  /** Cliente letto da `findFirst`. `null` = non trovato (404). */
  cliente: null as any,
  /** Credenziali dei canali dello studio (SMTP/WhatsApp/Telegram/Signal configurati o no). */
  cred: { smtp: { host: null, user: null }, waPhoneId: null, waAccessToken: null, tgBotToken: null, tgBotUsername: null, signalEndpoint: null } as any,
}));

vi.mock('../util/prismaClient.js', async importOriginal => {
  const reale = await importOriginal<typeof import('../util/prismaClient.js')>();
  const base = reale.prisma as any;
  const client: any = {
    ...base,
    user: { ...(base.user || {}), findFirst: async () => ({ ruolo: 'cliente', stato: 'attivo', sessionVersion: 0 }) },
    // Due chiamate a `cliente.findFirst` con la stessa tabella:
    //  - il guard di autenticazione chiede solo `sessionVersion` (per validare la sessione cliente);
    //  - la rotta chiede l'anagrafica (nome, recapiti, referenti).
    cliente: {
      ...(base.cliente || {}),
      findFirst: async (args: any) => {
        if (args?.select?.sessionVersion !== undefined && !args?.select?.nome) {
          return { sessionVersion: 0 }; // guard: la sessione del token di test è valida
        }
        return stato.cliente;
      },
    },
  };
  client.$transaction = async (fn: any) => fn(client);
  client.$executeRaw = async () => 1;
  return { ...reale, prisma: client };
});

// `credenzialiCanali` leggerebbe la riga tenant: la si sostituisce col quadro di test.
vi.mock('../services/otpDispatch.js', async importOriginal => {
  const reale = await importOriginal<typeof import('../services/otpDispatch.js')>();
  return { ...reale, credenzialiCanali: async () => stato.cred };
});

import { buildServer } from '../server.js';
import { signJwt } from '../util/jwt.js';

const TENANT = '00000000-0000-0000-0000-000000000001';

/** Token di un firmatario-cliente: identità `client-<clienteId>`, ruolo cliente. */
function tokenCliente(clienteId: string) {
  return signJwt({ userId: `client-${clienteId}`, tenantId: TENANT, ruolo: 'cliente', email: 'cliente@test.it', sessionVersion: 0 });
}

async function canali(token: string, query = '') {
  const server = await buildServer({} as any);
  return server.inject({
    method: 'GET', url: `/portal/canali-firma${query}`,
    headers: { authorization: `Bearer ${token}`, 'x-tenant-id': TENANT },
  });
}

beforeEach(() => {
  stato.cliente = {
    nome: 'Holding Test S.r.l.',
    email: 'mario.rossi@holdingbeta.it',
    cellulare: '+39 333 1234567',
    telegramChatId: '99887766',
    canaleOtpPreferito: 'email',
    referentiJson: { legaleRappresentante: 'Mario Rossi' },
  };
  stato.cred = { smtp: { host: null, user: null }, waPhoneId: null, waAccessToken: null, tgBotToken: null, tgBotUsername: null, signalEndpoint: null };
});

describe('GET /portal/canali-firma — identificazione', () => {
  it('token cliente senza prefisso client- → 401 (il guard rifiuta: identità non valida)', async () => {
    const tokenStrano = signJwt({ userId: 'non-cliente', tenantId: TENANT, ruolo: 'cliente', email: 'x@t.it', sessionVersion: 0 });
    const res = await canali(tokenStrano);
    expect(res.statusCode).toBe(401);
  });

  it('cliente inesistente → 404', async () => {
    stato.cliente = null;
    const res = await canali(tokenCliente('cli-1'));
    expect(res.statusCode).toBe(404);
  });
});

describe('GET /portal/canali-firma — recapiti mai in chiaro', () => {
  it('email disponibile: esce mascherata, non in chiaro', async () => {
    stato.cred = { ...stato.cred, smtp: { host: 'smtp.studio.it', user: 'no-reply@studio.it' } };
    const res = await canali(tokenCliente('cli-1'));
    expect(res.statusCode).toBe(200);
    const body = res.json();
    const email = body.canali.find((c: any) => c.canale === 'email');
    expect(email.disponibile).toBe(true);
    expect(email.recapitoMascherato).toMatch(/\*\*\*/);
    expect(email.recapitoMascherato).not.toContain('mario.rossi@holdingbeta.it');
    expect(res.body).not.toContain('mario.rossi@holdingbeta.it'); // niente in chiaro da nessuna parte
  });

  it('Telegram: la chat id non è esposta, diventa una frase leggibile', async () => {
    stato.cred = { ...stato.cred, tgBotToken: 'x', tgBotUsername: 'bluman_bot' };
    const res = await canali(tokenCliente('cli-1'));
    const tg = res.json().canali.find((c: any) => c.canale === 'telegram');
    expect(tg.recapitoMascherato).toBe('chat Telegram collegata');
    expect(res.body).not.toContain('99887766'); // la chat id grezza non compare
  });

  it('il bot Telegram configurato è nominato separatamente (per indirizzare il firmatario)', async () => {
    stato.cred = { ...stato.cred, tgBotToken: 'x', tgBotUsername: 'bluman_bot' };
    const res = await canali(tokenCliente('cli-1'));
    expect(res.json().botTelegram).toBe('bluman_bot');
  });
});

describe('GET /portal/canali-firma — firmatari ammessi', () => {
  it('l\'elenco chiuso dei firmatari contiene il cliente e il legale rappresentante', async () => {
    const res = await canali(tokenCliente('cli-1'));
    expect(res.json().firmatariAmmessi).toEqual(['Holding Test S.r.l.', 'Mario Rossi']);
  });

  it('senza legale rappresentante in anagrafica c\'è solo il nome del cliente', async () => {
    stato.cliente = { ...stato.cliente, referentiJson: {} };
    const res = await canali(tokenCliente('cli-1'));
    expect(res.json().firmatariAmmessi).toEqual(['Holding Test S.r.l.']);
  });
});

describe('GET /portal/canali-firma — canale preferito', () => {
  it('riporta il canale OTP preferito salvato in anagrafica', async () => {
    const res = await canali(tokenCliente('cli-1'));
    expect(res.json().canalePreferito).toBe('email');
  });
});
