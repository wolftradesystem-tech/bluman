// Le credenziali dei canali dello studio stanno cifrate nel database e tornano in chiaro solo a
// chi le usa per spedire (util/segretiStudio.ts, services/cifraturaSegretiSalvati.ts).
import { describe, it, expect, afterEach, vi } from 'vitest';

const riga: { tenant: Record<string, unknown> | null } = { tenant: null };

vi.mock('./util/prismaClient.js', async (importOriginal) => {
  const reale = await importOriginal<typeof import('./util/prismaClient.js')>();
  const finto: any = { tenant: { findUnique: async () => riga.tenant } };
  return { ...reale, prisma: finto, prismaAmministrativo: () => finto };
});

const {
  apriSegretiTenant,
  apriSegretoTenant,
  cifraSegretiTenant,
  cifraSegretoTenant,
  SegretoNonLeggibile,
} = await import('./util/segretiStudio.js');
const { cifraSegretiSalvati, descriviRapporto } = await import('./services/cifraturaSegretiSalvati.js');
const { credenzialiCanali } = await import('./services/otpDispatch.js');

const CHIAVE_A = 'a'.repeat(40);
const CHIAVE_B = 'b'.repeat(40);
const prima = { segreto: process.env.JWT_SECRET, precedenti: process.env.JWT_PREVIOUS_SECRETS };
afterEach(() => {
  if (prima.segreto === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = prima.segreto;
  if (prima.precedenti === undefined) delete process.env.JWT_PREVIOUS_SECRETS; else process.env.JWT_PREVIOUS_SECRETS = prima.precedenti;
  riga.tenant = null;
});

describe('segretiStudio — cifratura dei campi della riga Tenant', () => {
  it('cifra i segreti di un salvataggio e lascia stare gli altri campi', () => {
    process.env.JWT_SECRET = CHIAVE_A;
    const dati: Record<string, unknown> = { smtpPass: 'pw-casella', tgBotToken: '123456:token-bot', smtpHost: 'smtp.esempio.test', imapPass: null };
    cifraSegretiTenant(dati);
    expect(dati.smtpHost).toBe('smtp.esempio.test');
    expect(dati.imapPass).toBeNull();
    expect(dati.smtpPass).toMatch(/^cifrato:/);
    expect(JSON.stringify(dati)).not.toContain('pw-casella');
    expect(JSON.stringify(dati)).not.toContain('token-bot');
    expect(apriSegretiTenant(dati)).toMatchObject({ smtpPass: 'pw-casella', tgBotToken: '123456:token-bot', imapPass: null });
  });

  it('un valore salvato prima della cifratura si legge com’è', () => {
    process.env.JWT_SECRET = CHIAVE_A;
    expect(apriSegretiTenant({ smtpPass: 'vecchia-in-chiaro' })).toEqual({ smtpPass: 'vecchia-in-chiaro' });
  });

  it('un valore spostato su un altro campo non si apre', () => {
    process.env.JWT_SECRET = CHIAVE_A;
    const cifrato = cifraSegretoTenant('smtpPass', 'pw');
    expect(() => apriSegretoTenant('imapPass', cifrato)).toThrow(SegretoNonLeggibile);
  });

  it('senza la chiave giusta solleva con il nome del campo, non restituisce «vuoto»', () => {
    process.env.JWT_SECRET = CHIAVE_A;
    const cifrato = cifraSegretoTenant('waAccessToken', 'token-meta');
    process.env.JWT_SECRET = CHIAVE_B;
    expect(() => apriSegretiTenant({ waAccessToken: cifrato })).toThrow(/waAccessToken.*va reinserita/);
  });

  it('senza JWT_SECRET (sviluppo) si salva in chiaro, non con una chiave che sparisce al riavvio', () => {
    delete process.env.JWT_SECRET;
    expect(cifraSegretoTenant('smtpPass', 'pw')).toBe('pw');
  });

  it('chi spedisce riceve le credenziali in chiaro dalla riga cifrata', async () => {
    process.env.JWT_SECRET = CHIAVE_A;
    riga.tenant = cifraSegretiTenant({ waPhoneId: '123', waAccessToken: 'token-meta', smtpHost: 'smtp.esempio.test', smtpUser: 'u', smtpPass: 'pw' });
    const cred = await credenzialiCanali('t1');
    expect(cred.waAccessToken).toBe('token-meta');
    expect(cred.smtp.pass).toBe('pw');
  });
});

/** Database finto per lo script: due tabelle con `findMany` e `updateMany` condizionato. */
function databaseFinto(tenant: Array<Record<string, unknown>>, credenziali: Array<Record<string, unknown>> = []) {
  const tabella = (righe: Array<Record<string, unknown>>) => ({
    findMany: async () => righe.map((r) => ({ ...r })) as any,
    updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      const r = righe.find((x) => Object.entries(where).every(([k, v]) => x[k] === v));
      if (!r) return { count: 0 };
      Object.assign(r, data);
      return { count: 1 };
    },
  });
  return { tenant: tabella(tenant), credenzialeServizioEsterno: tabella(credenziali), righe: { tenant, credenziali } };
}

describe('cifraSegretiSalvati — i valori già nel database', () => {
  it('a vuoto conta e non scrive; con applica cifra, e un secondo giro non trova niente', async () => {
    process.env.JWT_SECRET = CHIAVE_A;
    const db = databaseFinto(
      [{ id: 't1', smtpPass: 'pw', tgBotToken: null, waAccessToken: '' }],
      [{ id: 'c1', servizio: 'tsa', segreto: 'chiave-tsa' }],
    );

    const aVuoto = await cifraSegretiSalvati(db, { applica: false });
    expect(aVuoto).toMatchObject({ attiva: true, daCifrare: 2, cifrati: 0 });
    expect(db.righe.tenant[0]!.smtpPass).toBe('pw');

    const applicato = await cifraSegretiSalvati(db, { applica: true });
    expect(applicato).toMatchObject({ daCifrare: 2, cifrati: 2, saltati: 0, nonLeggibili: [] });
    expect(db.righe.tenant[0]!.smtpPass).toMatch(/^cifrato:/);
    expect(db.righe.credenziali[0]!.segreto).toMatch(/^cifrato:/);
    expect(apriSegretoTenant('smtpPass', db.righe.tenant[0]!.smtpPass as string)).toBe('pw');

    expect(await cifraSegretiSalvati(db, { applica: true })).toMatchObject({ daCifrare: 0, cifrati: 0 });
  });

  it('la chiave Claude dell\u2019AI Studio, già cifrata a parte, non si tocca', async () => {
    process.env.JWT_SECRET = CHIAVE_A;
    // `modules/ai/providers/claude-settings.ts` la cifra con AI_CREDENTIALS_ENCRYPTION_KEY e la
    // rilegge come base64: ricifrata qui, con il prefisso, l'AI non la aprirebbe più.
    const cifrataDallAi = Buffer.from('iv-tag-e-testo-cifrati').toString('base64');
    const db = databaseFinto([], [{ id: 'c1', servizio: 'ai_claude', segreto: cifrataDallAi }]);

    expect(await cifraSegretiSalvati(db, { applica: true })).toMatchObject({ daCifrare: 0, cifrati: 0 });
    expect(db.righe.credenziali[0]!.segreto).toBe(cifrataDallAi);
  });

  it('dopo la rotazione di JWT_SECRET ricifra con la chiave nuova finché la vecchia è fra le precedenti', async () => {
    process.env.JWT_SECRET = CHIAVE_A;
    const db = databaseFinto([{ id: 't1', smtpPass: cifraSegretoTenant('smtpPass', 'pw') }]);
    process.env.JWT_SECRET = CHIAVE_B;
    process.env.JWT_PREVIOUS_SECRETS = CHIAVE_A;

    expect(await cifraSegretiSalvati(db, { applica: true })).toMatchObject({ cifrati: 1 });
    delete process.env.JWT_PREVIOUS_SECRETS;
    expect(apriSegretoTenant('smtpPass', db.righe.tenant[0]!.smtpPass as string)).toBe('pw');
  });

  it('un valore che nessuna chiave apre si elenca senza il valore e non si tocca', async () => {
    process.env.JWT_SECRET = CHIAVE_A;
    const illeggibile = cifraSegretoTenant('tgBotToken', '123:segreto-del-bot') as string;
    process.env.JWT_SECRET = CHIAVE_B;
    const db = databaseFinto([{ id: 't1', tgBotToken: illeggibile }]);

    const rapporto = await cifraSegretiSalvati(db, { applica: true });
    expect(rapporto.nonLeggibili).toEqual([{ tabella: 'tenant', id: 't1', campo: 'tgBotToken' }]);
    expect(db.righe.tenant[0]!.tgBotToken).toBe(illeggibile);
    const testo = descriviRapporto(rapporto, true);
    expect(testo).toContain('tgBotToken');
    expect(testo).not.toContain('segreto-del-bot');
  });

  it('un valore cambiato fra lettura e scrittura non si sovrascrive', async () => {
    process.env.JWT_SECRET = CHIAVE_A;
    const db = databaseFinto([{ id: 't1', smtpPass: 'pw' }]);
    db.tenant.updateMany = async () => ({ count: 0 });
    expect(await cifraSegretiSalvati(db, { applica: true })).toMatchObject({ cifrati: 0, saltati: 1 });
  });

  it('senza JWT_SECRET non scrive niente', async () => {
    delete process.env.JWT_SECRET;
    const db = databaseFinto([{ id: 't1', smtpPass: 'pw' }]);
    expect(await cifraSegretiSalvati(db, { applica: true })).toMatchObject({ attiva: false, cifrati: 0 });
    expect(db.righe.tenant[0]!.smtpPass).toBe('pw');
  });
});
