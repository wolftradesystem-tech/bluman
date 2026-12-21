// Rotte webhook comunicazioni: Meta WhatsApp Business (verifica token +
// ingestion eventi multicanale) e Telegram bot (ingestion progetti + setup
// webhook).
//
// Estratte da `src/server.ts` (split dei monoliti, 27/08/2026) SENZA cambio di
// comportamento: stesse identiche implementazioni, solo spostate qui perché il
// monolite resti leggibile. Nel monolite vivevano in DUE punti diversi
// (WhatsApp a metà file, Telegram in coda): qui sono riunite nell'ordine di
// registrazione originale. La rotta /tenant/telegram-webhook-setup resta qui
// pur avendo un path da sezione tenant: è parte integrante del blocco webhook
// telegram (configura il webhook del bot usando il token appena validato).
// `registraRotteWebhooks` viene chiamata DENTRO il wrapper
// `server.register(...)` di `buildServer`, quindi il rate-limit e l'hook auth
// onRequest continuano ad applicarsi esattamente come prima (stesso contesto di
// incapsulamento, nessuna nuova barriera).

/**
 * Webhook WhatsApp e Telegram: ingestion messaggi in ingresso dai canali di comunicazione.
 *
 * Entrambi i webhook sono pubblici (nessun JWT richiesto) perché i provider di messaggistica
 * non inviano un token Bearer: la verifica dell'autenticità usa invece il token di verifica
 * Meta (GET) e la signature HMAC-SHA256 del payload (POST, Telegram non usa firma ma è
 * identificato dall'URL segreto del bot).
 *
 * **Le credenziali sono quelle dello studio, non della piattaforma.** Il path di callback
 * WhatsApp porta lo slug dello studio (`…/whatsapp/<slug>`) e da lì si leggono il suo Verify
 * Token e il suo App Secret: sono valori della *sua* app Meta, perché Meta li configura per
 * applicazione. Telegram usa già `tgBotToken` per derivare il segreto del webhook. Nessuna
 * variabile d'ambiente interviene come ripiego: uno studio senza credenziali non ha un webhook
 * attivo, che è diverso dall'averne uno che risponde a nome di un altro studio.
 *
 * §WA-MEDIA — Allegati WhatsApp in ingresso:
 * Quando il cliente invia un documento o un'immagine, Meta consegna un `media_id` nel payload
 * webhook. Per ottenerlo si chiama GET /v21.0/{media_id} per avere l'URL temporaneo firmato
 * (valido ~5 min), poi si scarica il binario e lo si carica su storage tramite `uploadDocumento`
 * già esistente. Il risultato viene salvato in `allegatiJson` della riga comunicazione.
 * Se il download o l'upload falliscono, la comunicazione viene comunque registrata con
 * `textBody` che descrive il tipo di media — nessun messaggio viene perso.
 */

import type { Prisma } from '@prisma/client';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { prisma, prismaAmministrativo, attivaContestoTenant, conContestoInTransazione } from '../util/prismaClient.js';
import { notificaStudio } from '../services/notificheService.js';
import { registraIngressoSenzaFascicolo } from '../services/ingressoSenzaFascicolo.js';
import { progettoChiuso, risolviFascicoloDaChat } from '../services/collegamentoChat.js';
import { abbinaAlContesto, type TxAbbinamento } from '../services/comunicazioniMicrovoci.js';
import { gestisciAvvio, leggiRichiestaAvvio } from '../services/avvioTelegram.js';
import { confrontoTokenCostante } from '../util/password.js';
import { uploadDocumento } from '../services/storageService.js';
import { credenzialiCanali } from '../services/otpDispatch.js';
import { usernameBotTelegram } from '../services/telegramService.js';
import { vietaControlli } from '../util/networkPolicy.js';
import { conStatoComunicazione, leggiMetaComunicazione, statoAvanza } from '../util/statoComunicazione.js';
// `isProgettoAttivo` vive nel dominio: era scritta due volte qui e, con Signal, ne serviva una
// terza copia in `signalInbound.ts`. Il criterio di «progetto su cui instradare un messaggio» è
// uno solo, e chi aggiunge uno stato al ciclo di vita lo cambia in un punto solo.
import { isProgettoAttivo } from '../domain/stateEngine.js';
import { ROTTA_TG, ROTTA_WA, slugValido, urlWebhookTelegram } from '../util/urlPubblica.js';
import { apriSegretiTenant } from '../util/segretiStudio.js';
import {
  creaSegretoTelegram,
  normalizzaTelefono,
  tenantIdDaSegretoTelegram,
  verificaFirmaWhatsapp,
  verificaSegretoTelegram,
} from '../util/webhookSecurity.js';

const rawBodyWhatsapp = new WeakMap<object, Buffer>();

/**
 * Trattiene il corpo grezzo delle richieste WhatsApp, che serve a verificare la firma HMAC.
 *
 * Il confronto è per **prefisso** e non per uguaglianza: il path di callback porta lo slug dello
 * studio (`…/whatsapp/<slug>`), quindi l'uguaglianza esatta non lo intercetterebbe più e la
 * firma risulterebbe «non disponibile» su ogni messaggio in ingresso. Il prefisso è la costante
 * con la barra finale, così che un path diverso che inizia per le stesse lettere
 * (`…/whatsapp-qualcosa`) non venga trattenuto: di quel corpo non c'è nulla da verificare.
 */
function isRottaWhatsapp(url: string): boolean {
  const percorso = url.split('?')[0] || '';
  return percorso === ROTTA_WA || percorso.startsWith(`${ROTTA_WA}/`);
}

function installaParserRawWhatsapp(server: FastifyInstance): void {
  const parsers = ['application/json', 'application/*+json'];
  for (const contentType of parsers) {
    if (server.hasContentTypeParser(contentType)) server.removeContentTypeParser(contentType);
    server.addContentTypeParser(contentType, { parseAs: 'buffer' }, (req, payload, done) => {
      try {
        const raw = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
        if (isRottaWhatsapp(req.url)) rawBodyWhatsapp.set(req, raw);
        // Corpo vuoto: una richiesta può dichiarare `Content-Type: application/json` senza
        // mandare niente (una DELETE, o una POST che non ha nulla da inviare). Il parser di
        // default di Fastify lo tratta come `{}`; `JSON.parse('')` invece lancia
        // «Unexpected end of JSON input» e faceva rispondere 500 a una richiesta del tutto
        // legittima — mascherando anche i 409 delle rotte (es. DELETE di un progetto con
        // fatture). Si riproduce il comportamento di default: corpo vuoto → `{}`.
        const testo = raw.toString('utf8');
        done(null, testo.trim() ? JSON.parse(testo) : {});
      } catch (err) {
        done(err as Error, undefined);
      }
    });
  }
}

function header(req: FastifyRequest, nome: string): string | string[] | undefined {
  const valore = req.headers[nome];
  return Array.isArray(valore) || typeof valore === 'string' ? valore : undefined;
}

function rawBodyOriginale(req: FastifyRequest): Buffer | null {
  return rawBodyWhatsapp.get(req) ?? null;
}

function idEsterno(provider: 'whatsapp' | 'telegram', id: string): string {
  return `${provider}:${id}`;
}

/**
 * Lo studio a cui appartiene una callback WhatsApp, dedotto dallo slug nel path.
 *
 * La lettura passa da `prismaAmministrativo` perché a questo punto della richiesta il contesto
 * RLS non esiste ancora: il tenant **è** ciò che si sta cercando. È la stessa eccezione di
 * bootstrap già in uso per `waPhoneId`, e non è una lettura ampia: la colonna è unica, la
 * ricerca restituisce una riga sola e il chiamante attiva subito il contesto di quello studio.
 *
 * Non si ripiega su nessun tenant predefinito. Uno slug che non corrisponde a nessuno è un 404:
 * attribuire l'evento allo studio sbagliato sarebbe peggio che non registrarlo.
 */
async function tenantDaSlugWhatsapp(slug: string): Promise<{ id: string; waAppSecret: string | null; waVerifyToken: string | null; waPhoneId: string | null } | null> {
  const valido = slugValido(slug);
  if (!valido) return null;
  const trovati = await prismaAmministrativo().tenant.findMany({
    where: { waWebhookSlug: valido },
    select: { id: true, waAppSecret: true, waVerifyToken: true, waPhoneId: true },
    take: 2,
  });
  // I due segreti si salvano cifrati: qui si aprono per verificare firma e verify token.
  return trovati.length === 1 ? apriSegretiTenant(trovati[0] ?? null) : null;
}


function isReplayWebhook(err: unknown): err is Prisma.PrismaClientKnownRequestError {
  if (typeof err !== 'object' || err === null || !('code' in err)
      || (err as { code?: unknown }).code !== 'P2002') return false;

  const target = (err as { meta?: { target?: unknown } }).meta?.target;
  const campi = Array.isArray(target)
    ? target.filter((campo): campo is string => typeof campo === 'string')
    : typeof target === 'string' ? [target] : [];
  return campi.map(campo => campo.replaceAll('_', '').toLowerCase()).some(campo =>
    campo.includes('webhookinboxtenantidprovidereventidkey'),
  ) || ['tenantid', 'provider', 'eventid'].every(campo =>
    campi.some(targetCampo => targetCampo.replaceAll('_', '').toLowerCase() === campo),
  );
}

type TransazioneWebhook = {
  webhookInbox: {
    create: (args: { data: { tenantId: string; provider: string; eventId: string } }) => Promise<unknown>;
  };
  comunicazioneProgetto: {
    // L'id è ciò che serve ad abbinare il messaggio alla micro-voce del contesto armato: la
    // creazione e l'abbinamento stanno nella stessa transazione, quindi il valore si usa qui.
    create: (args: Prisma.ComunicazioneProgettoCreateArgs) => Promise<{ id: string }>;
    update: (args: Prisma.ComunicazioneProgettoUpdateArgs) => Promise<unknown>;
  };
} & TxAbbinamento;

async function transazioneWebhook<T>(
  operazione: (tx: TransazioneWebhook) => Promise<T>,
): Promise<T> {
  return prisma.$transaction((tx) =>
    conContestoInTransazione(tx, () => operazione(tx)),
  );
}

/**
 * Lo `@username` del bot, letto da Telegram. `null` se non si riesce a leggerlo.
 *
 * Non lancia e non fa fallire il chiamante: serve a compilare un campo, non a decidere se una
 * configurazione è riuscita.
 */
async function leggiUsernameBot(botToken: string): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(`https://api.telegram.org/bot${botToken}/getMe`, { signal: controller.signal });
    const json: any = await res.json().catch(() => ({}));
    return json?.ok ? (json.result?.username ?? null) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Mette il messaggio Telegram nel fascicolo, con l'idempotenza e l'avviso allo studio.
 *
 * Estratto perché i percorsi che portano qui sono diventati **due** — la chat collegata a una
 * pratica e la chat instradata dall'anagrafica — e la coda era una sola. Duplicarla avrebbe
 * significato che una correzione a una delle due (l'ordine fra riga di idempotenza e comunicazione,
 * il testo dell'avviso, il `link` della notifica) lasciava l'altra indietro: è esattamente il modo
 * in cui il ramo Telegram era rimasto indietro rispetto a WhatsApp.
 *
 * Restituisce `'duplicato'` quando l'update era già stato visto, così il chiamante risponde a
 * Telegram senza riprocessare: un rinvio del provider non deve produrre un secondo messaggio nel
 * fascicolo né una seconda notifica.
 */
async function archiviaInFascicolo(
  tenantId: string,
  chatId: string,
  cliente: { id: string; nome: string },
  progetto: { id: string; nome: string },
  updateId: string,
  text: string,
): Promise<'archiviato' | 'duplicato'> {
  try {
    await transazioneWebhook(async (tx) => {
      await tx.webhookInbox.create({
        data: { tenantId, provider: 'telegram_update', eventId: updateId },
      });
      const messaggio = await tx.comunicazioneProgetto.create({
        data: {
          tenantId,
          progettoId: progetto.id,
          canale: 'telegram',
          direzione: 'entrata',
          mittente: cliente.nome,
          destinatario: 'Studio',
          testo: text,
          externalId: idEsterno('telegram', updateId),
          chatId,
        },
      });
      // La micro-voce di cui si sta parlando in questa chat, se qualcuno l'ha detta — il cliente
      // toccando il link della voce, o l'operatore scegliendola dalla scheda. Dentro la stessa
      // transazione: o il messaggio esiste con il suo abbinamento, o non esiste, senza la finestra
      // in cui il fascicolo ha il messaggio e ha perso il motivo per cui è lì.
      await abbinaAlContesto(tx, tenantId, 'telegram', chatId, progetto.id, messaggio.id);
    });
  } catch (err) {
    if (isReplayWebhook(err)) return 'duplicato';
    throw err;
  }
  await notificaStudio(tenantId, {
    tipoEvento: 'messaggio_cliente',
    oggetto: 'Nuovo messaggio Telegram',
    corpo: `${cliente.nome} ha scritto al bot Telegram: ${(text || '').slice(0, 120)}`,
    link: `/projects/${progetto.id}`,
  }).catch(() => {});
  return 'archiviato';
}

/**
 * Scarica un media WhatsApp (documento/immagine) dalla Meta Graph API e lo carica su storage.
 *
 * Restituisce `null` se il download fallisce: il chiamante registra ugualmente la
 * comunicazione con il testo descrittivo, senza che il guasto blocchi l'ingestion.
 */
async function scaricaMediaWhatsapp(
  mediaId: string,
  accessToken: string,
  tenantId: string,
  nomeFile?: string,
): Promise<{ url: string; nome: string; dimensione: string; mime: string } | null> {
  try {
    // Step 1: risolvi l'URL temporaneo firmato dal media_id
    const metaRes = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(mediaId)}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!metaRes.ok) {
      console.warn(`[WA Media] Meta ha risposto ${metaRes.status} per media_id=${mediaId}`);
      return null;
    }
    const metaJson: any = await metaRes.json();
    const mediaUrl: string | undefined = metaJson.url;
    const mimeType: string = metaJson.mime_type || 'application/octet-stream';
    if (!mediaUrl) return null;

    // Step 2: scarica il binario dall'URL firmato (valido ~5 min)
    const binRes = await fetch(mediaUrl, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!binRes.ok) {
      console.warn(`[WA Media] Download binario fallito (${binRes.status}) per ${mediaUrl}`);
      return null;
    }

    const MAX_BYTES = 15 * 1024 * 1024;
    const contentLength = Number(binRes.headers.get('content-length') || 0);
    if (contentLength > MAX_BYTES) {
      console.warn(`[WA Media] File troppo grande (${contentLength} B > 15 MB): ignorato.`);
      return null;
    }

    const arrayBuf = await binRes.arrayBuffer();
    if (arrayBuf.byteLength > MAX_BYTES) return null;

    // Step 3: carica su Supabase Storage / fallback locale
    const estensione = mimeType.split('/')[1]?.split(';')[0] || 'bin';
    const nome = nomeFile || `wa_${mediaId.slice(-8)}.${estensione}`;
    const base64 = `data:${mimeType};base64,${Buffer.from(arrayBuf).toString('base64')}`;
    const esito = await uploadDocumento(nome, base64, tenantId);

    if (!esito.ok) {
      console.warn(`[WA Media] uploadDocumento fallito per ${nome}`);
      return null;
    }

    return { url: esito.url, nome, dimensione: esito.size, mime: mimeType };
  } catch (err) {
    console.warn('[WA Media] Errore imprevisto nel download media:', err);
    return null;
  }
}

// ─── WEBHOOK COMUNICAZIONI: META WHATSAPP & TELEGRAM ────────────────
export async function registraRotteWebhooks(server: FastifyInstance): Promise<void> {
  installaParserRawWhatsapp(server);
  // ─── META WHATSAPP BUSINESS WEBHOOK & DISPATCH API ────────────────
  // L'handshake di Meta, per studio. Il path porta lo slug dello studio perché il Verify Token
  // appartiene alla **sua** app: Meta lo configura per applicazione, non per numero, quindi non
  // esiste un token di piattaforma con cui rispondere a un handshake che non nomina lo studio.
  //
  // Qui c'era un token scritto in chiaro nel sorgente, cioè pubblicato su GitHub: chi lo leggeva
  // poteva superare l'handshake e far registrare il proprio endpoint come webhook dello studio,
  // ricevendo i messaggi WhatsApp dei clienti (regola 6 di `.agents/AGENTS.md`). Ora non c'è
  // nessun valore cablato e nessuna variabile d'ambiente: solo il token dello studio, e uno
  // studio che non ne ha uno non può essere sottoscritto da nessuno.
  server.get<{ Params: { slug: string }; Querystring: { 'hub.mode'?: string; 'hub.verify_token'?: string; 'hub.challenge'?: string } }>(
    `${ROTTA_WA}/:slug`,
    async (req, reply) => {
      const mode = req.query['hub.mode'];
      const token = req.query['hub.verify_token'];
      const challenge = req.query['hub.challenge'];

      const tenant = await tenantDaSlugWhatsapp(req.params.slug).catch((err) => {
        // Database giù o segreto che non si apre: si risponde come a uno slug ignoto, ma si scrive.
        req.log.error({ err: err instanceof Error ? err.message : err }, 'webhook WhatsApp: studio non leggibile');
        return null;
      });
      if (!tenant) return reply.status(404).send('Not Found');

      const verifyToken = tenant.waVerifyToken?.trim();
      if (!verifyToken) return reply.status(503).send('Verify Token non configurato per questo studio');

      if (mode === 'subscribe' && confrontoTokenCostante(token, verifyToken)) {
        return reply.status(200).send(challenge);
      }
      return reply.status(403).send('Forbidden');
    }
  );

  server.post<{ Params: { slug: string }; Body: Record<string, any> }>(
    `${ROTTA_WA}/:slug`,
    async (req, reply) => {
      const rawBody = rawBodyOriginale(req);
      if (!rawBody) return reply.status(500).send({ errore: 'Raw body webhook non disponibile' });

      // L'ordine è invertito rispetto a prima, e deve esserlo: la firma si verifica con l'App
      // Secret dello studio, che si conosce solo dopo aver risolto lo studio. Dedurlo dal
      // `phone_number_id` nel corpo non è un'alternativa: sarebbe leggere un dato non ancora
      // autenticato per decidere con quale chiave autenticarlo, cioè la definizione di un
      // ragionamento circolare. Lo slug nel path è invece una credenziale di instradamento:
      // non prova nulla sulla paternità del messaggio, e infatti la firma si controlla lo stesso.
      const tenant = await tenantDaSlugWhatsapp(req.params.slug).catch((err) => {
        // Database giù o segreto che non si apre: si risponde come a uno slug ignoto, ma si scrive.
        req.log.error({ err: err instanceof Error ? err.message : err }, 'webhook WhatsApp: studio non leggibile');
        return null;
      });
      if (!tenant) return reply.status(404).send({ errore: 'Studio non riconosciuto' });
      attivaContestoTenant({ tenantId: tenant.id });

      const autenticita = verificaFirmaWhatsapp(rawBody, header(req, 'x-hub-signature-256'), tenant.waAppSecret || undefined);
      if (autenticita === 'secret_missing') return reply.status(503).send({ errore: 'App Secret non configurato per questo studio' });
      if (autenticita !== 'ok') return reply.status(401).send({ errore: 'Firma webhook non valida' });

      const body = req.body || {};
      const value = body.entry?.[0]?.changes?.[0]?.value;
      const phoneNumberId = String(value?.metadata?.phone_number_id || '').trim();
      if (!phoneNumberId) return reply.status(400).send({ errore: 'metadata.phone_number_id mancante' });

      // La firma prova che il messaggio viene dall'app dello studio; questo controllo prova che
      // riguarda il numero che lo studio ha dichiarato. Senza, un evento del numero A verrebbe
      // registrato sul fascicolo sbagliato ogni volta che lo studio cambia numero in Meta e non
      // aggiorna le impostazioni.
      if (tenant.waPhoneId && tenant.waPhoneId !== phoneNumberId) {
        return reply.status(409).send({ errore: 'Il numero del messaggio non è quello configurato dallo studio' });
      }
      const tenantId = tenant.id;

      try {
        const messages = Array.isArray(value?.messages) ? value.messages : [];
        const statuses = Array.isArray(value?.statuses) ? value.statuses : [];

        for (const s of statuses) {
          const wamid = typeof s?.id === 'string' ? s.id : '';
          const waStatus = typeof s?.status === 'string' ? s.status : '';
          if (!wamid || !waStatus) continue;

          // La riga si ritrova dal `wamid` che l'invio deposita in `external_id` accanto allo
          // stato. Prima qui c'era l'uguaglianza esatta con `whatsapp:<wamid>`: ma quella forma
          // ce l'hanno le righe **in entrata**, mentre le sole che ricevono uno stato sono le
          // righe in uscita, che portano il blob JSON. Prisma confronta per uguaglianza, quindi
          // non trovava mai niente e `consegnato`/`letto` non sono mai arrivati su WhatsApp.
          // `contains` guarda dentro il blob invece di confrontarlo.
          const trovata = await prisma.comunicazioneProgetto.findFirst({
            where: { tenantId, canale: 'whatsapp', direzione: 'uscita', externalId: { contains: wamid } },
            select: { id: true, externalId: true },
          });
          if (!trovata) continue;

          const adesso = new Date().toISOString();
          const motivoMeta = Array.isArray(s?.errors) && s.errors[0]
            ? String(s.errors[0].message || s.errors[0].title || '')
            : '';
          // `failed` non è una tappa del percorso: è un rifiuto, e va detto con il motivo di Meta.
          // `sent` significa accettato, che è già `inviato` — non aggiunge nulla, ma non regredisce
          // perché ci pensa `statoAvanza`.
          const modifiche = waStatus === 'failed'
            ? { stato: 'non-inviato' as const, errore: motivoMeta || 'Meta non ha consegnato il messaggio' }
            : waStatus === 'read'
              ? { stato: 'letto' as const, lettoAt: adesso }
              : waStatus === 'delivered'
                ? { stato: 'consegnato' as const, consegnatoAt: adesso }
                : { stato: 'inviato' as const };

          // Una ricevuta in ritardo non deve disdire una consegna già avvenuta.
          if (!statoAvanza(leggiMetaComunicazione(trovata.externalId).stato, modifiche.stato)) continue;

          try {
            await transazioneWebhook(async (tx) => {
              await tx.webhookInbox.create({
                data: { tenantId, provider: 'whatsapp_status', eventId: `${wamid}:${waStatus}` },
              });
              await tx.comunicazioneProgetto.update({
                where: { id: trovata.id },
                // Lo stato va in `external_id`, che è dove lo stato vive. Prima finiva in
                // `allegati_json` — la colonna degli allegati del messaggio: una ricevuta di
                // consegna cancellava gli allegati di quel messaggio.
                data: { externalId: conStatoComunicazione(trovata.externalId, modifiche) },
              });
            });
          } catch (err) {
            if (isReplayWebhook(err)) continue;
            throw err;
          }
        }

        // Anagrafica caricata UNA volta per batch (audit 21/09/2026): prima stava dentro il
        // loop dei messaggi → un batch di N messaggi rileggeva N volte tutti i clienti del
        // tenant (full-scan ×N). È indipendente dal singolo messaggio: si carica qui fuori, e
        // solo se ci sono messaggi in ingresso da instradare (le sole ricevute di stato non
        // ne hanno bisogno).
        const clienti = messages.length
          ? await prisma.cliente.findMany({
              where: { tenantId },
              select: { id: true, nome: true, cellulare: true, referentiJson: true },
            })
          : [];

        for (const msg of messages) {
          const providerId = typeof msg?.id === 'string' ? msg.id : '';
          const fromNumber = normalizzaTelefono(msg?.from);
          if (!providerId || !fromNumber) continue;

          // Compatibilità con eventi già persistiti prima dell'introduzione della inbox.
          // La query evita il duplicato storico; il vincolo della inbox resta il controllo
          // atomico che chiude la race fra nuove richieste concorrenti.
          const comunicazionePreesistente = await prisma.comunicazioneProgetto.findMany({
            where: { tenantId, canale: 'whatsapp', externalId: idEsterno('whatsapp', providerId) },
            select: { id: true },
            take: 1,
          });
          if (comunicazionePreesistente.length) continue;

          const corrispondenze = clienti.filter(cliente => {
            const recapiti = [cliente.cellulare];
            if (cliente.referentiJson && typeof cliente.referentiJson === 'object') {
              const ref = cliente.referentiJson as Record<string, unknown>;
              recapiti.push(ref.cellulare as string, ref.whatsapp as string, ref.telefono as string);
            }
            return recapiti.some(recapito => normalizzaTelefono(recapito) === fromNumber);
          });
          // Il testo si compone una volta sola, prima di instradare: serve sia alla
          // comunicazione che entra nel fascicolo sia all'avviso di messaggio non archiviato,
          // e in entrambi i casi dev'essere la stessa descrizione leggibile (non `msg.type`,
          // che all'operatore mostrerebbe il tipo grezzo del provider).
          const textBody = msg.text?.body
            || (msg.type === 'image' ? '[Immagine ricevuta]'
              : msg.type === 'document' ? `[Documento: ${msg.document?.filename || 'file'}]`
              : msg.type === 'video' ? '[Video ricevuto]'
              : msg.type === 'audio' ? '[Messaggio vocale]'
              : '[Messaggio multimediale]');

          if (corrispondenze.length !== 1) {
            // Mittente sconosciuto o anagrafica ambigua: non si può attribuire il messaggio.
            // Non si scarta in silenzio: si avvisa lo studio.
            await registraIngressoSenzaFascicolo(tenantId, 'whatsapp', providerId, {
              mittente: `+${fromNumber}`,
              testo: textBody,
              motivo: corrispondenze.length === 0
                ? 'Il numero non è presente in anagrafica: aggiungilo come cliente.'
                : `Il numero corrisponde a ${corrispondenze.length} clienti in anagrafica: risolvi l'ambiguità.`,
            });
            continue;
          }
          const matchingClient = corrispondenze[0];
          if (!matchingClient) continue;

          // Niente `take`: il motivo dell'avviso nomina i progetti e ne conta quanti sono,
          // quindi una lettura troncata lo farebbe mentire («Ha 5 progetti aperti» quando
          // sono otto). Come il ramo Telegram, che non tronca.
          const progetti = await prisma.progetto.findMany({
            where: { tenantId, clienteId: matchingClient.id, stato: 'in_progress' },
            select: { id: true, nome: true, stato: true },
          });
          const attivi = progetti.filter(p => isProgettoAttivo(p.stato));
          if (attivi.length !== 1) {
            await registraIngressoSenzaFascicolo(tenantId, 'whatsapp', providerId, {
              mittente: matchingClient.nome,
              testo: textBody,
              motivo: attivi.length === 0
                ? 'Non ha nessun progetto aperto: aprine uno, oppure scrivi al cliente da qui.'
                : `Ha ${attivi.length} progetti aperti (${attivi.map(p => p.nome).join(', ')}): `
                  + 'chiudi quelli conclusi così i prossimi messaggi entrano da soli.',
              clienteId: matchingClient.id,
            });
            continue;
          }
          const activeProj = attivi[0];
          if (!activeProj) continue;

          const isMedia = ['image', 'document', 'video', 'audio'].includes(msg.type);
          let allegatiJson: string | null = null;
          if (isMedia) {
            const mediaId: string | undefined = msg.document?.id || msg.image?.id || msg.video?.id || msg.audio?.id;
            if (mediaId) {
              const cred = await credenzialiCanali(tenantId).catch(() => null);
              const accessToken = cred?.waAccessToken || undefined;
              if (accessToken) {
                const allegato = await scaricaMediaWhatsapp(mediaId, accessToken, tenantId, msg.document?.filename || undefined);
                if (allegato) allegatiJson = JSON.stringify([allegato]);
              }
            }
          }

          try {
            await transazioneWebhook(async (tx) => {
              await tx.webhookInbox.create({
                data: { tenantId, provider: 'whatsapp_message', eventId: providerId },
              });
              const messaggio = await tx.comunicazioneProgetto.create({
                data: {
                  tenantId,
                  progettoId: activeProj.id,
                  canale: 'whatsapp',
                  mittente: `+${fromNumber} (${matchingClient.nome})`,
                  destinatario: `WhatsApp Studio (${phoneNumberId})`,
                  direzione: 'entrata',
                  testo: textBody,
                  externalId: idEsterno('whatsapp', providerId),
                  chatId: fromNumber,
                  ...(allegatiJson ? { allegatiJson } : {}),
                },
              });
              // Come per Telegram: il contesto armato su questa chat abbina il messaggio alla sua
              // micro-voce, nella stessa transazione. Su WhatsApp non c'è un deep link con payload,
              // quindi il contesto lo arma l'operatore dalla scheda; la chiave della chat è il
              // numero normalizzato del cliente, che è lo stesso che l'interfaccia gli mostra.
              await abbinaAlContesto(tx, tenantId, 'whatsapp', fromNumber, activeProj.id, messaggio.id);
            });
          } catch (err) {
            if (isReplayWebhook(err)) continue;
            throw err;
          }
          await notificaStudio(tenantId, {
            tipoEvento: 'messaggio_cliente',
            oggetto: 'Nuovo messaggio WhatsApp',
            corpo: `${matchingClient.nome} ha scritto su WhatsApp: ${(textBody || '').slice(0, 120)}`,
            link: `/projects/${activeProj.id}`,
          }).catch(() => {});
        }
      } catch (err) {
        console.warn('Errore elaborazione webhook WhatsApp:', err);
        return reply.status(500).send({ errore: 'Elaborazione webhook fallita' });
      }

      return reply.status(200).send({ status: 'EVENT_RECEIVED' });
    }
  );

  // ── WEBHOOK TELEGRAM BOT REALE & INGESTION PROGETTI ─────────────────
  server.post(ROTTA_TG, async (req, reply) => {
    const tenantId = tenantIdDaSegretoTelegram(header(req, 'x-telegram-bot-api-secret-token'));
    if (!tenantId) return reply.status(401).send({ errore: 'Secret webhook non valido' });

    const tenant = apriSegretiTenant(await prismaAmministrativo().tenant.findUnique({
      where: { id: tenantId },
      select: { id: true, tgBotToken: true },
    }));
    if (!tenant?.tgBotToken) return reply.status(404).send({ errore: 'Tenant Telegram non configurato' });
    const autenticita = verificaSegretoTelegram(
      header(req, 'x-telegram-bot-api-secret-token'),
      tenant.id,
      tenant.tgBotToken,
      process.env.TELEGRAM_WEBHOOK_SECRET,
    );
    if (autenticita === 'secret_missing') return reply.status(503).send({ errore: 'TELEGRAM_WEBHOOK_SECRET non configurato' });
    if (autenticita !== 'ok') return reply.status(401).send({ errore: 'Secret webhook non valido' });
    attivaContestoTenant({ tenantId: tenant.id });

    try {
      const body: any = req.body || {};
      const updateId = Number.isSafeInteger(body.update_id) ? String(body.update_id) : '';
      if (!updateId) return reply.status(400).send({ errore: 'update_id mancante' });
      const comunicazionePreesistente = await prisma.comunicazioneProgetto.findMany({
        where: { tenantId: tenant.id, canale: 'telegram', externalId: idEsterno('telegram', updateId) },
        select: { id: true },
        take: 1,
      });
      if (comunicazionePreesistente.length) return reply.send({ ok: true, duplicate: true });

      const msg = body.message || body.channel_post;
      if (!msg) return reply.send({ ok: true });
      const chatId = String(msg.chat?.id || '');
      if (!chatId) return reply.status(400).send({ errore: 'chat.id mancante' });

      // Il testo si compone una volta sola, prima di instradare: serve sia alla comunicazione
      // che entra nel fascicolo sia all'avviso di messaggio non archiviato, e va calcolato
      // prima di qualunque uscita — dopo, il messaggio sarebbe già perso.
      const text = msg.text || (msg.caption ? `[Allegato]: ${msg.caption}` : '[Allegato / File Ricevuto]');

      // ── 1. `/start`: il cliente ha toccato il link di una pratica ──────────────────────
      // Va per primo perché è l'unico caso in cui il messaggio **non** è un messaggio: è una
      // richiesta di collegamento, e non deve finire in nessun fascicolo. Senza questo ramo,
      // `/start <payload>` sarebbe stato archiviato come testo scritto dal cliente — nel
      // fascicolo indovinato dall'anagrafica, che è esattamente ciò che il link serve a evitare.
      const avvio = leggiRichiestaAvvio(text);
      if (avvio) {
        const esito = await gestisciAvvio(
          tenant.id,
          chatId,
          updateId,
          avvio.payload,
          process.env.TELEGRAM_WEBHOOK_SECRET,
        );
        return reply.send({ ok: true, avvio: esito.stato });
      }

      // ── 2. La chat è collegata a una pratica: il collegamento ha la precedenza ─────────
      // Il cliente ha detto lui dove vuole scrivere, toccando un link. Le due euristiche qui
      // sotto servono a indovinare quando nessuno l'ha detto: applicarle anche a chi l'ha detto
      // significherebbe scartare un'informazione certa per una dedotta.
      const collegato = await risolviFascicoloDaChat(tenant.id, 'telegram', chatId);
      if (collegato) {
        if (progettoChiuso(collegato.progetto.stato)) {
          await registraIngressoSenzaFascicolo(tenant.id, 'telegram', updateId, {
            mittente: collegato.cliente.nome,
            testo: text,
            motivo: `Questa chat è collegata alla pratica «${collegato.progetto.nome}», che è `
              + `${collegato.progetto.stato === 'archived' ? 'archiviata' : 'conclusa'}: `
              + 'non raccoglie più messaggi. Ripristinala, oppure manda al cliente il link di una '
              + 'pratica aperta — toccandolo, questa chat passerà lì.',
            // La pratica è nota e il gesto richiesto («ripristinala») si fa sulla sua scheda:
            // mandare all'anagrafica del cliente sarebbe un giro a vuoto.
            progettoId: collegato.progetto.id,
          });
          return reply.status(202).send({ ok: true, ignored: 'progetto_chiuso' });
        }
        const esito = await archiviaInFascicolo(
          tenant.id,
          chatId,
          collegato.cliente,
          collegato.progetto,
          updateId,
          text,
        );
        return reply.send(esito === 'duplicato' ? { ok: true, duplicate: true } : { ok: true });
      }

      // ── 3. Nessun collegamento: si instrada dall'anagrafica (il ripiego di sempre) ─────
      // Niente `take`: il motivo dell'avviso qui sotto conta le corrispondenze, e una
      // lettura troncata lo farebbe mentire sul loro numero.
      const clienti = await prisma.cliente.findMany({
        where: { tenantId: tenant.id, telegramChatId: chatId },
        select: { id: true, nome: true },
      });
      if (clienti.length !== 1) {
        // Il chat id non identifica un cliente solo — tipicamente non ne identifica nessuno,
        // perché la scheda del cliente non porta ancora il suo «Telegram chat id».
        //
        // Questa era la seconda porta del guasto del 16/09/2026, e la più silenziosa: la
        // rotta rispondeva 202 «ok» a Telegram senza scrivere niente e senza avvisare
        // nessuno. WhatsApp aveva lo stesso ramo ed è stato collegato; questo era rimasto
        // indietro. Per chi scriveva al bot da un chat id non ancora in anagrafica il
        // risultato era che non arrivava nulla — mentre l'invio dall'app funzionava, perché
        // quello non dipende dall'anagrafica. Il guasto sembrava quindi «solo in ricezione».
        await registraIngressoSenzaFascicolo(tenant.id, 'telegram', updateId, {
          mittente: `Chat Telegram ${chatId}`,
          testo: text,
          motivo: clienti.length === 0
            ? `Il chat id ${chatId} non è in nessuna scheda cliente: aprine una (o la sua) e `
              + 'incolla questo numero nel campo «Telegram chat id».'
            : `Il chat id ${chatId} è in ${clienti.length} schede cliente: tienilo in una sola.`,
        });
        return reply.status(202).send({ ok: true, ignored: 'sender_not_unique' });
      }
      const cliente = clienti[0];
      if (!cliente) return reply.status(202).send({ ok: true, ignored: 'sender_not_unique' });

      const progetti = await prisma.progetto.findMany({
        where: { tenantId: tenant.id, clienteId: cliente.id, stato: 'in_progress' },
        select: { id: true, nome: true, stato: true },
      });
      const attivi = progetti.filter(p => isProgettoAttivo(p.stato));
      if (attivi.length !== 1) {
        // Il cliente ha scritto, si sa chi è e cosa ha scritto, ma non a quale pratica si
        // riferisse: con più di un progetto aperto qualunque scelta sarebbe un'invenzione.
        // Non si sceglie — ma non si butta nemmeno. Prima questa riga rispondeva «ok» a
        // Telegram e il messaggio spariva: Telegram consegnava, il fascicolo restava vuoto e
        // nessuno poteva accorgersene.
        await registraIngressoSenzaFascicolo(tenant.id, 'telegram', updateId, {
          mittente: cliente.nome,
          testo: text,
          motivo: attivi.length === 0
            ? 'Non ha nessun progetto aperto: aprine uno, oppure scrivi al cliente da qui.'
            : `Ha ${attivi.length} progetti aperti (${attivi.map(p => p.nome).join(', ')}): `
              + 'chiudi quelli conclusi così i prossimi messaggi entrano da soli.',
          clienteId: cliente.id,
        });
        return reply.status(202).send({ ok: true, ignored: 'project_not_unique' });
      }
      const progetto = attivi[0];
      // Irraggiungibile: sopra si è già usciti quando `attivi.length !== 1`. Resta perché il
      // tipo di `attivi[0]` è `Progetto | undefined` e il resto della rotta usa `progetto.id`.
      if (!progetto) return reply.status(202).send({ ok: true, ignored: 'project_not_unique' });

      const esito = await archiviaInFascicolo(tenant.id, chatId, cliente, progetto, updateId, text);
      return reply.send(esito === 'duplicato' ? { ok: true, duplicate: true } : { ok: true });
    } catch (err) {
      console.warn('[Telegram Webhook Error]', err);
      return reply.status(500).send({ errore: 'Elaborazione webhook fallita' });
    }
  });

  server.post<{ Body: { botToken?: string; webhookUrl?: string } }>('/tenant/telegram-webhook-setup', async (req, reply) => {
    if (req.ruolo !== 'advisor' && req.ruolo !== 'super_admin') {
      return reply.code(403).send({ errore: 'Configurazione webhook riservata al responsabile dello studio o al super admin.' });
    }
    if (!req.tenantId) {
      return reply.code(400).send({ errore: 'Tenant autenticato mancante' });
    }
    try {
      // Il bot token NON torna mai al browser dopo il salvataggio (regola 6).
      // Se il corpo non lo porta, usiamo quello salvato in DB.
      let botToken = vietaControlli(req.body?.botToken || '', 'Bot Token', 256).trim();
      if (!botToken) {
        const tenant = apriSegretiTenant(await prisma.tenant.findUnique({
          where: { id: req.tenantId },
          select: { tgBotToken: true },
        }));
        botToken = tenant?.tgBotToken?.trim() || '';
      }
      if (!botToken || !/^\d{5,20}:[A-Za-z0-9_-]{20,200}$/.test(botToken)) {
        return reply.code(400).send({ errore: 'Bot Token Telegram non configurato. Salvalo prima nelle impostazioni studio.' });
      }
      const webhookUrl = vietaControlli(
        req.body?.webhookUrl || urlWebhookTelegram(),
        'URL webhook',
        2048,
      );
      let webhook;
      try {
        webhook = new URL(webhookUrl);
      } catch {
        return reply.code(400).send({ errore: 'URL webhook non valido' });
      }
      if (webhook.protocol !== 'https:' || webhook.username || webhook.password) {
        return reply.code(400).send({ errore: 'Il webhook deve essere un URL HTTPS senza credenziali incorporate' });
      }

      const masterSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
      if (!masterSecret) {
        return reply.code(503).send({ errore: 'TELEGRAM_WEBHOOK_SECRET non configurato' });
      }
      const secretToken = creaSegretoTelegram(req.tenantId, botToken, masterSecret);

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      try {
        const tgUrl = `https://api.telegram.org/bot${botToken}/setWebhook`;
        const tgRes = await fetch(tgUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ url: webhook.toString(), secret_token: secretToken }),
          signal: controller.signal,
        });
        const tgJson: any = await tgRes.json().catch(() => ({}));
        if (!tgRes.ok || !tgJson?.ok) {
          return reply.code(400).send({ errore: tgJson?.description || `Telegram ha risposto HTTP ${tgRes.status}` });
        }

        // Lo username del bot serve a comporre i link per progetto (`t.me/<bot>?start=…`), e
        // `setWebhook` non lo restituisce. Senza questa lettura il pulsante «Link Telegram» direbbe
        // «bot non configurato» mentre il bot funziona: un guasto invisibile, che è il tipo di cosa
        // questa rotta esiste per non fare più.
        //
        // **Telegram è la fonte, e la colonna è la sua copia.** Un valore diverso da quello che
        // risponde `getMe` con *questo* token non è una scelta dello studio: il link `t.me/<bot>`
        // deve puntare al bot che riceve i messaggi, cioè a quello del token qui sopra, e non esiste
        // un caso in cui i due debbano differire. Fino al 16/09/2026 questo ramo scriveva **solo se
        // il campo era vuoto**: così l'id numerico del bot — copiato a mano in «Bot Username» — è
        // rimasto in colonna, e il link composto apriva «questo utente non esiste» mentre il bot
        // funzionava benissimo. Il confronto è senza maiuscole e senza chiocciola, perché Telegram
        // non distingue i due casi e chi compila il campo li scrive in entrambi i modi.
        //
        // Un `getMe` non riuscito non fa fallire la configurazione: il webhook è già registrato, ed è
        // quello che conta. Il campo si correggerà alla prima registrazione che riesce.
        const usernameBot = await leggiUsernameBot(botToken);
        let usernameCorretto = false;
        if (usernameBot) {
          const attuale = await prisma.tenant.findUnique({
            where: { id: req.tenantId },
            select: { tgBotUsername: true },
          });
          const salvato = usernameBotTelegram(attuale?.tgBotUsername);
          if (salvato?.toLowerCase() !== usernameBot.toLowerCase()) {
            try {
              await prisma.tenant.update({
                where: { id: req.tenantId },
                data: { tgBotUsername: usernameBot },
              });
              usernameCorretto = true;
            } catch {
              // La lettura da Telegram è riuscita e la scrittura no: il webhook è registrato
              // comunque e il campo resta da correggere a mano. Non è un motivo per rispondere
              // «configurazione fallita» a una configurazione che è riuscita.
            }
          }
        }

        return reply.send({
          ok: true,
          telegramResponse: tgJson,
          botUsername: usernameBot,
          // Il browser tiene lo username in un campo di modulo: senza questo avviso la pagina
          // risalverebbe il valore vecchio alla prima modifica di un altro canale, disfacendo la
          // correzione appena fatta.
          usernameCorretto,
          message: usernameCorretto
            ? 'Webhook Telegram configurato. Lo @username salvato non era quello di questo bot: è '
              + `stato corretto in @${usernameBot}, perché il link per collegare la chat di un `
              + 'cliente a una pratica avrebbe altrimenti puntato a un utente inesistente.'
            : 'Webhook Telegram configurato ed attivato con successo!',
        });
      } finally {
        clearTimeout(timer);
      }
    } catch (err) {
      const timeout = err instanceof Error && err.name === 'AbortError';
      return reply.code(timeout ? 504 : 400).send({
        errore: timeout ? 'Telegram non ha risposto entro 8 secondi' : (err instanceof Error ? err.message : 'Errore configurazione Telegram'),
      });
    }
  });

  /**
   * Restituisce lo stato del webhook Telegram dello studio (getWebhookInfo).
   *
   * La prima cosa da guardare quando «i messaggi non arrivano»:
   * - `url`: se è vuoto, il webhook non è registrato;
   * - `pending_update_count`: messaggi fermi in attesa di consegna;
   * - `last_error_message`: ultimo errore che Telegram ha ricevuto tentando la consegna.
   *
   * Nota: `testChannelApi` con channel='telegram' chiama getMe e NON dice niente sulla
   * ricezione — un token valido con webhook non registrato passa quel test. Questa rotta
   * è la prova vera.
   */
  server.get('/tenant/telegram-webhook-info', async (req, reply) => {
    if (req.ruolo !== 'advisor' && req.ruolo !== 'super_admin') {
      return reply.code(403).send({ errore: 'Riservato al responsabile dello studio o al super admin.' });
    }
    if (!req.tenantId) {
      return reply.code(400).send({ errore: 'Tenant autenticato mancante' });
    }
    const tenant = apriSegretiTenant(await prisma.tenant.findUnique({
      where: { id: req.tenantId },
      select: { tgBotToken: true },
    }));
    const botToken = tenant?.tgBotToken?.trim() || '';
    if (!botToken) {
      return reply.code(400).send({ errore: 'Bot Token Telegram non configurato.' });
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const tgRes = await fetch(
        `https://api.telegram.org/bot${botToken}/getWebhookInfo`,
        { signal: controller.signal },
      );
      const tgJson: any = await tgRes.json().catch(() => ({}));
      if (!tgRes.ok || !tgJson?.ok) {
        return reply.code(400).send({ errore: tgJson?.description || `Telegram ha risposto HTTP ${tgRes.status}` });
      }
      // Restituiamo solo i campi utili per l'interfaccia: mai il bot token, mai il secret.
      const info = tgJson.result || {};
      return reply.send({
        ok: true,
        webhookUrl: info.url || '',
        pendingUpdateCount: info.pending_update_count ?? 0,
        lastErrorDate: info.last_error_date ?? null,
        lastErrorMessage: info.last_error_message ?? null,
        maxConnections: info.max_connections ?? null,
        allowedUpdates: info.allowed_updates ?? [],
      });
    } finally {
      clearTimeout(timer);
    }
  });
}
