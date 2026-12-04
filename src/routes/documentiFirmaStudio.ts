// Rotte firma studio e revisione documenti: la sottoscrizione da parte dello studio
// (§ firma-studio, 4 modalità legali SES/FEA/FEQ/scansionata), il caricamento di nuove
// versioni (§WF-DOC) e le richieste di modifica del cliente.
//
// Estratte da `src/routes/documenti.ts` (split dei monoliti, settembre 2026) SENZA cambio
// di comportamento: stesse identiche implementazioni, solo spostate. Il file d'origine era
// a ~1330 righe, sopra la soglia obbligatoria della regola 8 (split pianificato da 800):
// il mestiere della sottoscrizione lato studio è distinto dalla gestione del fascicolo
// (upload, pubblicazione, sblocco, archiviazione), e i due blocchi non condividono logica
// oltre al modello `documento`.
// `registraRotteDocumentiFirmaStudio` viene chiamata DENTRO il wrapper
// `server.register(...)` di `buildServer`, quindi il rate-limit e l'hook auth
// onRequest continuano ad applicarsi esattamente come prima (stesso contesto di
// incapsulamento, nessuna nuova barriera).

import { createHash, randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import type { FastifyInstance } from 'fastify';
import { prisma, conContestoInTransazione } from '../util/prismaClient.js';
import { uploadDocumento, leggiFileArchivio } from '../services/storageService.js';
import { scanFileBuffer } from '../services/securityScanner.js';
import { fileContieneFirmaDigitale } from '../services/firmaFileValidazione.js';
import { notificaCliente } from '../services/notificheService.js';
import { recordAudit, ipReale, normalizzaGrafometrica } from '../util/serverHelpers.js';
import { generaCopiaFirmata } from '../services/copiaFirmata.js';
import { segnaDocumentoFirmato, generaVerbaleDiFirma } from '../services/effettiFirma.js';
import { marcaTemporaleFirma } from '../services/marcaTemporaleService.js';
import { verificaOtp, sigilloHmac } from '../services/otpService.js';
import { archiviaLetteraIncaricoControfirmata, leggiSnapshotLettera, utenteTitolareStudio } from '../services/letteraIncarico.js';

/** L'admin del tenant (`advisor`) e il `super_admin` possono superare il blocco dei firmati. */
function puoSbloccareDocumentoFirmato(ruolo?: string): boolean {
  return ruolo === 'advisor' || ruolo === 'super_admin';
}

/**
 * Firmare a nome dello studio impegna lo studio: è funzione da titolare, non un permesso
 * documenti generico. Oggi l'insieme coincide con quello di `puoSbloccareDocumentoFirmato`,
 * ma sono due decisioni distinte (sbloccare un atto firmato / impegnare lo studio) e restano
 * due funzioni distinte: se domani una delle due cambia, l'altra non deve seguirla per caso.
 * Decisione del titolare del 03/10/2026 — `docs/storico/piano-firma-legale-ses-fea-feq.md` §8.2.
 */
function puoFirmarePerLoStudio(ruolo?: string): boolean {
  return ruolo === 'advisor' || ruolo === 'super_admin';
}

export async function registraRotteDocumentiFirmaStudio(server: FastifyInstance): Promise<void> {
  server.post<{
    Params: { id: string };
    Body: {
      modalita: 'grafometrica' | 'fea_otp' | 'manuale_scansionata' | 'qualificata_esterna';
      firmaGrafometricaPng?: string;
      otp?: string;
      ruoloDichiarato?: string;
      filename?: string;
      contentBase64?: string;
    };
  }>('/documenti/:id/firma-studio', async (req, reply) => {
    const tenantId = req.tenantId;
    // Firmare a nome dello studio impegna lo studio. Fino al 03/10/2026 qui si bloccava solo il
    // ruolo `cliente`: bastava che un admin concedesse `documents:write` in matrice perché un
    // collaboratore firmasse a nome dello studio (piano firma §8.2).
    if (!puoFirmarePerLoStudio(req.ruolo)) {
      return reply.code(403).send({ errore: "Solo l'amministratore dello studio può firmare a nome dello studio." });
    }

    const { id } = req.params;
    const { modalita, firmaGrafometricaPng, otp, ruoloDichiarato, filename, contentBase64 } = req.body || {};

    if (!['grafometrica', 'fea_otp', 'manuale_scansionata', 'qualificata_esterna'].includes(modalita)) {
      return reply.code(400).send({
        errore: 'Modalità di firma non valida. Ammesse: grafometrica, fea_otp, manuale_scansionata, qualificata_esterna.',
      });
    }

    try {
      const doc = await prisma.documento.findFirst({
        where: { id, tenantId },
        include: {
          progetto: { select: { id: true, clienteId: true, nome: true } },
          microvoceProgetto: { select: { id: true, nome: true, moduloProgetto: { select: { progetto: { select: { id: true, clienteId: true, nome: true } } } } } },
        },
      });
      if (!doc) return reply.code(404).send({ errore: 'Documento non trovato.' });

      const lettera = doc.tipo === 'firmato' ? leggiSnapshotLettera(doc.contenutoBlocchiJson) : null;
      if (doc.tipo === 'verbale_firma' || (doc.tipo === 'firmato' && !lettera)) {
        return reply.code(409).send({ errore: 'Questa copia o verbale non si può controfirmare. Per i documenti del Vault usa il documento originale.' });
      }
      if (lettera) {
        if (!await utenteTitolareStudio(tenantId, req.userId)) {
          return reply.code(403).send({ errore: 'Solo il titolare configurato nelle impostazioni dello studio può controfirmare la proposta.' });
        }
        if (doc.isArchiviato || doc.statoDoc !== 'firmato' || !doc.progettoId) {
          return reply.code(409).send({ errore: 'Questa lettera non è disponibile per la controfirma.' });
        }
        if (modalita !== 'grafometrica') {
          return reply.code(400).send({ errore: 'Per controfirmare la proposta, apponi la firma grafica nella finestra di firma.' });
        }
      }

      const clienteId = doc.progetto?.clienteId || doc.microvoceProgetto?.moduloProgetto?.progetto?.clienteId;
      if (!clienteId) {
        return reply.code(400).send({ errore: 'Impossibile determinare il cliente collegato al fascicolo del documento.' });
      }

      // §WF-DOC — le stesse guardie del percorso cliente (`routes/firma.ts`,
      // `improntaDocumentoDelFascicolo`): il documento si firma quando è pubblicato, non mentre
      // lo studio lo sta ancora scrivendo. Senza queste, lo studio poteva apporre la propria
      // firma su una bozza mai pubblicata — e il sigillo che ne usciva sarebbe stato autentico,
      // quindi peggio di una firma mancante: avrebbe attestato il consenso su un testo in
      // lavorazione (piano firma §8.3).
      if (doc.statoDoc === 'bozza') {
        return reply.code(409).send({ errore: 'Il documento è ancora una bozza: non è firmabile finché non viene pubblicato.' });
      }
      if (doc.statoDoc === 'in_revisione') {
        return reply.code(409).send({
          errore:
            'Per questo documento è aperta una richiesta di modifica: la firma si potrà apporre sulla nuova versione, ' +
            'quando lo studio la pubblica.',
        });
      }
      if (doc.statoScansione === 'infetto') {
        return reply.code(400).send({ errore: 'Il controllo antivirus ha bloccato questo file: non è firmabile.' });
      }
      if (doc.statoScansione === 'in_corso') {
        return reply.code(409).send({ errore: 'Il controllo antivirus su questo file non è ancora finito: riprova fra poco.' });
      }

      // Il nome del cliente serve al verbale di firma (è l'atto che dice chi ha firmato cosa).
      const clienteAnagrafica = await prisma.cliente.findFirst({
        where: { id: clienteId, tenantId },
        select: { nome: true },
      });
      const clienteNome = clienteAnagrafica?.nome ?? '';

      // Anti ri-firma (§WF-DOC): lo studio firma una volta sola. La controfirma del cliente resta
      // ammessa (flusso bidirezionale); una seconda firma studio duplicherebbe la riga e il sigillo.
      // La guardia legge la PARTE e non `tipoFirma` (§8.1): con `tipoFirma: 'studio'` la firma
      // dello studio via file — che scrive `tipoFirma: modalita` — non veniva vista, e se ne
      // poteva apporre una seconda.
      const giaFirmataStudio = await prisma.firmaElettronica.findFirst({
        where: { tenantId, ambito: 'documento_vault', riferimentoId: id, parte: 'studio' },
        select: { id: true },
      });
      if (giaFirmataStudio) {
        return reply.code(409).send({ errore: 'Questo documento risulta già firmato dallo studio: non si firma due volte.' });
      }

      const utente = await prisma.user.findUnique({
        where: { id: req.userId },
        select: { id: true, nome: true, email: true, ruolo: true },
      });
      if (lettera && !utente) return reply.code(403).send({ errore: 'Account del titolare non disponibile.' });
      const firmatarioNome = utente?.nome || utente?.email || 'Professionista Studio';
      const firmatarioRuolo = lettera
        ? 'Titolare dello studio'
        : ruoloDichiarato?.trim() || (utente?.ruolo === 'advisor' ? 'Senior Legal & Tax Advisor' : 'Professionista Incaricato');

      // Impronta del documento per il sigillo: SHA-256 del CONTENUTO reale del file (come il flusso
      // cliente, firma.ts), non della stringa dell'URL. Fail-closed come il cliente: un sigillo con
      // l'impronta sbagliata è peggio di una firma non apposta (rilievo audit §05, regola 7).
      const contenutoDoc = await leggiFileArchivio(doc.fileUrl);
      if (!contenutoDoc || contenutoDoc.length === 0) {
        return reply.code(502).send({ errore: "Il file del documento non è leggibile dall'archivio: la firma non può essere apposta." });
      }
      const docHash = createHash('sha256').update(contenutoDoc).digest('hex');

      const firmaCliente = lettera ? await prisma.firmaElettronica.findFirst({
        where: {
          id: lettera.firmaClienteId, tenantId, clienteId, parte: 'cliente', ambito: 'engagement_letter',
          riferimentoId: doc.progettoId, fileFirmatoUrl: doc.fileUrl, fileFirmatoHash: docHash,
        },
      }) : null;
      if (lettera && !firmaCliente) {
        return reply.code(409).send({ errore: 'La copia archiviata non corrisponde alla firma del cliente. Non è stata apposta alcuna controfirma.' });
      }
      const docTitolo = firmaCliente?.documentoTitolo ?? doc.microvoceProgetto?.nome ?? doc.progetto?.nome ?? 'Documento';

      const signatureId = `BLU-STD-${Date.now()}-${randomUUID().slice(0, 8).toUpperCase()}`;
      // Un solo istante per tutta la firma: è quello che entra nel sigillo E quello che finisce
      // a database. Prima il digest e il record della firma si prendevano due `new Date()`
      // distinti, quindi il sigillo citava un istante diverso da quello che il verbale stampa.
      const firmatoAt = new Date();

      if (modalita === 'grafometrica' || modalita === 'fea_otp') {
        const grafometrica = normalizzaGrafometrica(firmaGrafometricaPng);
        if (!grafometrica) {
          return reply.code(400).send({ errore: 'Firma grafica obbligatoria.' });
        }

        let isFea = false;
        let codiceOtpRecordId: string | null = null;
        if (modalita === 'fea_otp') {
          if (!otp || !/^\d{6}$/.test(otp.trim())) {
            return reply.code(400).send({ errore: 'Codice OTP di 6 cifre obbligatorio per la Firma Avanzata (FEA).' });
          }
          const esitoVerifica = await verificaOtp(clienteId, otp.trim(), 'documento_vault_studio', id);
          if (!esitoVerifica.valido || !esitoVerifica.record) {
            return reply.code(400).send({ errore: esitoVerifica.motivo || 'Codice OTP errato o scaduto. Richiedine uno nuovo.' });
          }
          isFea = true;
          codiceOtpRecordId = esitoVerifica.record.id;
        }

        const valoreLegale = isFea ? 'fea' : 'ses';
        const standard = isFea ? 'eIDAS / FEA (CAD art. 20 c. 1-bis)' : 'eIDAS / SES (CAD art. 20)';
        const canaleVerificato = isFea ? 'OTP Verificato + Sessione Studio' : 'Sessione Studio Verificata (art. 20 CAD)';

        // Sigillo in HMAC-SHA256 con la chiave del server (come la firma cliente): una checksum
        // SHA-256 in chiaro non provava che avesse sigillato la piattaforma (rilievo audit §05).
        const sigilloDigest = sigilloHmac(`${signatureId}:${docHash}:${firmatarioNome}:${firmatoAt.toISOString()}`);

        const datiFirma: Prisma.FirmaElettronicaUncheckedCreateInput = {
          tenantId,
          clienteId,
          signatureId,
          tipoFirma: 'studio',
          // La parte, scritta nel dato (§8.1): da qui in poi chi legge non la deduce più
          // dalla stringa del meccanismo, che per la firma via file direbbe «cliente».
          parte: 'studio',
          sigilloDigest,
          ambito: 'documento_vault',
          riferimentoId: id,
          documentoTitolo: docTitolo,
          firmatarioNome,
          firmatarioRuolo,
          documentoHash: docHash,
          canaleVerificato,
          codiceOtpId: codiceOtpRecordId,
          ipAddress: ipReale(req),
          userAgent: req.headers['user-agent'] || null,
          firmaGrafometricaPng: grafometrica,
          standard,
          valoreLegale,
          firmatoAt,
        };
        const firma = lettera
          ? await prisma.$transaction(async (tx) => conContestoInTransazione(tx, async () => {
              const [originale] = await tx.$queryRaw<{ id: string }[]>`
                SELECT id FROM documento
                WHERE id = ${id} AND tenant_id = ${tenantId} AND file_url = ${doc.fileUrl}
                  AND NOT is_archiviato AND stato_doc = 'firmato'
                FOR UPDATE`;
              if (!originale || await tx.firmaElettronica.findFirst({
                where: { tenantId, ambito: 'documento_vault', riferimentoId: id, parte: 'studio' },
                select: { id: true },
              })) return null;
              return tx.firmaElettronica.create({ data: datiFirma });
            }))
          : await prisma.firmaElettronica.create({ data: datiFirma });
        if (!firma) return reply.code(409).send({ errore: 'La lettera è già controfirmata o non è più disponibile.' });

        // P1.2 — anche la firma dello studio ha la sua marca temporale: il sigillo è
        // l'HMAC che lega documento, firmatario e istante, e il token lo attesta.
        const marcaTemporale = await marcaTemporaleFirma(tenantId, firma);
        const datiVerbale = { tenantId, clienteId, clienteNome, firma, sigilloDigest, ambito: 'documento_vault', riferimentoId: id, marcaTemporale };

        // Ricomponi il PDF con la firma dello studio nello slot studio. Se fallisce la firma
        // resta valida: il guasto va nell'audit e la risposta lo dichiara.
        let copiaFirmata: Awaited<ReturnType<typeof generaCopiaFirmata>> = null;
        let erroreCopia: string | null = null;
        try {
          copiaFirmata = lettera && firmaCliente && doc.progettoId
            ? await archiviaLetteraIncaricoControfirmata({
                tenantId, progettoId: doc.progettoId, documentoId: id, userId: req.userId,
                snapshot: lettera, firmaCliente, firmaStudio: firma, verbaleStudio: await generaVerbaleDiFirma(datiVerbale),
              })
            : await generaCopiaFirmata({
                tenantId,
                documentoId: id,
                firma: {
                  signatureId,
                  firmatarioNome,
                  firmatoAt: firma.firmatoAt,
                  valoreLegale,
                  firmaGrafometricaPng: grafometrica,
                },
                sigilloDigest,
                slot: 'studio',
                userId: req.userId,
              });
        } catch (err) {
          erroreCopia = (err as Error)?.message ?? String(err);
          await recordAudit({
            tenantId, userId: req.userId, userEmail: utente?.email, ruolo: req.ruolo,
            azione: 'COPIA_FIRMATA_NON_GENERATA', entita: id, ipAddress: ipReale(req),
            dettagli: `Copia firmata non generata per ${signatureId} su «${docTitolo}»: ${erroreCopia}`,
          });
        }

        if (copiaFirmata && !lettera) {
          await prisma.firmaElettronica.update({
            where: { id: firma.id },
            data: { fileFirmatoUrl: copiaFirmata.url },
          });
        }

        await recordAudit({
          tenantId,
          userId: req.userId,
          userEmail: utente?.email,
          ruolo: req.ruolo,
          azione: 'DOCUMENTO_FIRMATO_STUDIO',
          entita: id,
          dettagli: `Firma studio (${valoreLegale.toUpperCase()}) ${signatureId} apposta da ${firmatarioNome} (${firmatarioRuolo}) su «${docTitolo}»`,
          ipAddress: ipReale(req),
        });

        // Gli stessi due effetti collaterali del percorso cliente (piano firma §8.3): senza,
        // `stato_doc` dichiarava il falso su un documento firmato dallo studio e di quell'atto
        // non esisteva il verbale umano-leggibile che l'atto del cliente ha.
        if (!lettera) {
          await segnaDocumentoFirmato(tenantId, id);
          await generaVerbaleDiFirma(datiVerbale);
        }

        return reply.send({
          ok: true,
          firma: {
            signatureId,
            firmatarioNome,
            firmatarioRuolo,
            firmatoAt: firma.firmatoAt,
            tipoFirma: 'studio',
            valoreLegale,
          },
          marcaTemporale,
          fileFirmatoUrl: copiaFirmata?.url ?? (lettera ? null : doc.fileUrl),
          ...(lettera && copiaFirmata ? { documentoFirmatoId: copiaFirmata.documentoId } : {}),
          ...(erroreCopia ? { copiaFirmataErrore: `Copia firmata non generata: ${erroreCopia}` } : {}),
        });
      }

      // Modalità manuale_scansionata o qualificata_esterna (upload file firmato)
      if (!contentBase64 || !filename) {
        return reply.code(400).send({ errore: 'File firmato (contentBase64 e filename) obbligatorio.' });
      }

      const buffer = Buffer.from(contentBase64.replace(/^data:[^;]+;base64,/, ''), 'base64');
      const esitoScan = scanFileBuffer(buffer, filename);
      if (!esitoScan.safe) {
        return reply.code(400).send({ errore: esitoScan.reason ?? 'File non valido o non ammesso.' });
      }

      // FEQ onesta (audit 21/09/2026): lato studio, come lato cliente, un file caricato come
      // firma qualificata esterna deve contenere davvero una firma digitale (PAdES o
      // PKCS#7/CAdES), non essere un PDF qualunque marcato FEQ.
      if (modalita === 'qualificata_esterna') {
        const esitoFirmaFile = fileContieneFirmaDigitale(buffer, filename);
        if (!esitoFirmaFile.firmato) {
          return reply.code(422).send({ errore: esitoFirmaFile.motivo });
        }
      }

      const fileHash = createHash('sha256').update(buffer).digest('hex');
      // Sigillo anche sul canale file: il verbale cita l'impronta che lega fra loro gli elementi
      // della firma, e senza di essa uscirebbe con un digest vuoto. Stessa costruzione del
      // canale grafometrico, con l'impronta del file caricato al posto di quella del documento.
      const sigilloDigest = sigilloHmac(`${signatureId}:${fileHash}:${firmatarioNome}:${firmatoAt.toISOString()}`);
      const slug = filename.replace(/[^a-zA-Z0-9._-]/g, '_');
      const caricato = await uploadDocumento(slug, buffer.toString('base64'), tenantId);
      if (!caricato.ok) {
        return reply.code(500).send({ errore: 'Impossibile salvare il file firmato.' });
      }

      const isFeq = modalita === 'qualificata_esterna';
      const valoreLegale = isFeq ? 'feq' : 'ses';
      const standard = isFeq ? 'eIDAS / FEQ (CAdES/PAdES)' : 'eIDAS / SES (Copia Scansionata)';
      const canaleVerificato = isFeq ? 'Firma Digitale Qualificata Esterna' : 'Copia Cartacea Controfirmata';

      const firma = await prisma.firmaElettronica.create({
        data: {
          tenantId,
          clienteId,
          signatureId,
          tipoFirma: modalita,
          // Qui `tipoFirma` resta il MECCANISMO (è quello che il verbale deve dichiarare) e la
          // parte va nella sua colonna: era proprio questa riga — canale «Firma Digitale
          // Qualificata Esterna», senza la parola «Studio» — a far classificare la firma dello
          // studio come firma del cliente nella copia firmata (§8.1).
          parte: 'studio',
          sigilloDigest,
          ambito: 'documento_vault',
          riferimentoId: id,
          documentoTitolo: docTitolo,
          firmatarioNome,
          firmatarioRuolo,
          documentoHash: docHash,
          fileFirmatoUrl: caricato.url,
          fileFirmatoHash: fileHash,
          canaleVerificato,
          ipAddress: ipReale(req),
          userAgent: req.headers['user-agent'] || null,
          standard,
          valoreLegale,
          firmatoAt,
        },
      });

      // P1.2 — stessa marca del ramo grafometrico, sul sigillo del file caricato.
      const marcaTemporale = await marcaTemporaleFirma(tenantId, firma);

      // Aggiorna o crea copia firmata
      const copiaEsistente = await prisma.documento.findFirst({
        where: { tenantId, documentoPadreId: id, tipo: 'firmato' },
      });
      if (copiaEsistente && copiaEsistente.id !== id && copiaEsistente.tipo === 'firmato') {
        await prisma.documento.update({
          where: { id: copiaEsistente.id },
          data: { fileUrl: caricato.url, filePdfUrl: caricato.url, scansionatoAt: new Date() },
        });
      } else {
        await prisma.documento.create({
          data: {
            tenantId,
            progettoId: doc.progettoId,
            microvoceProgettoId: doc.microvoceProgettoId,
            tipo: 'firmato',
            fileUrl: caricato.url,
            filePdfUrl: caricato.url,
            formatoOrigine: 'pdf',
            documentoPadreId: id,
            caricatoDa: req.userId,
            categoriaDoc: doc.categoriaDoc ?? 'generico',
            statoDoc: 'firmato',
            pubblicatoAt: new Date(),
            statoScansione: 'pulito',
            scansionatoAt: new Date(),
          },
        });
      }

      await recordAudit({
        tenantId,
        userId: req.userId,
        userEmail: utente?.email,
        ruolo: req.ruolo,
        azione: 'DOCUMENTO_FIRMATO_STUDIO',
        entita: id,
        dettagli: `Firma studio (${valoreLegale.toUpperCase()}) ${signatureId} con file ${filename} caricato da ${firmatarioNome}`,
        ipAddress: ipReale(req),
      });

      // Come il canale grafometrico: stato del documento e verbale (piano firma §8.3).
      await segnaDocumentoFirmato(tenantId, id);
      await generaVerbaleDiFirma({
        tenantId,
        clienteId,
        clienteNome,
        firma,
        sigilloDigest,
        ambito: 'documento_vault',
        riferimentoId: id,
        marcaTemporale,
      });

      return reply.send({
        ok: true,
        firma: {
          signatureId,
          firmatarioNome,
          firmatarioRuolo,
          firmatoAt: firma.firmatoAt,
          tipoFirma: modalita,
          valoreLegale,
        },
        marcaTemporale,
        fileFirmatoUrl: caricato.url,
      });
    } catch (err) {
      return reply.code(500).send({ errore: err instanceof Error ? err.message : 'Errore firma studio' });
    }
  });

  /**
   * POST /documenti/:id/nuova-versione — §WF-DOC
   * Carica una nuova versione del documento (es. v2 post revisione), mantenendo lo storico del documento padre.
   */
  server.post<{
    Params: { id: string };
    Body: {
      filename: string;
      contentBase64: string;
      categoriaDoc?: string;
      pubblicaSubito?: boolean;
    };
  }>('/documenti/:id/nuova-versione', async (req, reply) => {
    const tenantId = req.tenantId;
    const userId = req.userId as string | undefined;
    const { id } = req.params;
    const { filename, contentBase64, categoriaDoc, pubblicaSubito } = req.body;

    if (!filename || !contentBase64) {
      return reply.code(400).send({ errore: 'filename e contentBase64 sono obbligatori.' });
    }
    if (!userId) return reply.code(401).send({ errore: 'Sessione non valida.' });

    try {
      const docPadre = await prisma.documento.findFirst({
        where: { id, tenantId },
        include: {
          progetto: { select: { id: true, clienteId: true, nome: true } },
          microvoceProgetto: { select: { id: true, nome: true } },
        },
      });
      if (!docPadre) return reply.code(404).send({ errore: 'Documento originale non trovato.' });

      // §WF-DOC — su un atto firmato non si carica una v2 a piacere: prima l'admin dello studio
      // lo sblocca motivando. Senza questo controllo la versione sottoscritta dal cliente
      // verrebbe superata da un documento che il cliente non ha mai visto né approvato.
      if (docPadre.statoDoc === 'firmato' && !puoSbloccareDocumentoFirmato(req.ruolo)) {
        return reply.code(409).send({
          errore: 'Il documento è firmato dal cliente: per caricarne una nuova versione serve prima lo sblocco dell\'amministratore dello studio.',
        });
      }

      const buffer = Buffer.from(contentBase64.replace(/^data:[^;]+;base64,/, ''), 'base64');
      const esito = scanFileBuffer(buffer, filename);
      if (!esito.safe) {
        return reply.code(400).send({ errore: esito.reason ?? 'File non ammesso nel fascicolo.' });
      }

      const archiviato = await uploadDocumento(filename, contentBase64, tenantId);
      const nuovaVersione = (docPadre.versione || 1) + 1;
      const targetStato = pubblicaSubito ? 'pubblicato' : 'bozza';

      const nuovoDoc = await prisma.documento.create({
        data: {
          tenantId,
          progettoId: docPadre.progettoId,
          microvoceProgettoId: docPadre.microvoceProgettoId,
          tipo: docPadre.tipo,
          fileUrl: archiviato.url,
          versione: nuovaVersione,
          caricatoDa: userId,
          categoriaDoc: categoriaDoc || docPadre.categoriaDoc || 'generico',
          statoDoc: targetStato,
          pubblicatoAt: targetStato === 'pubblicato' ? new Date() : null,
          statoScansione: 'pulito',
          scansionatoAt: new Date(),
          documentoPadreId: docPadre.id,
        },
      });

      // Risolvi le richieste di modifica aperte sul padre
      await prisma.richiestaModificaDocumento.updateMany({
        where: { documentoId: docPadre.id, stato: 'aperta' },
        data: {
          stato: 'risolta',
          rispostoAt: new Date(),
          rispostaStudio: `Caricata nuova versione v${nuovaVersione}: ${filename}`,
        },
      });

      // §WF-DOC — «in_revisione: torna a bozza dopo upload v2», come dichiara lo schema.
      // Senza questo il padre restava `in_revisione` per sempre: il cliente continuava a
      // vederlo in elenco accanto alla v2 e con due righe aperte non si capiva quale fosse
      // il testo da firmare. La v1 resta nel fascicolo dello studio con il suo storico
      // (`documentoPadreId`), ma esce dal portale, che elenca solo pubblicato/in_revisione/firmato.
      // Un padre già `firmato` non si tocca: quello stato è terminale e ha un sigillo dietro.
      if (docPadre.statoDoc !== 'firmato') {
        await prisma.documento.updateMany({
          where: { id: docPadre.id, tenantId },
          data: { statoDoc: 'bozza' },
        });
      }

      await recordAudit({
        tenantId,
        azione: 'DOCUMENTO_NUOVA_VERSIONE',
        entita: nuovoDoc.id,
        dettagli: `Caricata v${nuovaVersione} per documento ${docPadre.id} («${filename}», stato ${targetStato})`,
        ipAddress: req.ip,
      });

      if (targetStato === 'pubblicato' && docPadre.progetto?.clienteId) {
        await notificaCliente(tenantId, docPadre.progetto.clienteId, {
          tipoEvento: 'documento_da_firmare',
          oggetto: 'Nuova versione documento disponibile',
          corpo: `Lo studio ha caricato e pubblicato una nuova versione (v${nuovaVersione}) di «${filename}» sul progetto «${docPadre.progetto.nome}».`,
          link: `/portal/documents`,
        }).catch(() => {});
      }

      return reply.send({ ok: true, documento: nuovoDoc });
    } catch (err) {
      return reply.code(500).send({ errore: err instanceof Error ? err.message : 'Errore caricamento nuova versione' });
    }
  });

  /**
   * GET /documenti/:id/richieste-modifica — §WF-DOC
   * Elenco richieste di modifica per un dato documento.
   */
  server.get<{ Params: { id: string } }>('/documenti/:id/richieste-modifica', async (req, reply) => {
    const tenantId = req.tenantId;
    const { id } = req.params;

    try {
      const richieste = await prisma.richiestaModificaDocumento.findMany({
        where: { documentoId: id, tenantId },
        include: { cliente: { select: { id: true, nome: true, email: true } } },
        orderBy: { creatoAt: 'desc' },
      });
      return reply.send({ ok: true, richieste });
    } catch (err) {
      return reply.code(500).send({ errore: err instanceof Error ? err.message : 'Errore lettura richieste modifica' });
    }
  });

  /**
   * PATCH /documenti/richieste-modifica/:rid — §WF-DOC
   * Aggiorna lo stato di una richiesta di modifica o aggiunge la risposta dello studio.
   */
  server.patch<{
    Params: { rid: string };
    Body: { stato?: string; rispostaStudio?: string };
  }>('/documenti/richieste-modifica/:rid', async (req, reply) => {
    const tenantId = req.tenantId;
    const { rid } = req.params;
    const { stato, rispostaStudio } = req.body;

    try {
      const esistente = await prisma.richiestaModificaDocumento.findFirst({ where: { id: rid, tenantId } });
      if (!esistente) return reply.code(404).send({ errore: 'Richiesta non trovata.' });

      const updated = await prisma.richiestaModificaDocumento.update({
        where: { id: rid },
        data: {
          ...(stato ? { stato } : {}),
          ...(rispostaStudio !== undefined ? { rispostaStudio, rispostoAt: new Date() } : {}),
        },
      });

      return reply.send({ ok: true, richiesta: updated });
    } catch (err) {
      return reply.code(500).send({ errore: err instanceof Error ? err.message : 'Errore aggiornamento richiesta modifica' });
    }
  });
}
