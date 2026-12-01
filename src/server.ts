// Server HTTP — §15, sottoinsieme minimo per il quick start end-to-end.
// Costruito su InMemoryApp per default: nessun database necessario per provarlo.
// Vedi README per come collegare invece l'adapter Prisma reale.

import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import type { AppPort } from './services/appPort.js';
import { ProceduraIncompletaError } from './services/esecuzione.js';
import {
  ClienteNonTrovatoError,
  ProgettoNonTrovatoError,
  PreventivoNonTrovatoError,
  ModuloNonTrovatoError,
  TransizioneNonValidaError,
  DipendenzaCiclicaError,
} from './adapters/appErrors.js';

import { signJwt, verifyJwt } from './util/jwt.js';
import { apriStreamSse } from './services/notificheService.js';
// Il tetto dei nomi file: la rotta `/uploads/:filename` lo usa in lettura, il router lo usa
// come `maxParamLength`. Un valore solo, così le due metà non possono divergere.
import { LUNGHEZZA_MASSIMA_NOME } from './services/storageService.js';
// §14 — non `new PrismaClient()`: questo client impone il tenant corrente a ogni query,
// altrimenti le policy RLS non vedono nessun contesto e non restituiscono nulla.
import { prisma, attivaContestoTenant } from './util/prismaClient.js';
import { getRedisClient } from './util/redis.js';
import {
  clienteIdDalJwt,
  ruoloValido,
  rottaConsentitaAlCliente,
  type Ruolo,
} from './util/authorization.js';
// Mappa rotta → chiave modulo per l'enforcement della Matrice Permessi (RBAC).
import { moduloDellaRotta, rottaVietataAllEsterno } from './util/rbacModuli.js';
import { livelloModuloUtente } from './util/permessiModulo.js';

// Helper condivisi (costanti di sessione, audit, recapiti, IP reale): estratti in
// src/util/serverHelpers.ts dallo split dei monoliti — stesse identiche implementazioni.
import {
  TENANT_DEFAULT,
  DURATA_SESSIONE_OPERATORE_MINUTI,
  DURATA_SESSIONE_CLIENTE_MINUTI,
  SOGLIA_RINNOVO,
} from './util/serverHelpers.js';
// Rotte auth (split dei monoliti): la registrazione avviene dentro il wrapper
// register di buildServer, nello stesso punto di prima.
import { registraRotteAuth } from './routes/auth.js';
// Rotte tenant e admin (split dei monoliti): la registrazione avviene dentro il
// wrapper register di buildServer, nello stesso punto di prima.
import { registraRotteTenant } from './routes/tenant.js';
// Rotte catalogo e anagrafica clienti (split dei monoliti): la registrazione
// avviene dentro il wrapper register di buildServer, negli stessi punti di prima.
import { registraRotteCatalogo } from './routes/catalogo.js';
import { registraRotteClienti } from './routes/clienti.js';
// Rotte progetti ed esecuzione (split dei monoliti): la registrazione avviene
// dentro il wrapper register di buildServer, nello stesso punto di prima.
import { registraRotteProgetti } from './routes/progetti.js';
import { registraRotteCanaleProtetto } from './routes/canaleProtetto.js';
// Rotte contabilità (split dei monoliti): la registrazione avviene dentro il
// wrapper register di buildServer, nello stesso punto di prima.
import { registraRotteContabilita } from './routes/contabilita.js';
// Rotte documenti (split dei monoliti): la registrazione avviene dentro il
// wrapper register di buildServer, nello stesso punto di prima.
import { registraRotteDocumenti } from './routes/documenti.js';
// Split di documenti.ts (regola 8, settembre 2026): la sottoscrizione lato studio,
// le nuove versioni e le richieste di modifica stanno qui, il fascicolo resta in documenti.ts.
import { registraRotteDocumentiFirmaStudio } from './routes/documentiFirmaStudio.js';
// Archivio documentale dello studio (§37): albero Cliente → Progetto in sola
// lettura, file a parte perché routes/documenti.ts è già oltre le 1000 righe.
import { registraRotteArchivioDocumenti } from './routes/archivioDocumenti.js';
// §40 — Collocazione di un documento nell'archivio: collegarlo al progetto e alla
// micro-voce, e l'elenco di quelli rimasti senza cartella. Sposta le carte, quindi
// sta fuori dall'archivio in sola lettura.
import { registraRotteCollegamentoDocumenti } from './routes/collegamentoDocumenti.js';
// §41 — Cartella dei modelli dello studio: le quattro rotte `/documenti-template` (spostate
// da routes/documenti.ts, che era oltre le 1000 righe) più lo stato di revisione,
// l'archiviazione a database e l'adozione dei modelli di serie.
import { registraRotteModelliDocumento } from './routes/modelliDocumento.js';
import { registraRotteFornitori } from './routes/fornitori.js';
import { registraRotteLiquidazioneIva } from './routes/liquidazioneIva.js';
import { registraRotteNoteBeta } from './routes/noteBeta.js';
import { registraRottePassaggiMicrovoce } from './routes/passaggiMicrovoce.js';
import { registraRotteSolleciti } from './routes/solleciti.js';
import { registraRotteFascicoloFiscale } from './routes/fascicoloFiscale.js';
import { registraRotteKyc } from './routes/kyc.js';
import { registraRotteCompliance } from './routes/compliance.js';
// Credenziali dei servizi esterni dello studio (visura, screening PEP, marca temporale TSA):
// le inserisce il responsabile dalle Impostazioni, restano per-tenant e mascherate in lettura.
import { registraRotteServiziEsterni } from './routes/serviziEsterni.js';
// Rotte portale cliente (split dei monoliti): la registrazione avviene dentro
// il wrapper register di buildServer, nello stesso punto di prima.
import { registraRottePortale } from './routes/portale.js';
import { registraRottePortaleRiepilogo } from './routes/portaleRiepilogo.js';
// Rotte firma FEA+OTP (split dei monoliti): la registrazione avviene dentro il
// wrapper register di buildServer, nello stesso punto di prima.
import { registraRotteFirma } from './routes/firma.js';
// Rotte notifiche (split dei monoliti): la registrazione avviene dentro il
// wrapper register di buildServer, nello stesso punto di prima.
import { registraRotteNotifiche } from './routes/notifiche.js';
// L'aiuto in-app: le schede di `docs/manuale/` servite all'app (JSON, mai HTML —
// vedi l'intestazione di src/routes/manuale.ts).
import { registraRotteManuale } from './routes/manuale.js';
// Rotte webhook comunicazioni (split dei monoliti): la registrazione avviene
// dentro il wrapper register di buildServer, nello stesso punto di prima.
import { registraRotteWebhooks } from './routes/webhooks.js';
// Invio email/WhatsApp e lettura della posta in arrivo, con le credenziali dello
// studio lette dal database: prima le faceva il browser chiamando le funzioni
// serverless con la password SMTP presa da localStorage.
import { registraRotteComunicazioni } from './routes/comunicazioni.js';
import { registraRottePosta } from './routes/posta.js';
import { registraRottePostaConfigurazione } from './routes/postaConfigurazione.js';
// Il link che collega la chat di un cliente alla sua pratica. Registrato dentro il
// wrapper register di buildServer, accanto alle rotte progetti: richiede un JWT.
import { registraRotteCollegamentoChat } from './routes/collegamentoChat.js';
// Il calendario: la griglia del mese, i promemoria, e le scadenze derivate (rate, KYC, fine
// progetto, contratti). Fuori da ROTTE_MODULO di proposito — non c'è un permesso «calendario», la
// visibilità si eredita dalla sorgente di ogni evento (§1ter.3). Vedi src/routes/calendario.ts.
import { registraRotteCalendario } from './routes/calendario.js';
import { registraSwagger } from './plugins/swagger.js';
// Voce 6.2 — error tracking. No-op senza SENTRY_DSN: attivarlo è una variabile d'ambiente.
import { registraSentry } from './plugins/sentry.js';
// AI Layer (Fasi 0–1): Gateway, AiRun, Prompts, Approvals e Routing Policy
import { registraRotteAi } from './modules/ai/ai.routes.js';

const isTestEnv = process.env.NODE_ENV === 'test';
const isProdEnv = process.env.NODE_ENV === 'production';

export function ottieniConfigurazioneLogger() {
  if (isTestEnv && !process.env.TEST_LOG) {
    return false;
  }
  return {
    level: process.env.LOG_LEVEL || (isProdEnv ? 'info' : 'debug'),
    redact: [
      'req.headers.authorization',
      'req.headers.cookie',
      'req.headers["x-bluman-token"]',
      '*.password',
      '*.passwordHash',
      '*.token',
      '*.jwt',
      '*.codiceOtp',
      '*.waAccessToken',
      '*.smtpPass',
      '*.apiKey',
      '*.secret',
    ],
    serializers: {
      req(req: any) {
        return {
          id: req.id,
          method: req.method,
          url: req.url,
          path: req.routeOptions?.url || req.routerPath,
          ip: req.ip,
          tenantId: req.tenantId,
          userId: req.userId,
          ruolo: req.ruolo,
        };
      },
    },
  };
}

export function buildServer(app: AppPort): FastifyInstance {
  const server = Fastify({
    logger: ottieniConfigurazioneLogger() as any,
    // Dietro il proxy di Railway (NODE_ENV=production) `req.ip` senza questa opzione è
    // l'indirizzo interno del load balancer, che cambia da connessione a connessione.
    // @fastify/rate-limit tiene i contatori per-IP usando proprio `req.ip`: con IP
    // sempre diversi il contatore non si accumula mai e il limite è di fatto disattivato
    // (verificato in produzione: 401 anche al 6° tentativo di login). Fidandosi del proxy,
    // Fastify risolve `req.ip` dal primo salto di `x-forwarded-for`, cioè il client reale.
    trustProxy: process.env.NODE_ENV === 'production',
    // §21 — il default di Fastify è 1 MiB: ogni corpo più grande viene rifiutato con 413
    // PRIMA di raggiungere la rotta (vale anche per il parser JSON personalizzato qui
    // sotto, che eredita il limite dell'istanza). Gli upload dei documenti viaggiano come
    // JSON con il file in base64: un allegato di 1 MB diventa ~1,4 MB di corpo e veniva
    // respinto — il frontend incassava il 413 senza dirlo e il documento risultava
    // «collegato» senza nessun file dietro. Il tetto dello scanner (§28) è 30 MB di file,
    // che in base64 diventano ~40 MB di corpo: 45 MiB lascia margine per l'involucro
    // JSON restando la scansione il vero limite ai file.
    bodyLimit: 45 * 1024 * 1024,
    // I nomi dei file caricati sono `<tenantId>_<timestamp>_<nomeOriginale>`: 51 caratteri
    // di prefisso, più il nome d'origine. Il default di Fastify per un parametro di rotta è
    // 100, quindi `/uploads/:filename` rispondeva **414 URI Too Long** a ogni nome più lungo
    // — prima ancora di arrivare alla rotta. Il documento restava scritto su disco e
    // irraggiungibile: «lettera-d-incarico-professionale-engagement-letter.pdf», 51
    // caratteri di nome, bastava a superare il tetto.
    //
    // Qui vale lo stesso limite di `nomeFileValido`, che è il vero guardiano della lettura:
    // ogni nome che l'applicazione scrive è anche un nome che l'applicazione sa servire.
    // Dentro `routerOptions` e non come opzione di primo livello: da Fastify 5 la seconda
    // è deprecata e stampa un avviso a ogni avvio.
    routerOptions: { maxParamLength: LUNGHEZZA_MASSIMA_NOME },
  });

  // Supporta body vuoti con Content-Type: application/json (es. richieste DELETE, POST senza payload)
  server.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
    // `parseAs: 'string'` garantisce a runtime una stringa, ma la firma di Fastify resta
    // `string | Buffer`: la normalizziamo invece di forzarla con un cast, così il parser
    // regge anche se un domani il body arrivasse come Buffer.
    const testo = typeof body === 'string' ? body : body.toString('utf8');
    if (!testo || testo.trim() === '') {
      done(null, {});
      return;
    }
    try {
      const json = JSON.parse(testo);
      done(null, json);
    } catch (err: any) {
      err.statusCode = 400;
      done(err, undefined);
    }
  });

  /**
   * §23 — le sole rotte raggiungibili senza un token valido. Tutto il resto risponde 401.
   *
   * Fino a questa modifica l'elenco era implicitamente "tutte": l'hook `onRequest`
   * ricavava il tenant dal token quando c'era, e senza token proseguiva col tenant di
   * default. Siccome tutti i dati di produzione stanno in quel tenant, `GET /clienti`
   * su un URL pubblico restituiva anagrafiche complete — P.IVA, codice fiscale, IBAN —
   * a chiunque, e le POST erano altrettanto aperte. RLS non difende da questo: la
   * richiesta porta un tenant legittimo, e le policy restituiscono giustamente le sue
   * righe. L'isolamento fra studi e l'autenticazione sono due controlli distinti.
   *
   * La chiave è il pattern di rotta (`/uploads/:filename`), non l'URL della richiesta:
   * confrontare l'URL grezzo lascerebbe passare varianti con query string o
   * codifiche diverse.
   */
  const ROTTE_PUBBLICHE = new Set<string>([
    'GET /health',
    // Sono le rotte che emettono un token: per definizione non possono richiederne uno.
    'POST /auth/login',
    'POST /auth/magic-login',
    'POST /auth/client-login',
    'POST /auth/totp/verifica',
    // Chiamate da Meta, Telegram e SdI, che non possono portare un nostro JWT. Si
    // autenticano col proprio meccanismo: l'handshake `hub.verify_token` di Meta e la firma
    // `X-Hub-Signature-256` verificata con l'App Secret **dello studio** (WhatsApp), il
    // segreto del bot (Telegram) e il secret condiviso WEBHOOK_SECRET_SDI confrontato
    // col timing-safe comparison nel handler (SdI).
    //
    // Il path WhatsApp porta lo slug dello studio: la chiave è il **pattern** di rotta, quindi
    // va scritta col parametro `:slug` e non con un valore. Elencare il path senza slug lasciava
    // la rotta fuori da questo insieme e l'hook rispondeva 401 prima ancora di arrivare al
    // gestore: Meta avrebbe ricevuto un rifiuto per ogni messaggio, e nessun test sui soli
    // gestori se ne sarebbe accorto — la scoperta è arrivata da un test che monta il server
    // intero. Se un giorno il path cambia forma, questo elenco va cambiato con lui.
    'GET /webhooks/communications/whatsapp/:slug',
    'POST /webhooks/communications/whatsapp/:slug',
    'POST /webhooks/communications/telegram',
    'POST /webhooks/sdi',
    // Qui "pubblica" significa "il guard non la controlla, la controlla il handler": i file
    // finiscono in `<img src>` e in link diretti, che non possono inviare l'header
    // Authorization. Il handler pretende il Bearer *oppure* la firma HMAC in query string
    // (`?firma=&scad=`), che il guard non saprebbe leggere. Senza una delle due: 401.
    'GET /uploads/:filename',
  ]);

  const ROTTE_PRIMO_ACCESSO = new Set(['GET /auth/me', 'POST /auth/change-password']);

  // §3.1 — CORS con whitelist esplicita: `origin: true` rifletteva qualunque Origin,
  // quindi qualsiasi sito poteva chiamare l'API dal browser di un operatore loggato.
  // Le origini ammesse si elencano in CORS_ORIGINS (separate da virgola; una voce che
  // inizia con `*.` fa suffix-match sull'hostname, utile per i deploy Vercel).
  //
  // Un elenco **dichiarato** vince sui default, non ci si somma. Prima non era così: i default
  // erano sempre fusi con CORS_ORIGINS, quindi un'installazione che elencava le sue origini non
  // riusciva a togliere né localhost né `*.vercel.app` — e quest'ultimo non è «i nostri deploy
  // Vercel», è **qualunque** sito ospitato da Vercel, che chiunque può creare. Ora il `.env` è
  // l'unica parola quando parla; i default restano per chi non ha ancora configurato niente
  // (sviluppo, ambiente di prove) e non possono riaprire una whitelist già ristretta.
  const originiDaEnv = (process.env.CORS_ORIGINS || '')
    .split(',')
    .map(v => v.trim())
    .filter(Boolean);
  const DEFAULT_ORIGINS = [
    'http://localhost:5173',
    'http://127.0.0.1:5173',
    'http://localhost:4173',
    'http://127.0.0.1:4173',
    'https://bluman.vercel.app',
    '*.vercel.app',
  ];
  const originiConsentite = Array.from(new Set(originiDaEnv.length > 0 ? originiDaEnv : DEFAULT_ORIGINS));

  function origineInWhitelist(origine: string): boolean {
    return originiConsentite.some(voce => {
      if (voce.startsWith('*.')) {
        try {
          return new URL(origine).hostname.endsWith(voce.slice(1));
        } catch {
          return false;
        }
      }
      return origine === voce;
    });
  }

  server.register(cors, {
    origin: (origine: string | undefined, callback) => {
      // Senza header Origin non è una chiamata cross-origin del browser (curl,
      // server-to-server, app mobile): passa. Idem l'origine letterale 'null'
      // (client che non dichiarano un'origine, es. alcuni tool HTTP).
      if (!origine || origine === 'null') return callback(null, true);
      if (origineInWhitelist(origine)) return callback(null, true);
      console.warn(`CORS bloccata per origine non in whitelist: ${origine}`);
      return callback(new Error(`Origine non consentita dalla CORS policy: ${origine}`), false);
    },
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'x-tenant-id', 'Accept', 'Origin', 'X-Requested-With'],
    credentials: true,
    strictPreflight: false,
  });

  // Header di sicurezza su OGNI risposta, anche dove non c'è nginx a metterli. Il deploy
  // self-hosted li riceve da `nginx/bluman_app.inc`, ma su Railway il container è esposto
  // direttamente: senza helmet nessuna risposta API portava X-Content-Type-Options,
  // X-Frame-Options o una CSP. La CSP qui è la stessa della rotta uploads (`default-src
  // 'none'`): un'API che serve JSON non ha legittimità di caricare risorse. Swagger UI
  // (/docs) ha il suo cocktail di header: non si tocca. Come `cors`, si registra senza
  // await: buildServer è sincrono e il wrapper qui sotto attende i plugin prima delle rotte.
  server.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'none'"],
      },
    },
    // I download da `/uploads` espongono il proprio Content-Disposition/CSP nel handler:
    // helmet non li deve sovrascrivere con una policy diversa.
    enableCSPNonces: false,
  });

  // Fase 1 — da qui in poi (rate-limit, error handler, hook di autenticazione e
  // tutte le rotte) vive dentro un plugin registrato sulla root. Il motivo è
  // @fastify/rate-limit: applica i limiti con un hook `onRoute`, che vede solo le
  // rotte registrate DOPO il suo caricamento. In un buildServer sincrono le rotte
  // esisterebbero già quando il plugin viene caricato (al primo ready) e
  // resterebbero tutte senza protezione. Dentro il plugin, invece,
  // `await server.register(rateLimit, ...)` carica il limiter prima che le rotte
  // vengano definite, e sia il limite globale sia quelli per-route si agganciano.
  // Il parametro `server` ombra volutamente l'istanza esterna: tutto il codice che
  // segue registra sul contesto del plugin senza dover essere riscritto.
  // La condizione sul rate-limit va letta QUI, nella parte sincrona di buildServer:
  // il corpo del plugin viene eseguito solo al primo ready(), quando NODE_ENV
  // potrebbe essere già cambiato (i test lo ripristinano dopo la costruzione).
  //
  // La seconda condizione è per l'ambiente E2E, ed è un'eccezione **dichiarata** della stessa forma
  // di PERMETTI_ENDPOINT_LOCALI (src/util/networkPolicy.ts): vale solo in development, quindi in
  // produzione la variabile non ha effetto alcuno. Serve perché il backend E2E deve girare in
  // development — l'SMTP di prova è un endpoint locale, e la policy di rete lo ammette solo lì — ma
  // in development il limitatore è acceso, e le rotte che verificano credenziali ammettono **5
  // richieste al minuto** (src/routes/auth.ts). La suite e2e ne fa più di cinque in un minuto appena
  // i flussi sono veloci, e il risultato era una suite che passava o falliva a seconda di quanto ci
  // mettevano i flussi precedenti: il 06/10/2026 il flusso del portale è morto in 556 ms con un 429
  // mentre un'ora prima, con gli stessi test, era passato. Le protezioni anti brute-force restano
  // verificate dai test unitari, che è il posto giusto: qui non si sta provando il limitatore, si
  // sta provando l'applicazione.
  const ambienteE2E = process.env.NODE_ENV === 'development' && process.env.E2E_SENZA_RATE_LIMIT === '1';
  const abilitaRateLimit = process.env.NODE_ENV !== 'test' && !ambienteE2E;
  server.register(async (server) => {
  // Fase 1 — rate limiting. Protezione contro brute-force sulle tre rotte che
  // verificano credenziali (/auth/login, /auth/magic-login, /auth/client-login:
  // config per-route dedicata, più stretta) e contro abusi generici (limite globale).
  // Onestà sui limiti: lo store è in-memory per istanza. Railway oggi serve una
  // sola replica, quindi il limite è effettivo; con più repliche ogni istanza
  // conterebbe per sé e il limite reale sarebbe max × repliche — in quel caso
  // va collegato uno store condiviso (es. Redis).
  // In NODE_ENV=test il plugin non viene registrato: la suite esegue centinaia
  // di inject dalla stessa 'IP' e il limite falserebbe i test.
  if (abilitaRateLimit) {
    const redisClient = getRedisClient();
    await server.register(rateLimit, {
      global: true,
      max: 300,
      timeWindow: '1 minute',
      ...(redisClient ? { redis: redisClient } : {}),
      // I probe dell'orchestratore su /health non devono mai consumare budget.
      allowList: (req) => req.url === '/health',
      errorResponseBuilder: (_req, context) => {
        const messaggio = `Troppe richieste. Riprova tra ${Math.ceil(Number(context.ttl) / 1000)} secondi.`;
        // Deve essere un Error con statusCode: il plugin lo lancia nell'hook e il
        // setErrorHandler lo riemette col suo codice (429, o 403 in caso di ban).
        return Object.assign(new Error(messaggio), { statusCode: context.statusCode, errore: messaggio });
      },
    });
  }

  server.setErrorHandler((err: any, req, reply) => {
    if (
      err instanceof ClienteNonTrovatoError ||
      err instanceof ProgettoNonTrovatoError ||
      err instanceof PreventivoNonTrovatoError ||
      err instanceof ModuloNonTrovatoError
    ) {
      return reply.code(404).send({ errore: err.message });
    }
    if (err instanceof TransizioneNonValidaError || err instanceof ProceduraIncompletaError) {
      return reply.code(409).send({ errore: err.message });
    }
    // §7ter — ciclo nelle dipendenze: la modifica chiesta non è valida, è lo
    // stesso 400 che dà la rotta PUT quando lo rileva prima della transazione.
    // Qui arriva il lancio dalla porta applicativa (script, uso programmatico).
    if (err instanceof DipendenzaCiclicaError) {
      return reply.code(400).send({ errore: `Ciclo nelle dipendenze (§7ter): ${err.message}` });
    }
    // Errori che nascono già con un codice HTTP (il 429 di @fastify/rate-limit,
    // i 4xx standard di Fastify): il codice va rispettato, non sepolto in un 500.
    if (typeof err?.statusCode === 'number' && err.statusCode >= 400 && err.statusCode < 500) {
      return reply.code(err.statusCode).send({ errore: err.errore || err.message });
    }
    // Il 500 non mostra al client il messaggio interno: gli errori di Prisma e delle
    // dipendenze portano dettagli dello schema e delle query («Invalid `prisma.user.update()`
    // invocation…»), che fuori dall'infrastruttura sono solo informazioni regalate. Il
    // dettaglio resta nel log, dove lo si può davvero usare.
    req.log.error({ err }, 'Errore interno non gestito');
    if (isProdEnv) {
      return reply.code(500).send({ errore: 'Errore interno del server. Riprova tra poco.' });
    }
    return reply.code(500).send({ errore: err instanceof Error ? err.message : 'Errore interno' });
  });

  server.setNotFoundHandler((req, reply) => {
    console.warn(`[404 NOT FOUND] ${req.method} ${req.url} (ip: ${req.ip}, auth: ${Boolean(req.headers.authorization)})`);
    return reply.code(404).send({ message: `Route ${req.method}:${req.url} not found`, error: 'Not Found', statusCode: 404 });
  });

  // ─── OPENAPI & SWAGGER UI (§6.2) ───────────────────────────────────
  await registraSwagger(server);
  await registraSentry(server);

  // §23 — la protezione brute-force sugli endpoint che verificano credenziali è
  // demandata a @fastify/rate-limit (config per-route: 5 richieste/min per IP,
  // registrata sopra insieme al limite globale). Un solo meccanismo, header
  // Retry-After corretti, e il passaggio a store condiviso (Redis) per più
  // repliche diventa una riga di configurazione invece di codice ad hoc.

  // ─── MULTI-TENANT CONTEXT MIDDLEWARE (§14, §23) ───────────────────
  server.addHook('onRequest', async (req, reply) => {
    let tenantId = TENANT_DEFAULT; // Default Studio Tenant
    let ruolo: Ruolo | undefined;
    let autenticato = false;
    let primoAccesso = false;
    let payload = null as ReturnType<typeof verifyJwt>;
    const authHeader = req.headers.authorization;
    let token = authHeader && authHeader.startsWith('Bearer ') ? authHeader.split(' ')[1] : undefined;

    // Per la documentazione Swagger UI (/docs) permettiamo anche l'autenticazione tramite query string ?token=
    const patternRotta = req.routeOptions?.url;
    const urlSenzaQuery = (req.url || '').split('?')[0] || '';
    const isDocsRoute = (patternRotta?.startsWith('/docs') || urlSenzaQuery.startsWith('/docs')) ?? false;
    if (!token && isDocsRoute) {
      try {
        const parsedUrl = new URL(req.url, 'http://localhost');
        token = parsedUrl.searchParams.get('token') || undefined;
      } catch {
        // query non standard
      }
    }

    if (token) {
      const verificato = verifyJwt(token);
      // §6.1 — un pre-token della fase 2FA (`scopo: 'pre_totp'`) NON è una sessione: vale solo per
      // completare lo step TOTP su /auth/totp/verifica. Rifiutarlo qui chiude il bypass del secondo
      // fattore (chi ha solo la password non deve poter usare il pre-token come token pieno).
      if (verificato && verificato.scopo === 'pre_totp') {
        // trattato come non autenticato: cade nel 401 delle rotte protette.
      } else if (verificato && ruoloValido(verificato.ruolo) && Number.isInteger(verificato.sessionVersion)) {
        payload = verificato;
        ruolo = verificato.ruolo;
        if (verificato.tenantId) tenantId = verificato.tenantId;

        // Un JWT firmato non basta per rinnovare o accedere: l'identità deve ancora esistere,
        // essere attiva (o invitata nei flussi staff) e avere la stessa versione di sessione.
        try {
          if (ruolo === 'cliente') {
            const clienteId = clienteIdDalJwt(verificato);
            if (clienteId) {
              attivaContestoTenant({ tenantId, ruolo });
              const cliente = await prisma.cliente.findFirst({
                where: { id: clienteId, tenantId },
                select: { sessionVersion: true },
              });
              autenticato = Boolean(cliente && cliente.sessionVersion === verificato.sessionVersion);
            }
          } else {
            attivaContestoTenant({ tenantId, ruolo });
            const utente = await prisma.user.findFirst({
              where: { id: verificato.userId, ...(ruolo === 'super_admin' ? {} : { tenantId }) },
              select: { ruolo: true, stato: true, sessionVersion: true },
            });
            autenticato = Boolean(
              utente &&
              utente.ruolo === ruolo &&
              utente.stato !== 'disattivato' &&
              utente.sessionVersion === verificato.sessionVersion,
            );
            primoAccesso = autenticato && utente?.stato === 'invitato';
          }
        } catch (err) {
          // Verifica identità fail-closed: un DB irraggiungibile non trasforma un token
          // non verificabile in una sessione valida e non produce rinnovi.
          console.error('Verifica sessione JWT fallita:', err instanceof Error ? err.message : err);
          autenticato = false;
        }

        if (autenticato && !primoAccesso) {
          const durataMinuti =
            ruolo === 'cliente' ? DURATA_SESSIONE_CLIENTE_MINUTI : DURATA_SESSIONE_OPERATORE_MINUTI;
          const adesso = Math.floor(Date.now() / 1000);
          const rimanenti = (verificato.exp ?? 0) - adesso;
          if (rimanenti > 0 && rimanenti < durataMinuti * 60 * SOGLIA_RINNOVO) {
            const { exp: _scaduto, ...contenuto } = verificato;
            reply.header('X-Bluman-Token', signJwt(contenuto, durataMinuti));
            reply.header('Access-Control-Expose-Headers', 'X-Bluman-Token');
          }
        }
      }
    }

    const chiaveRotta = `${req.method} ${patternRotta ?? req.url}`;
    const rottaEsistente = patternRotta !== undefined;
    if (primoAccesso && req.method !== 'OPTIONS' && (rottaEsistente || isDocsRoute) && !ROTTE_PRIMO_ACCESSO.has(chiaveRotta)) {
      return reply.code(403).send({ errore: 'Cambia la password temporanea prima di accedere allo studio.' });
    }

    if (isDocsRoute) {
      if (process.env.NODE_ENV === 'production') {
        if (!autenticato) {
          return reply.code(401).send({ errore: 'Accesso alla documentazione API riservato agli operatori autenticati.' });
        }
        if (ruolo !== 'advisor' && ruolo !== 'super_admin') {
          return reply.code(403).send({ errore: 'Accesso alla documentazione API riservato ad advisor e super_admin.' });
        }
      }
      return;
    }

    if (req.method !== 'OPTIONS' && rottaEsistente && !autenticato && !ROTTE_PUBBLICHE.has(chiaveRotta)) {
      return reply.code(401).send({ errore: 'Non autenticato' });
    }
    if (
      req.method !== 'OPTIONS' &&
      rottaEsistente &&
      autenticato &&
      ruolo === 'cliente' &&
      !rottaConsentitaAlCliente(req.method, patternRotta)
    ) {
      return reply.code(403).send({ errore: 'Non autorizzato per il portale cliente.' });
    }
    // A2 — le rotte fuori matrice con dati AML, ciclo passivo, IVA e firme restano chiuse al
    // collaboratore esterno qualunque cosa dica la matrice (vedi `PREFISSI_VIETATI_ESTERNO`).
    if (req.method !== 'OPTIONS' && rottaEsistente && autenticato && ruolo === 'collaboratore_esterno' && rottaVietataAllEsterno(patternRotta)) {
      return reply.code(403).send({
        errore: 'Questa sezione non è accessibile ai collaboratori esterni dello studio.',
      });
    }

    // ─── RBAC: ENFORCEMENT DELLA MATRICE PERMESSI (PermessoModulo) ────
    // Fino a oggi la matrice era client-side only: Sidebar e App nascondevano
    // le pagine, ma l'API restava aperta a chiunque avesse un JWT valido — un
    // collaboratore con «invoices: denied» poteva emettere fatture con curl.
    // Semantica allineata al frontend (getUserPermission di rbac.ts):
    // - super_admin bypassa sempre; il cliente ha il suo guard qui sopra;
    // - se esiste una riga sulla matrice, quella comanda;
    // - se NON esiste una riga, si applica il DEFAULT PER RUOLO (stesso di
    //   `getUserPermission`, vedi `permessoDefaultPerRuolo`): l'advisor resta
    //   pieno, i collaboratori partono ristretti. Prima «nessuna riga» = accesso
    //   pieno lato API, e un collaboratore_esterno senza matrice configurata
    //   leggeva via API IBAN/CF/UBO di tutti i clienti (rilievo audit sicurezza).
    // - «denied» blocca tutto il modulo; «read» lascia le sole letture.
    // FAIL-CLOSED sull'errore di lettura della matrice: se il database non risponde si ricade sul
    // DEFAULT PER RUOLO (`permessoDefaultPerRuolo`), non si lascia passare. Fino al 09/10/2026 era
    // fail-OPEN, ed era una scelta argomentata — la sessione è verificata sullo stesso database un
    // attimo prima, quindi un errore di lettura non è un attacco. Ma l'effetto collaterale era che
    // **l'error-path era più permissivo del percorso normale**: con la matrice irraggiungibile, chi
    // non ha righe otteneva l'accesso pieno che il default per ruolo gli nega, cioè il rilievo di
    // sicurezza chiuso il 27/09 tornava vivo ogni volta che la lettura falliva. Il prezzo accettato
    // (deciso col titolare, voce 5) è che un guasto possa negare un accesso legittimo: si sbaglia dal
    // lato giusto, perché una porta chiusa per errore si vede e si riapre, una porta aperta per
    // errore non si vede.
    if (
      req.method !== 'OPTIONS' &&
      rottaEsistente &&
      autenticato &&
      ruolo !== 'super_admin' &&
      ruolo !== 'cliente' &&
      payload?.userId
    ) {
      const modulo = moduloDellaRotta(patternRotta);
      if (modulo) {
        const livello = await livelloModuloUtente(tenantId, payload.userId, ruolo, modulo);
        if (livello === 'denied' || (livello === 'read' && req.method !== 'GET' && req.method !== 'HEAD')) {
          return reply.code(403).send({
            errore: `Permesso insufficiente sul modulo '${modulo}' (livello: ${livello}).`,
          });
        }
      }
    }

    // §2bis — solo il super_admin può spostarsi tra tenant. Onorare questo header per
    // chiunque rendeva l'isolamento multi-tenant aggirabile con una riga di curl: per
    // tutti gli altri ruoli il tenant del token è vincolante.
    const tenantRichiesto = req.headers['x-tenant-id'];
    if (tenantRichiesto && ruolo === 'super_admin') {
      tenantId = tenantRichiesto as string;
    }
    req.tenantId = tenantId;
    req.ruolo = ruolo;
    req.user = payload;
    req.userId = payload?.userId;
    // §14 — da qui in poi ogni query di questa richiesta viaggia con il tenant impostato
    // come variabile di sessione, che è ciò su cui filtrano le policy RLS. Senza questa
    // riga il ruolo `bluman_app` non vedrebbe nessuna riga: il guasto è immediato, non
    // una fuga silenziosa.
    attivaContestoTenant({ tenantId, ruolo });
  });

  // Fase 1 — /health verifica anche che il database sia raggiungibile, non solo
  // che il processo Node sia vivo: se il DB è down l'istanza risponde 503 e
  // l'orchestratore (Railway) può riavviarla, invece di servire errori su ogni
  // rotta. Il ping ha un timeout corto per non trascinare la risposta.
  server.get('/health', async (_req, reply) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        prisma.$queryRaw`SELECT 1`,
        new Promise((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error('timeout ping DB')), 2500);
        }),
      ]);
      return { stato: 'ok', db: 'ok' };
    } catch {
      return reply.code(503).send({ stato: 'degradato', db: 'irraggiungibile' });
    } finally {
      clearTimeout(timer);
    }
  });

  // ─── AUTH ENDPOINTS & RBAC PERMISSIONS (§2bis, §23) ───────────────
  // Rotte estratte in src/routes/auth.ts (split dei monoliti): stessa identica
  // registrazione, sempre dentro questo wrapper.
  await registraRotteAuth(server);
  // ─── GIURISDIZIONI API (§8 Estensione) & ELENCO MODULI ────────────
  // Rotte estratte in src/routes/catalogo.ts, registrate in testa alla sezione catalogo.

  // ─── ARTICOLI & PRESTAZIONI API (§Prisma Persistenza Cloud) ───────
  // Rotte catalogo (articoli, upload, moduli-template) estratte in
  // src/routes/catalogo.ts: stessa registrazione, sempre dentro questo wrapper.
  await registraRotteCatalogo(server, app);

  // Le rotte GET /clienti/:id e POST /clienti/:id/magic-link vivono ora in
  // src/routes/clienti.ts, registrata più sotto nella sezione anagrafica.

  // ─── TENANT, TEAM & ADMIN (§2bis: impostazioni studio, team, super admin) ──
  // Rotte estratte in src/routes/tenant.ts (split dei monoliti): stessa identica
  // registrazione, sempre dentro questo wrapper.
  await registraRotteTenant(server);

  // ─── AIUTO IN-APP (docs/manuale/) ─────────────────────────────────
  // Dopo `registraRotteAuth`, che è l'hook che mette `req.ruolo` a disposizione:
  // il filtro per ruolo delle schede riservate legge da lì.
  await registraRotteManuale(server);

  // Audit Logs API (Isolato per Tenant): rotte GET/POST /audit-logs estratte in
  // src/routes/tenant.ts, registrate in coda alla sezione tenant.

  // ─── NOTIFICHE (Blocco 3) ─────────────────────────────────────────
  // Rotte notifiche (lista per destinatario, creazione, read-all) estratte in
  // src/routes/notifiche.ts: stessa registrazione, sempre dentro questo wrapper.
  await registraRotteNotifiche(server);

  // ─── STREAM SSE (Blocco 3) ────────────────────────────────────────
  // Server-Sent Events: il client apre lo stream con il proprio JWT (header
  // Authorization, per questo non usiamo EventSource lato browser ma fetch +
  // ReadableStream) e riceve un frame `event: notifica` per ogni evento del
  // suo tenant/identità. Ping ogni 25 s per tenere vivo il collegamento
  // attraverso i proxy (Railway in testa).
  server.get('/stream', async (req, reply) => {
    const tenantId = req.tenantId;
    const userId = req.userId;
    const isCliente = req.ruolo === 'cliente' || (userId || '').startsWith('client-');

    const requestOrigin = (req.headers.origin as string) || '';
    // Si riflette l'origine solo se è in whitelist. Prima il ramo di ripiego la rifletteva
    // comunque (`requestOrigin || 'https://bluman.vercel.app'`): chi non era in elenco riceveva
    // comunque l'`Access-Control-Allow-Origin` col proprio nome, cioè il contrario di quello che
    // la whitelist dice. Senza header il browser blocca la lettura; l'`Origin` assente (curl,
    // server-to-server) non è un browser e non ha bisogno di CORS.
    const allowOrigin = requestOrigin && origineInWhitelist(requestOrigin) ? requestOrigin : null;

    reply.hijack();
    reply.raw.setHeader('Content-Type', 'text/event-stream');
    reply.raw.setHeader('Cache-Control', 'no-cache, no-transform');
    reply.raw.setHeader('Connection', 'keep-alive');
    reply.raw.setHeader('X-Accel-Buffering', 'no');
    if (allowOrigin) {
      reply.raw.setHeader('Access-Control-Allow-Origin', allowOrigin);
      reply.raw.setHeader('Access-Control-Allow-Credentials', 'true');
    }
    reply.raw.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-tenant-id, Accept, Origin, X-Requested-With');
    reply.raw.writeHead(200);
    reply.raw.write(': connesso\n\n');

    const chiudi = apriStreamSse(reply, {
      tenantId,
      destinatarioId: isCliente ? null : userId ?? null,
      destinatarioClienteId: isCliente && userId ? userId.replace(/^client-/, '') : null,
    });

    const ping = setInterval(() => {
      try {
        reply.raw.write(': ping\n\n');
      } catch {
        // socket già chiuso: la pulizia avviene sul listener 'close'
      }
    }, 25_000);

    req.raw.on('close', () => {
      clearInterval(ping);
      chiudi();
    });
  });

  // Comunicazioni Progetto API (Multicanale Ingestion): le rotte
  // GET/POST /progetti/:id/comunicazioni vivono ora in src/routes/progetti.ts,
  // registrata più sotto nella sezione progetti.

  // ─── COMUNICAZIONI: INVIO EMAIL/WHATSAPP E POSTA IN ARRIVO ────────
  // Rotte in src/routes/comunicazioni.ts: sostituiscono le chiamate che il
  // browser faceva alle funzioni serverless `/api/send-email` e
  // `/api/send-whatsapp` con le credenziali dello studio prese da
  // `localStorage`. Registrate dentro questo wrapper e assenti da
  // ROTTE_PUBBLICHE: richiedono un JWT come tutto il resto.
  await registraRotteComunicazioni(server);
  // Accentratore delle mail: messaggi raccolti dalle caselle dei clienti, e la loro configurazione.
  await registraRottePosta(server);
  await registraRottePostaConfigurazione(server);

  // ─── WEBHOOK COMUNICAZIONI: META WHATSAPP & TELEGRAM ──────────────
  // Rotte webhook (Meta WhatsApp verify+ingestion eventi, Telegram bot
  // ingestion progetti + setup webhook) estratte in src/routes/webhooks.ts:
  // stessa registrazione, sempre dentro questo wrapper.
  await registraRotteWebhooks(server);

  // Le rotte GET/POST /tenant/utenti vivono nel blocco "GESTIONE UTENTI TEAM TENANT"
  // più sopra: erano dichiarate due volte e Fastify rifiutava di avviare il server.

  // ─── ANAGRAFICA CLIENTI ERP API (§2, §14) ─────────────────────────
  // Rotte clienti (anagrafica completa + dettaglio e magic-link) estratte in
  // src/routes/clienti.ts: stessa registrazione, sempre dentro questo wrapper.
  await registraRotteClienti(server, app);

  // ─── PROGETTI, COMUNICAZIONI, TIMESHEET, CHECKLIST & ESECUZIONE ───
  // Rotte progetti ed esecuzione (anagrafica progetti, comunicazioni, timesheet,
  // operatori suggeriti, ricerca globale, checklist+preventivi, §17 esecuzione)
  // estratte in src/routes/progetti.ts: stessa registrazione, sempre dentro
  // questo wrapper.
  await registraRotteProgetti(server, app);
  // Scarico autenticato degli allegati del canale protetto (cifrati in archivio).
  await registraRotteCanaleProtetto(server);

  // ─── COLLEGAMENTO CHAT → PRATICA (LINK TELEGRAM) ──────────────────
  // Rotte in src/routes/collegamentoChat.ts: il link firmato per agganciare la chat
  // di un cliente a una pratica, l'invio dell'invito via email/WhatsApp, l'elenco
  // delle chat collegate e la revoca. Stessa registrazione, dentro questo wrapper.
  await registraRotteCollegamentoChat(server);

  // ─── CALENDARIO ───────────────────────────────────────────────────
  // La griglia del mese con dentro le scadenze che il database ha davvero: le rate di
  // scadenza_incasso, i rinnovi KYC, le fini dei progetti, i rinnovi dei contratti.
  // Gli eventi derivati non sono righe e non si materializzano: si calcolano a ogni
  // lettura dalle stesse regole che usa il cron (src/util/scadenzeDerivate.ts).
  await registraRotteCalendario(server);

  // ─── FATTURE & CONTABILITÀ (ex blocchi F1-F10) ────────────────────
  // Rotte contabilità (emissione fatture, incassi/scadenzario/prima nota,
  // registro fatture, banche, reportistica, generatore PDF+email, webhook
  // esiti SDI, contratti ricorrenti, cron scadenze, SDI manuale) estratte in
  // src/routes/contabilita.ts: stessa registrazione, sempre dentro questo wrapper.
  await registraRotteContabilita(server, app);
  await registraRotteFornitori(server);
  await registraRotteLiquidazioneIva(server);
  await registraRotteNoteBeta(server);
  await registraRottePassaggiMicrovoce(server);
  await registraRotteSolleciti(server);
  await registraRotteFascicoloFiscale(server);
  await registraRotteKyc(server);
  await registraRotteCompliance(server);
  await registraRotteServiziEsterni(server);

  // ── INCASSI, SCADENZARIO & PRIMA NOTA (STYLE OPENSTAMANAGER) ──────
  // Rotte estratte in src/routes/contabilita.ts, registrata nella sezione contabilità.

  // ── REGISTRO FATTURE STUDIO (STYLE OPENSTAMANAGER) ────────────────
  // Rotte estratte in src/routes/contabilita.ts, registrata nella sezione contabilità.

  // ── MODULO BANCHE & CONTI CORRENTI STUDIO ─────────────────────────
  // Rotte estratte in src/routes/contabilita.ts, registrata nella sezione contabilità.

  // ── REPORTISTICA DIREZIONALE (BLOCCO 5) ───────────────────────────
  // Rotte estratte in src/routes/contabilita.ts, registrata nella sezione contabilità.

  // ── TIMESHEET (BLOCCO 6.1), OPERATORI SUGGERITI (BLOCCO 6.2), RICERCA ──
  // Rotte estratte in src/routes/progetti.ts, registrata nella sezione progetti.

  // ── GENERATORE PDF SERVER-SIDE & EMAIL NODEMAILER ─────────────────
  // Rotte estratte in src/routes/contabilita.ts, registrata nella sezione contabilità.

  // ── WEBHOOK ESITI SDI — registrazione dell'esito reale di una fattura ──
  // Rotte estratte in src/routes/contabilita.ts, registrata nella sezione contabilità.

  // ── CONTRATTI RICORRENTI & RETAINER (STYLE OPENSTAMANAGER) ────────
  // Rotte estratte in src/routes/contabilita.ts, registrata nella sezione contabilità.

  // ── GESTIONE PERMESSI GRANULARI MODULI & SEZIONI (STYLE OPENSTAMANAGER) ─
  // Rotte estratte in src/routes/tenant.ts, registrata in coda alla sezione tenant.

  // ── CHECKLIST SOP COMPLIANCE (STYLE OPENSTAMANAGER) & PREVENTIVI ──
  // Rotte estratte in src/routes/progetti.ts, registrata nella sezione progetti.

  // ── §17 — Esecuzione (microvoci, ritardi, passaggi) ───────────────
  // Rotte estratte in src/routes/progetti.ts, registrata nella sezione progetti.

  // ─── DOCUMENTI: FASCICOLO DOCUMENTALE DEL PROGETTO (§2.9) ─────────
  // Rotte documenti (fascicolo documentale del progetto: upload, generazione,
  // versioni, richieste modifica, sblocco, stato, eliminazione, archiviazione)
  // estratte in src/routes/documenti.ts: stessa registrazione, sempre dentro
  // questo wrapper.
  await registraRotteDocumenti(server);
  await registraRotteDocumentiFirmaStudio(server);

  // ─── CARTELLA MODELLI DELLO STUDIO (§41) ───────────────────────────
  // Le rotte `/documenti-template` da cui pesca il Document Studio, con lo stato
  // di revisione di ogni modello. Stesso wrapper delle altre, quindi stesso hook
  // di autenticazione e stesso rate-limit: i percorsi non sono cambiati, sono
  // soltanto usciti da routes/documenti.ts (regola 8).
  await registraRotteModelliDocumento(server);

  // ─── ARCHIVIO DOCUMENTALE DELLO STUDIO (§37) ───────────────────────
  // Sola lettura, in aggregato: l'albero Cliente → Progetto con i conteggi
  // delle carte. Il contenuto delle cartelle resta a `GET /documenti`.
  await registraRotteArchivioDocumenti(server);

  // §40 — Le scritture dell'archivio: collegare un documento al progetto e alla
  // micro-voce, e ritrovare quelli rimasti senza cartella. Stesso wrapper, quindi
  // stesso hook di autenticazione e stesso rate-limit.
  await registraRotteCollegamentoDocumenti(server);

  // ─── FIRMA ELETTRONICA SEMPLICE (SES · art. 20 CAD) & FIRMA DOCUMENTI ───────────
  // Rotte firma (SES con OTP whatsapp/email/telegram: documenti firmabili,
  // download, richieste modifica; poi canali-firma, richiesta/verifica OTP,
  // firma con file, elenco firme, firma grafometrica) estratte in
  // src/routes/firma.ts: stessa registrazione, sempre dentro questo wrapper.
  await registraRotteFirma(server);

  // ─── PORTALE CLIENTE (§2.6 contatti, §2.11 fatture, §2.3 dati fiscali, §2.5 addendum) ─
  // Rotte portale cliente estratte in src/routes/portale.ts: stessa
  // registrazione, sempre dentro questo wrapper.
  await registraRottePortale(server);
  // La pagina personale del cliente (stato degli incarichi, «tocca a te») e le richieste per fase.
  await registraRottePortaleRiepilogo(server);

  // ── FIRMA: CANALI, RICHIESTA/VERIFICA OTP, FIRMA CON FILE, ELENCO, GRAFOMETRICA ──
  // Rotte estratte in src/routes/firma.ts, registrata nella sezione FEA/firma (più sopra).


  // ── WORKER CRON SCADENZE & RINNOVI AUTOMATICI UBO/MFSA/SDI ────────
  // Rotte estratte in src/routes/contabilita.ts, registrata nella sezione contabilità.

  // ── WEBHOOK TELEGRAM BOT REALE & INGESTION PROGETTI ─────────────────
  // Rotte estratte in src/routes/webhooks.ts, registrata nella sezione webhook (ex WhatsApp).

  // ── §3.5 — PREPARAZIONE INVIO MANUALE SDI ─────────────────────────
  // Rotte estratte in src/routes/contabilita.ts, registrata nella sezione contabilità.

  // ── AI LAYER (Fasi 0–1) ───────────────────────────────────────────
  // Gateway, AiRun, Prompt library, Routing policy e Approvals
  if (process.env.AI_ENABLED !== 'false') await registraRotteAi(server);
  });

  return server;
}
