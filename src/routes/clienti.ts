// Rotte anagrafica clienti: dettaglio, magic link, CRUD portale — §2, §14, §23.
//
// Estratte da `src/server.ts` (split dei monoliti, 27/08/2026) SENZA cambio di
// comportamento: stesse identiche implementazioni, solo spostate qui perché il
// monolite resti leggibile. Nel monolite vivevano in DUE punti diversi (il
// dettaglio con magic-link era in coda al blocco ARTICOLI, l'anagrafica completa
// più sotto): qui sono riunite nell'ordine di registrazione originale.
// `registraRotteClienti` viene chiamata DENTRO il wrapper `server.register(...)`
// di `buildServer`, quindi il rate-limit e l'hook auth onRequest continuano ad
// applicarsi esattamente come prima (stesso contesto di incapsulamento, nessuna
// nuova barriera).

import type { FastifyInstance } from 'fastify';
import type { AppPort } from '../services/appPort.js';
import { prisma, conContestoInTransazione } from '../util/prismaClient.js';
import { generateMagicToken, hashMagicToken } from '../util/jwt.js';
import { hashPassword, generaPasswordTemporanea } from '../util/password.js';
import { sendMagicLinkEmail, sendClientCredentialsEmail } from '../services/emailService.js';
import {
  pulisciRecapito,
  canaleOtpValido,
  GIORNI_VALIDITA_MAGIC_LINK,
  baseUrlApplicazione,
  recordAudit,
} from '../util/serverHelpers.js';
import { CreaClienteSchema, AggiornaClienteSchema } from '../schemas/clienti.schema.js';
import { chatIdTelegram } from '../services/telegramService.js';
import { clienteIdDalJwt, richiediRuolo } from '../util/authorization.js';
import { campoOrdinamento, creaMetaPaginazione, leggiPaginazione } from '../util/paginazione.js';
import { rischioAmlDichiarato } from '../domain/rischioAml.js';
import { apriSegretiTenant } from '../util/segretiStudio.js';

// ─── DETTAGLIO CLIENTE & MAGIC LINK (coda dell'ex blocco ARTICOLI) ──
export async function registraRotteClienti(server: FastifyInstance, app: AppPort): Promise<void> {
  // Toglie le credenziali dal blob dei referenti e restituisce il resto così com'è: la forma dei
  // campi non si conosce (arriva dal DB o da un `.passthrough()`), quindi `unknown` e non `any`.
  const sanitizzaReferenti = (valore: unknown): Record<string, unknown> => {
    if (!valore || typeof valore !== 'object' || Array.isArray(valore)) return {};
    const { passwordHash: _passwordHash, password: _password, ...referenti } = valore as Record<string, unknown>;
    return referenti;
  };

  const serializzaCliente = (cliente: any) => {
    const referenti = sanitizzaReferenti(cliente.referentiJson);
    const { passwordHash: _passwordHash, password: _password, ...clienteSicuro } = cliente;
    return {
      ...referenti,
      ...clienteSicuro,
      referentiJson: referenti,
      email: cliente.email || referenti.email || '',
      hasPassword: Boolean(cliente.passwordHash),
      codiceFiscale: cliente.codiceFiscale || referenti.codiceFiscale || referenti.codFisc,
      codFisc: cliente.codiceFiscale || referenti.codiceFiscale || referenti.codFisc,
      sdiCode: cliente.sdiCode || referenti.sdiCode || referenti.codiceSdi || '',
      codiceSdi: cliente.sdiCode || referenti.sdiCode || referenti.codiceSdi || '',
      iban: cliente.iban || referenti.iban,
      piva: cliente.piva || referenti.piva,
      sedeLegale: cliente.sedeLegale || referenti.sedeLegale,
      giurisdizione: cliente.giurisdizione || referenti.giurisdizione,
      // Senza una classe scritta il cliente è «non valutato» (titolare, 28/11/2026), non «medio».
      rischioAml: rischioAmlDichiarato(cliente.rischioAml, referenti.rischioAml),
      ubo: cliente.ubo || referenti.ubo,
      fontePatrimonio: cliente.fontePatrimonio || referenti.fontePatrimonio,
      dataKyc: cliente.dataKyc || referenti.dataKyc,
      documentoTipo: cliente.documentoTipo || referenti.documentoTipo || null,
      documentoNumero: cliente.documentoNumero || referenti.documentoNumero || null,
      dataNascita: cliente.dataNascita || referenti.dataNascita || null,
      luogoNascita: cliente.luogoNascita || referenti.luogoNascita || null,
      indirizzoResidenza: cliente.indirizzoResidenza || referenti.indirizzoResidenza || null,
      indirizzoAlloggio: cliente.indirizzoAlloggio || referenti.indirizzoAlloggio || null,
    };
  };

  server.get<{ Params: { id: string } }>('/clienti/:id', async (req, reply) => {
    if (req.ruolo === 'cliente') {
      const clienteId = clienteIdDalJwt(req.user);
      if (!clienteId || req.params.id !== clienteId) {
        return reply.code(404).send({ errore: 'Cliente non trovato' });
      }
    }
    try {
      const c = await prisma.cliente.findFirst({
        where: { id: req.params.id, tenantId: req.tenantId },
      });
      if (c) return reply.send(serializzaCliente(c));
      if (req.ruolo === 'cliente') return reply.code(404).send({ errore: 'Cliente non trovato' });
      return app.getCliente(req.params.id);
    } catch {
      if (req.ruolo === 'cliente') return reply.code(503).send({ errore: 'Anagrafica non disponibile' });
      return app.getCliente(req.params.id);
    }
  });

  server.post<{ Params: { id: string }; Body: { email?: string } }>('/clienti/:id/magic-link', async (req, reply) => {
    if (!richiediRuolo(req, reply, ['advisor', 'super_admin'])) return reply;
    const tenantId = req.tenantId as string;

    try {
      const cliente = await prisma.cliente.findUnique({ where: { id: req.params.id } });
      if (!cliente) {
        return reply.code(404).send({ errore: 'Cliente non trovato' });
      }

      const toEmail = req.body?.email?.trim();
      if (!toEmail) {
        return reply.code(400).send({ errore: "Indirizzo email del destinatario obbligatorio" });
      }

      const magicToken = generateMagicToken(cliente.id);
      const scadenza = new Date(Date.now() + GIORNI_VALIDITA_MAGIC_LINK * 24 * 60 * 60 * 1000);

      await prisma.magicLink.create({
        data: {
          tenantId,
          clienteId: cliente.id,
          tokenHash: hashMagicToken(magicToken),
          scadenza,
          email: toEmail,
        },
      });

      const magicUrl = `${baseUrlApplicazione()}/portal?magic_token=${magicToken}`;

      const tenant = apriSegretiTenant(await prisma.tenant.findUnique({ where: { id: tenantId } }));
      const customSmtp = tenant?.smtpHost && tenant?.smtpUser && tenant?.smtpPass ? {
        host: tenant.smtpHost,
        servername: tenant.smtpServername || undefined,
        port: tenant.smtpPort || 465,
        secure: tenant.smtpSecure ?? true,
        user: tenant.smtpUser,
        pass: tenant.smtpPass,
        fromEmail: tenant.smtpFromEmail || tenant.smtpUser,
        fromName: tenant.smtpFromName || tenant.ragioneSociale || 'BluMan Advisory',
      } : undefined;

      const esitoInvio = await sendMagicLinkEmail(toEmail, cliente.nome, magicUrl, customSmtp);
      await recordAudit({
        tenantId,
        azione: 'MAGIC_LINK_GENERATO',
        entita: cliente.nome,
        dettagli: `Generato Magic Link per l'accesso passwordless del cliente (${toEmail}), valido fino al ${scadenza.toISOString()}`,
        ipAddress: req.ip,
      });

      // `sent: false` da solo non dice niente a chi sta guardando lo schermo: il motivo
      // dell'invio mancato arriva insieme, così l'operatore sa se deve correggere le
      // impostazioni della casella o mandare il link a mano.
      return {
        ok: true,
        sent: esitoInvio.ok,
        erroreInvio: esitoInvio.ok ? undefined : esitoInvio.errore,
        magicUrl,
        magicToken,
        scadenza: scadenza.toISOString(),
      };
    } catch (err: any) {
      req.log.error({ tenantId: req.tenantId, err: err instanceof Error ? err.message : err }, 'POST /clienti/:id/magic-link — errore generazione magic link');
      return reply.code(500).send({ errore: err.message || 'Errore generazione Magic Link' });
    }
  });

  // ─── ANAGRAFICA CLIENTI ERP API (§2, §14) ─────────────────────────
  server.get('/clienti', async (req, reply) => {
    const tenantId = req.tenantId;
    const paginazione = leggiPaginazione(req.query);
    if (paginazione.paginata && 'errore' in paginazione) {
      return reply.code(400).send({ errore: paginazione.errore });
    }

    try {
      if (!paginazione.paginata) {
        const clienti = await prisma.cliente.findMany({ where: { tenantId }, orderBy: { createdAt: 'desc' } });
        return clienti.map(serializzaCliente);
      }

      const { page, limit, search, sortBy, sortOrder, tipo, portale, skip } = paginazione.parametri;
      const campo = campoOrdinamento(sortBy, ['createdAt', 'nome', 'tipo', 'rischioAml'] as const, 'createdAt');
      if (!campo) return reply.code(400).send({ errore: 'Campo di ordinamento clienti non valido' });
      const tipiConsentiti = ['company', 'individual'] as const;
      if (tipo && !tipiConsentiti.includes(tipo as typeof tipiConsentiti[number])) {
        return reply.code(400).send({ errore: 'Tipo cliente non valido' });
      }
      const where = {
        tenantId,
        ...(tipo ? { tipo: tipo as typeof tipiConsentiti[number] } : {}),
        // `passwordHash` è la stessa colonna da cui `serializzaCliente` ricava `hasPassword`,
        // quindi il filtro e la pastiglia che l'operatore vede non possono divergere.
        ...(portale === 'con' ? { passwordHash: { not: null } } : {}),
        ...(portale === 'senza' ? { passwordHash: null } : {}),
        ...(search ? {
          OR: [
            { nome: { contains: search, mode: 'insensitive' as const } },
            { email: { contains: search, mode: 'insensitive' as const } },
            { piva: { contains: search, mode: 'insensitive' as const } },
            { codiceFiscale: { contains: search, mode: 'insensitive' as const } },
          ],
        } : {}),
      };
      const [clienti, totale, societa, persone, senzaPortale] = await Promise.all([
        prisma.cliente.findMany({ where, skip, take: limit, orderBy: { [campo]: sortOrder } }),
        prisma.cliente.count({ where }),
        prisma.cliente.count({ where: { ...where, tipo: 'company' } }),
        prisma.cliente.count({ where: { ...where, tipo: 'individual' } }),
        // Come gli altri due, contato DENTRO i filtri attivi: i quattro riquadri in alto restano
        // coerenti fra loro invece di mescolare «tutti» e «quelli filtrati».
        prisma.cliente.count({ where: { ...where, passwordHash: null } }),
      ]);
      return reply.send({
        data: clienti.map(serializzaCliente),
        meta: creaMetaPaginazione(page, limit, totale),
        riepilogo: { societa, persone, senzaPortale },
      });
    } catch (err: any) {
      if (paginazione.paginata) {
        return reply.code(503).send({ errore: err?.message || 'Database clienti non raggiungibile' });
      }
      return (await app.listaClienti()) || [];
    }
  });

  server.post('/clienti', async (req, reply) => {
    const tenantId = req.tenantId;
    const parseResult = CreaClienteSchema.safeParse(req.body || {});
    if (!parseResult.success) {
      return reply.code(400).send({ errore: parseResult.error.issues[0]?.message || 'Dati cliente non validi' });
    }
    const b = parseResult.data;

    const referentiObj = sanitizzaReferenti(b.referentiJson
      ? (typeof b.referentiJson === 'string' ? JSON.parse(b.referentiJson) : b.referentiJson)
      : {
          capitale: b.capitale,
          regImprese: b.regImprese,
          indirizzo: b.indirizzo,
          citta: b.citta,
          cap: b.cap,
          nazione: b.nazione,
          pec: b.pec,
          telefono: b.telefono,
          email: b.email,
          regimeFiscale: b.regimeFiscale,
        });

    const clientEmail = b.email ? b.email.trim().toLowerCase() : (referentiObj?.email ? String(referentiObj.email).trim().toLowerCase() : null);
    // Il cellulare non veniva scritto in colonna da nessuna delle due rotte: la scheda cliente
    // lo inviava, finiva solo dentro `referentiJson`, e `cliente.cellulare` restava NULL per
    // tutti. Conseguenza: il canale WhatsApp del portale risultava indisponibile con il motivo
    // «Nessun cellulare in anagrafica» anche per chi il numero ce l'aveva.
    const clientCellulare = pulisciRecapito(b.cellulare) ?? pulisciRecapito(referentiObj?.cellulare) ?? pulisciRecapito(referentiObj?.whatsapp);
    // Stessa storia, peggiore: `telegramChatId` era letto da quattro punti — l'OTP di firma, la
    // scheda cliente, i webhook e `recapitiCliente` — e non lo scriveva nessuno. Il campo del
    // form salvava uno `@username`, che `sendMessage` rifiuta: il canale risultava configurato
    // in anagrafica e restava per sempre indisponibile all'invio. Qui si tiene solo ciò che
    // `chatIdTelegram` riconosce come chat id; un username non diventa una chat id inventata.
    // `telegram` è un alias storico di `telegramChatId`, e i campi di `referentiObj` sono
    // `unknown` (è un blob JSON): `chatIdTelegram` fa comunque `String(valore ?? '')`, quindi i
    // cast non cambiano il comportamento, solo il tipo — che senza sarebbe `any`.
    const clientTelegramChatId = chatIdTelegram(b.telegramChatId)
      ?? chatIdTelegram(referentiObj?.telegramChatId as string | null | undefined)
      ?? chatIdTelegram(b.telegram as string | null | undefined)
      ?? chatIdTelegram(referentiObj?.telegram as string | null | undefined);
    const passwordHash = b.password ? hashPassword(b.password) : null;

    try {
      const cliente = await prisma.cliente.create({
        data: {
          tenantId,
          nome: b.nome,
          tipo: b.tipo,
          email: clientEmail,
          cellulare: clientCellulare,
          telegramChatId: clientTelegramChatId,
          canaleOtpPreferito: canaleOtpValido(b.canaleOtpPreferito) ? b.canaleOtpPreferito : null,
          passwordHash,
          piva: b.piva || null,
          codiceFiscale: b.codiceFiscale || b.codFisc || null,
          giurisdizione: b.giurisdizione || null,
          sedeLegale: b.sedeLegale || b.sede || null,
          sdiCode: b.sdiCode || b.codiceSdi || null,
          // Regime IVA in colonna, non nel blob referentiJson: qui lo legge `emettiFattura`.
          // `?? null` e non `|| null`, perché 0 è un'aliquota valida (esente) e `||` la scarterebbe.
          aliquotaIvaDefault: b.aliquotaIvaDefault ?? null,
          naturaEsenzioneDefault: b.naturaEsenzioneDefault || null,
          iban: b.iban || null,
          // Un cliente nuovo parte «non valutato»: la classe la sceglie una persona.
          rischioAml: rischioAmlDichiarato(b.rischioAml),
          ubo: b.ubo || null,
          fontePatrimonio: b.fontePatrimonio || null,
          dataKyc: b.dataKyc || null,
          documentoTipo: b.documentoTipo || null,
          documentoNumero: b.documentoNumero || null,
          dataNascita: b.dataNascita || null,
          luogoNascita: b.luogoNascita || null,
          indirizzoResidenza: b.indirizzoResidenza || null,
          indirizzoAlloggio: b.indirizzoAlloggio || null,
          referentiJson: referentiObj,
        },
      });
      await recordAudit({
        tenantId,
        userId: req.userId,
        ruolo: req.ruolo,
        azione: 'CLIENTE_CREATO',
        entita: cliente.nome,
        dettagli: `Creata anagrafica cliente ERP ${cliente.nome} (P.IVA: ${cliente.piva || 'N/D'})`,
        ipAddress: req.ip,
      });
      return reply.code(201).send(serializzaCliente(cliente));
    } catch (err: any) {
      // Database non raggiungibile: si crea il cliente sulla porta applicativa, così il
      // resto del flusso (progetto → preventivo → esecuzione) resta percorribile.
      try {
        const cliente = await app.creaCliente({ nome: b.nome, tipo: b.tipo });
        return reply.code(201).send({ ...referentiObj, ...cliente });
      } catch {
        req.log.error({ tenantId: req.tenantId, err: err instanceof Error ? err.message : err }, 'POST /clienti — errore creazione DB');
        return reply.code(500).send({ errore: err.message || 'Errore salvataggio cliente' });
      }
    }
  });

  server.put<{ Params: { id: string } }>('/clienti/:id', async (req, reply) => {
    const tenantId = req.tenantId;
    const { id } = req.params;
    const grezzo = req.body;
    // Le credenziali non fanno parte dell'anagrafica generica: altrimenti un ruolo che può
    // aggiornare i dati del cliente potrebbe anche prenderne il controllo. Il reset passa
    // esclusivamente dalla rotta dedicata, riservata ad advisor e super_admin. Il controllo
    // sta sul corpo grezzo, prima dello schema: così il rifiuto ha il suo messaggio dedicato
    // anche quando la password è più corta di quanto lo schema ammetterebbe.
    if (grezzo && typeof grezzo === 'object' && Object.prototype.hasOwnProperty.call(grezzo, 'password')) {
      return reply.code(400).send({
        errore: 'La password può essere modificata solo tramite la procedura dedicata.',
      });
    }

    // Guardia di forma al bordo: tipi e lunghezze sui campi noti (vedi `AggiornaClienteSchema`).
    // L'handler continua a leggere `b` grezzo per i campi referente — `.passthrough()` li conserva.
    const parseAgg = AggiornaClienteSchema.safeParse(grezzo || {});
    if (!parseAgg.success) {
      return reply.code(400).send({ errore: parseAgg.error.issues[0]?.message || 'Dati cliente non validi' });
    }
    const b = parseAgg.data;

    const referentiObj = sanitizzaReferenti(b.referentiJson !== undefined
      ? (typeof b.referentiJson === 'string' ? JSON.parse(b.referentiJson) : b.referentiJson)
      : {
          capitale: b.capitale,
          regImprese: b.regImprese,
          indirizzo: b.indirizzo,
          citta: b.citta,
          cap: b.cap,
          nazione: b.nazione,
          pec: b.pec,
          telefono: b.telefono,
          email: b.email,
          regimeFiscale: b.regimeFiscale,
        });

    const clientEmail = b.email !== undefined
      ? (b.email ? b.email.trim().toLowerCase() : null)
      : (referentiObj?.email ? String(referentiObj.email).trim().toLowerCase() : undefined);

    // Stesso ragionamento della creazione: il numero arriva in colonna, non solo nel JSON.
    // `undefined` quando la richiesta non parla di cellulare, così una modifica parziale non
    // cancella un numero già registrato.
    const clientCellulare = b.cellulare !== undefined
      ? pulisciRecapito(b.cellulare)
      : (pulisciRecapito(referentiObj?.cellulare) ?? pulisciRecapito(referentiObj?.whatsapp) ?? undefined);

    // Come per il cellulare: `undefined` quando la richiesta non parla di Telegram, così una
    // modifica parziale non cancella una chat id già registrata. Un valore presente ma non
    // numerico diventa `null`, che è il modo di dire «toglila»: lasciare la vecchia
    // significherebbe continuare a spedire a una chat che l'operatore ha appena svuotato.
    const clientTelegramChatId = (b.telegramChatId !== undefined || b.telegram !== undefined)
      ? chatIdTelegram((b.telegramChatId ?? b.telegram) as string | null | undefined)
      : (chatIdTelegram(referentiObj?.telegramChatId as string | null | undefined)
        ?? chatIdTelegram(referentiObj?.telegram as string | null | undefined)
        ?? undefined);

    try {
      const updated = await prisma.cliente.update({
        where: { id },
        data: {
          nome: b.nome !== undefined ? b.nome : undefined,
          tipo: b.tipo !== undefined ? b.tipo : undefined,
          email: clientEmail,
          cellulare: clientCellulare,
          telegramChatId: clientTelegramChatId,
          canaleOtpPreferito: canaleOtpValido(b.canaleOtpPreferito) ? b.canaleOtpPreferito : undefined,
          piva: b.piva !== undefined ? b.piva : undefined,
          codiceFiscale: b.codiceFiscale !== undefined ? b.codiceFiscale : (b.codFisc !== undefined ? b.codFisc : undefined),
          giurisdizione: b.giurisdizione !== undefined ? b.giurisdizione : undefined,
          sedeLegale: b.sedeLegale !== undefined ? b.sedeLegale : (b.sede !== undefined ? b.sede : undefined),
          sdiCode: b.sdiCode !== undefined ? b.sdiCode : (b.codiceSdi !== undefined ? b.codiceSdi : undefined),
          // Aggiornamento parziale: si tocca il regime IVA solo se il corpo ne parla. `undefined`
          // lascia il valore com'è, così un salvataggio che non riguarda l'IVA non la azzera.
          aliquotaIvaDefault: b.aliquotaIvaDefault !== undefined ? b.aliquotaIvaDefault : undefined,
          naturaEsenzioneDefault: b.naturaEsenzioneDefault !== undefined ? b.naturaEsenzioneDefault : undefined,
          iban: b.iban !== undefined ? b.iban : undefined,
          rischioAml: b.rischioAml !== undefined ? b.rischioAml : undefined,
          ubo: b.ubo !== undefined ? b.ubo : undefined,
          fontePatrimonio: b.fontePatrimonio !== undefined ? b.fontePatrimonio : undefined,
          dataKyc: b.dataKyc !== undefined ? b.dataKyc : undefined,
          documentoTipo: b.documentoTipo !== undefined ? b.documentoTipo : undefined,
          documentoNumero: b.documentoNumero !== undefined ? b.documentoNumero : undefined,
          dataNascita: b.dataNascita !== undefined ? b.dataNascita : undefined,
          luogoNascita: b.luogoNascita !== undefined ? b.luogoNascita : undefined,
          indirizzoResidenza: b.indirizzoResidenza !== undefined ? b.indirizzoResidenza : undefined,
          indirizzoAlloggio: b.indirizzoAlloggio !== undefined ? b.indirizzoAlloggio : undefined,
          referentiJson: referentiObj,
        },
      });
      await recordAudit({
        tenantId,
        userId: req.userId,
        ruolo: req.ruolo,
        azione: 'CLIENTE_AGGIORNATO',
        entita: updated.nome,
        dettagli: `Aggiornati dati legali/fiscali cliente ${updated.nome} (P.IVA: ${updated.piva})`,
        ipAddress: req.ip,
      });
      return reply.send(serializzaCliente(updated));
    } catch (err: any) {
      req.log.error({ tenantId: req.tenantId, err: err instanceof Error ? err.message : err }, 'PATCH /clienti/:id — errore aggiornamento DB');
      return reply.code(500).send({ errore: err.message || 'Errore aggiornamento cliente' });
    }
  });

  server.post<{ Params: { id: string } }>('/clienti/:id/reset-password', async (req, reply) => {
    if (!richiediRuolo(req, reply, ['advisor', 'super_admin'])) return reply;
    const tenantId = req.tenantId as string;
    const { id } = req.params;

    try {
      const cliente = await prisma.cliente.findFirst({ where: { id, tenantId } });
      if (!cliente) {
        return reply.code(404).send({ errore: 'Cliente non trovato' });
      }

      const nuovaPassword = generaPasswordTemporanea();
      const nuovoHash = hashPassword(nuovaPassword);

      await prisma.$transaction(async (tx) =>
        conContestoInTransazione(tx, async () => {
          await tx.cliente.update({
            where: { id },
            data: {
              passwordHash: nuovoHash,
              sessionVersion: { increment: 1 },
            },
          });
          await tx.magicLink.updateMany({
            where: { clienteId: id, usatoAt: null },
            data: { usatoAt: new Date() },
          });
        }),
      );

      const ref = cliente.referentiJson && typeof cliente.referentiJson === 'object'
        ? (cliente.referentiJson as Record<string, unknown>)
        : {};
      const destEmail = cliente.email || (typeof ref.email === 'string' ? ref.email : undefined);

      let emailInviata = false;
      let erroreInvioEmail: string | undefined;
      if (destEmail) {
        try {
          const tenant = apriSegretiTenant(await prisma.tenant.findUnique({ where: { id: tenantId } }));
          const customSmtp = tenant?.smtpHost && tenant?.smtpUser && tenant?.smtpPass ? {
            host: tenant.smtpHost,
            servername: tenant.smtpServername || undefined,
            port: tenant.smtpPort || 465,
            secure: tenant.smtpSecure ?? true,
            user: tenant.smtpUser,
            pass: tenant.smtpPass,
            fromEmail: tenant.smtpFromEmail || tenant.smtpUser,
            fromName: tenant.smtpFromName || tenant.ragioneSociale || 'BluMan Advisory',
          } : undefined;
          const portalUrl = `${baseUrlApplicazione()}/portal`;
          const esitoCredenziali = await sendClientCredentialsEmail(destEmail, cliente.nome, nuovaPassword, portalUrl, customSmtp);
          emailInviata = esitoCredenziali.ok;
          erroreInvioEmail = esitoCredenziali.errore;
        } catch (err: any) {
          console.warn('Invio email credenziali fallito:', err);
          erroreInvioEmail = err?.message || 'errore inatteso durante l\'invio';
        }
      }

      await recordAudit({
        tenantId,
        azione: 'CLIENTE_PASSWORD_RIGENERATA',
        entita: cliente.nome,
        dettagli: `Rigenerata password di accesso per il cliente ${cliente.nome} (${destEmail || 'nessuna email'})`,
        ipAddress: req.ip,
      });

      return reply.send({
        ok: true,
        passwordChiaro: nuovaPassword,
        emailInviata,
        erroreInvioEmail,
        email: destEmail || '',
      });
    } catch (err: any) {
      req.log.error({ tenantId: req.tenantId, err: err instanceof Error ? err.message : err }, 'POST /clienti/reset-password — errore DB');
      return reply.code(500).send({ errore: err.message || 'Errore generazione credenziali cliente' });
    }
  });

  server.delete<{ Params: { id: string } }>('/clienti/:id', async (req, reply) => {
    // Eliminare un cliente è distruttivo: lo possono fare solo advisor e super_admin, come per
    // magic-link e reset-password. Senza questo guard, con la matrice `clients` a default permissivo,
    // un collaboratore poteva cancellare qualunque cliente dello studio (la RLS ferma solo il
    // cross-tenant, non l'autorizzazione dentro lo studio).
    if (!richiediRuolo(req, reply, ['advisor', 'super_admin'])) return reply;
    const { id } = req.params;
    try {
      await prisma.cliente.delete({ where: { id } });
      return reply.send({ ok: true, id });
    } catch (err: any) {
      return reply.code(500).send({ errore: err.message || 'Errore eliminazione cliente' });
    }
  });
}
