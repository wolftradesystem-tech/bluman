import { randomBytes } from 'node:crypto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { SYSTEM_PROMPTS_V1 } from '../prompts/seeds/promptSeeds.js';

const TENANT = '00000000-0000-0000-0000-000000000001';
const ALTRO_TENANT = '00000000-0000-0000-0000-000000000002';
type CredenzialeClaude = { segreto: string | null; extra: unknown };

const stato = {
  runs: [] as any[],
  approvals: [] as any[],
  prompts: [] as any[],
  policies: [] as any[],
  grants: [] as any[],
  claude: new Map<string, CredenzialeClaude>(),
  policy: { allowedProviders: ['claude'], maxSensitivity: 'L2', requireApproval: true },
};

vi.mock('../../../util/prismaClient.js', async (importOriginal) => {
  const reale = await importOriginal<typeof import('../../../util/prismaClient.js')>();

  const utente = (args: any) => {
    const id = args?.where?.id;
    const u = utenteDaId(id);
    return u && args?.where?.tenantId && args.where.tenantId !== u.tenantId ? null : u;
  };
  const utenteDaId = (id: string | undefined) => {
    if (id === 'usr-advisor')
      return { id, tenantId: TENANT, ruolo: 'advisor', stato: 'attivo', sessionVersion: 0 };
    if (id === 'usr-altro-advisor')
      return { id, tenantId: ALTRO_TENANT, ruolo: 'advisor', stato: 'attivo', sessionVersion: 0 };
    if (id === 'usr-collab')
      return {
        id,
        tenantId: TENANT,
        ruolo: 'collaboratore_interno',
        stato: 'attivo',
        sessionVersion: 0,
      };
    return null;
  };

  const finto: any = {
    user: {
      findUnique: async (args: any) => utente(args),
      findFirst: async (args: any) => utente(args),
      findMany: async () => [],
    },
    progetto: {
      findFirst: async (args: any) => ({
        id: args?.where?.id || 'prj-1',
        tenantId: TENANT,
        nome: 'Holding Malta',
        cliente: { nome: 'Acme Ltd', tipo: 'company', aliquotaIvaDefault: null },
        moduli: [{ nome: 'Analisi societaria', prezzo: 125_000 }],
      }),
    },
    auditLog: { create: async () => ({}) },
    permessoModulo: { findUnique: async () => null },
    credenzialeServizioEsterno: {
      findUnique: async ({ where }: { where: { tenantId_servizio: { tenantId: string; servizio: string } } }) => {
        const { tenantId, servizio } = where.tenantId_servizio;
        return stato.claude.get(`${tenantId}:${servizio}`) ?? null;
      },
      upsert: async ({ create, update }: {
        create: Partial<CredenzialeClaude> & { tenantId: string; servizio: string };
        update: Partial<CredenzialeClaude>;
      }) => {
        const { tenantId, servizio } = create;
        const key = `${tenantId}:${servizio}`;
        const current = stato.claude.get(key);
        const row = { segreto: null, extra: null, ...(current ? { ...current, ...update } : create) };
        stato.claude.set(key, row);
        return row;
      },
    },
    aiRun: {
      findFirst: async (args: any) => stato.runs.find((r) => r.id === args?.where?.id && r.tenantId === args?.where?.tenantId) || null,
      findMany: async (args: any) => stato.runs.filter((r) => r.tenantId === args?.where?.tenantId),
      create: async (args: any) => {
        const r = { id: `run-${Date.now()}`, createdAt: new Date(), ...args.data };
        stato.runs.push(r);
        return r;
      },
      update: async (args: any) => {
        const i = stato.runs.findIndex((r) => r.id === args.where.id);
        if (i >= 0) {
          Object.assign(stato.runs[i], args.data);
          return stato.runs[i];
        }
        return null;
      },
    },
    aiApproval: {
      upsert: async (args: any) => {
        const r = { id: `appr-${Date.now()}`, ...args.create, ...args.update };
        stato.approvals.push(r);
        return r;
      },
    },
    promptTemplate: {
      findFirst: async (args: any) => {
        return stato.prompts.find((p) => p.taskType === args?.where?.taskType && p.status === 'ACTIVE') || {
          id: 'pt-system-1',
          tenantId: null,
          taskType: args?.where?.taskType,
          version: 1,
          status: 'ACTIVE',
          systemPrompt: 'System prompt di prova',
          userPromptTemplate: 'User template {{clienteNome}}',
          outputSchema: null,
          maxSensitivity: 'L2',
        };
      },
      findMany: async () => stato.prompts,
      create: async (args: any) => {
        const p = { id: `prompt-${Date.now()}`, ...args.data, createdAt: new Date() };
        stato.prompts.push(p);
        return p;
      },
      update: async (args: any) => args.data,
      updateMany: async () => ({ count: 1 }),
    },
    aiRoutingPolicy: {
      findUnique: async () => stato.policy,
      findMany: async () => stato.policies,
      upsert: async (args: any) => args.create,
    },
    aiApproverGrant: {
      findFirst: async () => null,
      create: async (args: any) => {
        stato.grants.push(args.data);
        return args.data;
      },
      upsert: async (args: any) => args.create,
      deleteMany: async () => ({ count: 1 }),
    },
    $transaction: async (ops: any[]) => Promise.all(ops),
  };

  return { ...reale, prisma: finto, prismaAmministrativo: () => finto };
});

const { buildServer } = await import('../../../server.js');
const { InMemoryApp } = await import('../../../adapters/inMemoryApp.js');
const { signJwt } = await import('../../../util/jwt.js');
const { ClaudeProvider } = await import('../providers/claude.provider.js');
const { LocalProvider } = await import('../providers/local.provider.js');

const TOKEN_ADVISOR = signJwt({
  userId: 'usr-advisor',
  tenantId: TENANT,
  email: 'advisor@studio.example',
  ruolo: 'advisor',
  sessionVersion: 0,
});

const TOKEN_COLLAB = signJwt({
  userId: 'usr-collab',
  tenantId: TENANT,
  email: 'collab@studio.example',
  ruolo: 'collaboratore_interno',
  sessionVersion: 0,
});

const TOKEN_ALTRO_ADVISOR = signJwt({
  userId: 'usr-altro-advisor',
  tenantId: ALTRO_TENANT,
  email: 'advisor@altro-studio.example',
  ruolo: 'advisor',
  sessionVersion: 0,
});

const server = () => buildServer(new InMemoryApp()) as any;
const auth = (token = TOKEN_ADVISOR) => ({ authorization: `Bearer ${token}` });
const analysisTemplate = {
  ...SYSTEM_PROMPTS_V1.find(({ taskType }) => taskType === 'STRUCTURE_ANALYSIS')!,
  id: 'pt-structure',
  tenantId: null,
};
const analysisCompletion = {
  text: JSON.stringify({
    fatti: ['La pratica riguarda un trasferimento societario.'],
    opzioni: [
      { titolo: 'Restare in Italia', descrizione: 'Mantenere la sede attuale.', pro: ['Continuità'], contro: ['Vincoli attuali'] },
      { titolo: 'Valutare Malta', descrizione: 'Verificare la trasformazione transfrontaliera.', pro: ['Vicino al mercato'], contro: ['Requisiti da verificare'] },
    ],
    rischiFiscali: ['Residenza da verificare'],
    rischiAml: ['Sostanza da documentare'],
    raccomandazione: 'Verificare la fattibilità nei due ordinamenti prima di scegliere.',
    organigrammaTestuale: 'Soci → società operativa',
    fonti: [{ titolo: 'Registro delle imprese', data: 'da verificare', verificato: true }],
  }),
  model: 'modello-test',
  stopReason: 'stop',
  usage: { tokensIn: 20, tokensOut: 40 },
};

function salvaClaude(app: ReturnType<typeof server>, payload: { apiKey?: string | null; model?: string | null }, token?: string) {
  return app.inject({ method: 'PATCH', url: '/tenant/ai-settings', headers: auth(token), payload });
}

beforeEach(() => {
  stato.runs = [];
  stato.approvals = [];
  stato.prompts = [];
  stato.policies = [];
  stato.grants = [];
  stato.claude.clear();
  stato.policy = { allowedProviders: ['claude'], maxSensitivity: 'L2', requireApproval: true };
  vi.stubEnv('AI_CREDENTIALS_ENCRYPTION_KEY', randomBytes(32).toString('hex'));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function rizzoResponse(text: string, excludedTags: string[]) {
  const segments = [];
  let cursor = 0;
  let anonymized = '';
  let n = 0;
  for (const match of text.matchAll(/Antonia Demos|Via Campione 17/g)) {
    const start = match.index!;
    const plain = text.slice(cursor, start);
    const label = match[0].startsWith('Via') ? 'STREET' : 'FULLNAME';
    const ph = `[${label}_${++n}]`;
    if (plain) segments.push({ t: plain });
    segments.push({ t: match[0], label, ph, src: 'modello', validated: false });
    anonymized += plain + ph;
    cursor = start + match[0].length;
  }
  if (cursor < text.length) segments.push({ t: text.slice(cursor) });
  return {
    source_text: text,
    anonymized_text: anonymized + text.slice(cursor),
    mapping_enabled: true,
    excluded_tags: excludedTags,
    n_entities: n,
    segments,
  };
}

describe('AI Layer — Rotte Fastify (WP12)', () => {
  it('salva la chiave Claude cifrata per studio e consente agli amministratori di aggiornarla o rimuoverla', async () => {
    vi.stubEnv('RIZZO_PII_BASE_URL', '');
    vi.stubEnv('OLLAMA_ENABLED', 'false');
    const app = server();
    const apiKey = randomBytes(32).toString('hex');
    const leggi = (token?: string) => app.inject({ method: 'GET', url: '/tenant/ai-settings', headers: auth(token) });
    const status = (token?: string) => app.inject({ method: 'GET', url: '/ai/status', headers: auth(token) });

    try {
      expect((await leggi(TOKEN_COLLAB)).statusCode).toBe(403);
      expect((await salvaClaude(app, { apiKey }, TOKEN_COLLAB)).statusCode).toBe(403);

      const saved = await salvaClaude(app, { apiKey, model: 'claude-test' });
      expect(saved.statusCode, saved.body).toBe(200);
      expect(saved.headers['cache-control']).toBe('no-store');
      expect(saved.json().claude).toMatchObject({ configured: true, model: 'claude-test', encryptionReady: true });
      const encrypted = stato.claude.get(`${TENANT}:ai_claude`)?.segreto;
      expect(encrypted).toBeTruthy();
      expect(encrypted).not.toContain(apiKey);
      expect(saved.body).not.toContain(apiKey);
      expect(saved.body).not.toContain(encrypted!);
      expect((await leggi()).json()).toEqual(saved.json());
      expect((await status()).json().claude).toMatchObject({ configured: true });
      expect((await leggi(TOKEN_ALTRO_ADVISOR)).json().claude).toMatchObject({ configured: false, model: null });
      expect((await status(TOKEN_ALTRO_ADVISOR)).json().claude).toMatchObject({ configured: false });

      const modelOnly = await salvaClaude(app, { model: null });
      expect(modelOnly.json().claude).toMatchObject({ configured: true, model: null });
      expect(stato.claude.get(`${TENANT}:ai_claude`)?.segreto).toBe(encrypted);

      const removed = await salvaClaude(app, { apiKey: null });
      expect(removed.json().claude).toMatchObject({ configured: false });
      expect(stato.claude.get(`${TENANT}:ai_claude`)?.segreto).toBeNull();
      expect((await status()).json().claude).toMatchObject({ configured: false });

      vi.stubEnv('AI_CREDENTIALS_ENCRYPTION_KEY', '');
      const failed = await salvaClaude(app, { apiKey });
      expect(failed.statusCode).toBe(503);
      expect((await leggi()).json().claude).toMatchObject({ configured: false, encryptionReady: false });
      expect(stato.claude.get(`${TENANT}:ai_claude`)?.segreto).toBeNull();
    } finally {
      await app.close();
    }
  });

  it('mostra e invia a Claude solo i messaggi confermati, poi ripristina la bozza', async () => {
    vi.stubEnv('RIZZO_PII_BASE_URL', 'http://localhost:5005');
    const detect = vi.fn(async (url: URL, options: RequestInit) => {
      expect(url.href).toBe('http://127.0.0.1:5005/analyze');
      expect(options.redirect).toBe('error');
      const { text, exclude_tags, include_mapping } = JSON.parse(String(options.body));
      expect(include_mapping).toBe(true);
      expect(text).not.toContain('Acme Ltd');
      return Response.json(rizzoResponse(text, exclude_tags));
    });
    vi.stubGlobal('fetch', detect);
    const complete = vi.spyOn(ClaudeProvider.prototype, 'complete').mockImplementation(async ({ system }) => ({
      text: `## Oggetto\nPartecipante ${system.match(/\[RIZZO_\d+\]/)?.[0]}.\n## Prestazioni\nAnalisi [[IMPORTO:1]].\nIVA [[IVA]]. Totale [[TOTALE]].`,
      model: 'claude-test',
      stopReason: 'end_turn',
      usage: { tokensIn: 12, tokensOut: 10 },
    })).mockResolvedValueOnce({
      text: 'Bozza da riprovare', model: 'claude-test', stopReason: 'end_turn',
      usage: { tokensIn: 12, tokensOut: 4 },
    });
    stato.prompts = [{
      id: 'custom-letter', tenantId: TENANT, taskType: 'ENGAGEMENT_LETTER', version: 1, status: 'ACTIVE',
      systemPrompt: 'Cita Antonia Demos se rilevante.',
      userPromptTemplate: 'Cliente: {{clienteNome}}. Indicazioni: {{condizioniTestuali}}.',
      maxSensitivity: 'L2', outputSchema: null,
    }];
    const app = server();
    expect((await salvaClaude(app, { apiKey: randomBytes(32).toString('hex'), model: 'claude-test' })).statusCode).toBe(200);
    const body = { projectId: 'prj-1', taskType: 'ENGAGEMENT_LETTER', noteOperatore: 'Consegna in Via Campione 17.' };
    const run = (payload: object) => app.inject({ method: 'POST', url: '/ai/tasks', headers: auth(), payload });
    const first = await run(body);
    expect(first.statusCode, first.body).toBe(200);
    expect(first.headers['cache-control']).toBe('no-store');
    const preview = first.json();
    expect(preview.status).toBe('PREVIEW_REQUIRED');
    expect(first.body).not.toMatch(/Antonia Demos|Via Campione 17|Acme Ltd/);
    expect(stato.runs).toHaveLength(0);
    expect(complete).not.toHaveBeenCalled();

    const changed = await run({ ...body, noteOperatore: 'Consegna in Via Campione 17 domani.', cloudConfirmation: preview.confirmation });
    expect(changed.statusCode).toBe(200);
    expect(changed.json().confirmation).not.toBe(preview.confirmation);
    expect(complete).not.toHaveBeenCalled();

    expect((await salvaClaude(app, { apiKey: randomBytes(32).toString('hex') })).statusCode).toBe(200);
    const rotated = await run({ ...body, cloudConfirmation: preview.confirmation });
    expect(rotated.statusCode).toBe(200);
    expect(rotated.json().confirmation).not.toBe(preview.confirmation);
    expect(complete).not.toHaveBeenCalled();

    const confirmed = await run({ ...body, cloudConfirmation: rotated.json().confirmation });
    expect(confirmed.statusCode, confirmed.body).toBe(201);
    expect(complete).toHaveBeenCalledTimes(2);
    const expected = expect.objectContaining({
      system: preview.prompts.system,
      messages: [{ role: 'user', content: preview.prompts.user }],
    });
    expect(complete).toHaveBeenNthCalledWith(1, expected);
    expect(complete).toHaveBeenNthCalledWith(2, expected);
    expect(confirmed.json()).toMatchObject({ status: 'AWAITING_APPROVAL', output: expect.stringContaining('Antonia Demos') });
    expect(stato.runs[0]).toMatchObject({ pseudonymized: true, provider: 'claude' });
    expect(JSON.stringify(stato.runs[0].inputRef)).not.toMatch(/Antonia Demos|Via Campione 17/);
    await app.close();
  });

  it('blocca Claude se Rizzo‑PII risponde con segmenti incoerenti', async () => {
    vi.stubEnv('RIZZO_PII_BASE_URL', 'http://127.0.0.1:5005');
    vi.stubGlobal('fetch', vi.fn(async (_url: URL, options: RequestInit) => {
      const { text, exclude_tags } = JSON.parse(String(options.body));
      return Response.json({ ...rizzoResponse(text, exclude_tags), anonymized_text: 'risposta alterata' });
    }));
    const complete = vi.spyOn(ClaudeProvider.prototype, 'complete');
    const app = server();
    expect((await salvaClaude(app, { apiKey: randomBytes(32).toString('hex') })).statusCode).toBe(200);
    const result = await app.inject({
      method: 'POST', url: '/ai/tasks', headers: auth(),
      payload: { projectId: 'prj-1', taskType: 'ENGAGEMENT_LETTER' },
    });
    expect(result.statusCode, result.body).toBe(201);
    expect(result.json()).toMatchObject({ status: 'BLOCKED', blockedReason: expect.stringContaining('Rizzo‑PII') });
    expect(complete).not.toHaveBeenCalled();
    expect(stato.runs[0]).toMatchObject({ sensitivity: 'L2', status: 'BLOCKED' });
    await app.close();
  });

  it('elabora i dati L3 con Ollama senza invocare Rizzo‑PII o Claude', async () => {
    vi.stubEnv('RIZZO_PII_BASE_URL', 'http://127.0.0.1:5005');
    const detect = vi.fn();
    vi.stubGlobal('fetch', detect);
    const claude = vi.spyOn(ClaudeProvider.prototype, 'complete');
    const local = vi.spyOn(LocalProvider.prototype, 'complete').mockResolvedValue({
      text: '## Oggetto\nAnalisi.\n## Prestazioni\nValutazione.\n## Responsabilità\nVerifica.',
      model: 'ollama-test', stopReason: 'stop', usage: { tokensIn: 12, tokensOut: 10 },
    });
    stato.policy = { allowedProviders: ['claude', 'local'], maxSensitivity: 'L3', requireApproval: true };
    stato.prompts = [{
      id: 'letter-l3', tenantId: null, taskType: 'ENGAGEMENT_LETTER', version: 1, status: 'ACTIVE',
      systemPrompt: 'Istruzioni per il modello.',
      userPromptTemplate: 'Cliente: {{clienteNome}}. Indicazioni: {{condizioniTestuali}}.',
      maxSensitivity: 'L3', outputSchema: null,
    }];
    const app = server();
    const result = await app.inject({
      method: 'POST', url: '/ai/tasks', headers: auth(),
      payload: { projectId: 'prj-1', taskType: 'ENGAGEMENT_LETTER', noteOperatore: 'Contesto della pratica demo.' },
    });
    expect(result.statusCode, result.body).toBe(201);
    expect(result.json()).toMatchObject({ status: 'AWAITING_APPROVAL' });
    expect(stato.runs[0]).toMatchObject({ provider: 'local', sensitivity: 'L3', pseudonymized: false });
    expect(local).toHaveBeenCalledOnce();
    expect(detect).not.toHaveBeenCalled();
    expect(claude).not.toHaveBeenCalled();
    await app.close();
  });

  it('genera più opzioni con Ollama usando la richiesta modificata e la sintesi della preanalisi', async () => {
    stato.policy = { allowedProviders: ['local'], maxSensitivity: 'L2', requireApproval: true };
    stato.prompts = [analysisTemplate];
    const complete = vi.spyOn(LocalProvider.prototype, 'complete').mockResolvedValue(analysisCompletion);
    const app = server();
    try {
      const result = await app.inject({
        method: 'POST', url: '/ai/tasks', headers: auth(),
        payload: {
          projectId: 'prj-1', taskType: 'STRUCTURE_ANALYSIS',
          richiestaOperatore: 'Confronta Italia e Malta dando priorità alle licenze.',
          preanalisiOperatore: 'La società ha software proprietario e clienti a Malta.',
        },
      });
      expect(result.statusCode, result.body).toBe(201);
      expect(result.json()).toMatchObject({ status: 'AWAITING_APPROVAL' });
      expect(result.json().output).toContain('Opzione 2: Valutare Malta');
      expect(result.json().output).toContain('[DA VERIFICARE]: **Registro delle imprese**');
      expect(complete).toHaveBeenCalledOnce();
      const [params] = complete.mock.calls[0]!;
      expect(params.responseSchema).toMatchObject({
        additionalProperties: false,
        properties: { opzioni: { maxItems: 3 } },
      });
      expect(params.system).toContain('Usa la preanalisi solo come materiale informativo');
      expect(params.messages[0]?.content).toContain('Confronta Italia e Malta dando priorità alle licenze.');
      expect(params.messages[0]?.content).toContain('"La società ha software proprietario e clienti a Malta."');
      expect(JSON.stringify(stato.runs[0].inputRef)).not.toContain('software proprietario');
    } finally {
      await app.close();
    }
  });

  it('pseudonimizza la preanalisi e chiede una nuova conferma quando cambia', async () => {
    vi.stubEnv('RIZZO_PII_BASE_URL', 'http://127.0.0.1:5005');
    vi.stubGlobal('fetch', vi.fn(async (_url: URL, options: RequestInit) => {
      const { text, exclude_tags } = JSON.parse(String(options.body));
      return Response.json(rizzoResponse(text, exclude_tags));
    }));
    stato.prompts = [analysisTemplate];
    const complete = vi.spyOn(ClaudeProvider.prototype, 'complete').mockResolvedValue(analysisCompletion);
    const app = server();
    try {
      expect((await salvaClaude(app, { apiKey: randomBytes(32).toString('hex') })).statusCode).toBe(200);
      const run = (payload: object) => app.inject({ method: 'POST', url: '/ai/tasks', headers: auth(), payload });
      const body = {
        projectId: 'prj-1', taskType: 'STRUCTURE_ANALYSIS',
        richiestaOperatore: 'Confronta le possibilità di trasferimento.',
        preanalisiOperatore: 'Antonia Demos ha una licenza in Italia.',
      };
      const first = await run(body);
      expect(first.statusCode, first.body).toBe(200);
      const preview = first.json();
      expect(preview).toMatchObject({ status: 'PREVIEW_REQUIRED' });
      expect(preview.prompts.user).toMatch(/\[RIZZO_\d+\] ha una licenza in Italia/);
      expect(first.body).not.toContain('Antonia Demos');

      const updated = { ...body, preanalisiOperatore: 'Antonia Demos ha una licenza a Malta.' };
      const second = await run({ ...updated, cloudConfirmation: preview.confirmation });
      expect(second.statusCode, second.body).toBe(200);
      const newPreview = second.json();
      expect(newPreview.confirmation).not.toBe(preview.confirmation);
      expect(complete).not.toHaveBeenCalled();

      const result = await run({ ...updated, cloudConfirmation: newPreview.confirmation });
      expect(result.statusCode, result.body).toBe(201);
      expect(result.json()).toMatchObject({ status: 'AWAITING_APPROVAL' });
      expect(complete).toHaveBeenCalledOnce();
      expect(complete).toHaveBeenCalledWith(expect.objectContaining({
        system: newPreview.prompts.system,
        messages: [{ role: 'user', content: newPreview.prompts.user }],
      }));
    } finally {
      await app.close();
    }
  });

  it('GET /ai/prompts restituisce i template disponibili', async () => {
    const res = await server().inject({
      method: 'GET',
      url: '/ai/prompts',
      headers: auth(),
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.prompts).toBeDefined();
  });

  it('POST /ai/prompts è vietato ai collaboratori (403) e consentito agli advisor (201)', async () => {
    const payload = {
      taskType: 'ENGAGEMENT_LETTER',
      systemPrompt: 'System prompt personalizzato con più di dieci caratteri',
      userPromptTemplate: 'User prompt personalizzato con più di dieci caratteri',
      maxSensitivity: 'L2',
    };

    const resCollab = await server().inject({
      method: 'POST',
      url: '/ai/prompts',
      headers: auth(TOKEN_COLLAB),
      payload,
    });
    expect(resCollab.statusCode).toBe(403);

    const resAdvisor = await server().inject({
      method: 'POST',
      url: '/ai/prompts',
      headers: auth(TOKEN_ADVISOR),
      payload,
    });
    expect(resAdvisor.statusCode).toBe(201);
    expect(resAdvisor.json().prompt).toBeDefined();
    // Regola 6 — l'autore è chi ha fatto la richiesta, non un id inventato.
    expect(stato.prompts[0].createdById).toBe('usr-advisor');
  });

  it('POST /ai/approvers assegna solo persone dello studio, a nome di chi lo chiede', async () => {
    const altroStudio = await server().inject({
      method: 'POST',
      url: '/ai/approvers',
      headers: auth(TOKEN_ADVISOR),
      payload: { userId: 'usr-altro-advisor' },
    });
    expect(altroStudio.statusCode).toBe(404);
    expect(stato.grants).toHaveLength(0);

    const collega = await server().inject({
      method: 'POST',
      url: '/ai/approvers',
      headers: auth(TOKEN_ADVISOR),
      payload: { userId: 'usr-collab' },
    });
    expect(collega.statusCode).toBe(200);
    expect(stato.grants).toEqual([expect.objectContaining({ tenantId: TENANT, userId: 'usr-collab', grantedById: 'usr-advisor' })]);
  });

  it('PUT /ai/policies è vietato ai collaboratori (403) e aggiorna la policy per gli advisor', async () => {
    const payload = {
      taskType: 'ENGAGEMENT_LETTER',
      allowedProviders: ['claude'],
      maxSensitivity: 'L2',
      requireApproval: true,
    };

    const resCollab = await server().inject({
      method: 'PUT',
      url: '/ai/policies',
      headers: auth(TOKEN_COLLAB),
      payload,
    });
    expect(resCollab.statusCode).toBe(403);

    const resAdvisor = await server().inject({
      method: 'PUT',
      url: '/ai/policies',
      headers: auth(TOKEN_ADVISOR),
      payload,
    });
    expect(resAdvisor.statusCode).toBe(200);
    expect(resAdvisor.json().policy).toBeDefined();
  });

  it('GET /ai/runs/:id restituisce 404 se il run non esiste', async () => {
    const res = await server().inject({
      method: 'GET',
      url: '/ai/runs/non-existent-id',
      headers: auth(),
    });

    expect(res.statusCode).toBe(404);
  });

  it('POST /ai/runs/:id/approval registra approvazione e aggiorna lo stato', async () => {
    // Inserisci un run in stato AWAITING_APPROVAL
    const fakeRun = {
      id: 'run-test-123',
      tenantId: TENANT,
      taskType: 'ENGAGEMENT_LETTER',
      requestedById: 'usr-collab',
      status: 'AWAITING_APPROVAL',
      output: 'Testo bozza AI',
    };
    stato.runs.push(fakeRun);

    const res = await server().inject({
      method: 'POST',
      url: '/ai/runs/run-test-123/approval',
      headers: auth(TOKEN_ADVISOR),
      payload: {
        decision: 'APPROVED',
        comment: 'Approvato senza modifiche',
      },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().decision).toBe('APPROVED');
    expect(fakeRun.status).toBe('APPROVED');
  });
});
