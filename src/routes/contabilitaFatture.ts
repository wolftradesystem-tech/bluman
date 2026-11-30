// Modulo estratto da contabilita.ts (split meccanico, zero cambi di comportamento):
// rotte dei blocchi «CREAZIONE NUOVA FATTURA O BOZZA», «MODIFICA FATTURA IN
// BOZZA (CHECK IMMUTABILITÀ FISCALE)», «ELIMINA FATTURA BOZZA», «EMISSIONE
// DEFINITIVA & GENERAZIONE SCADENZARIO RATE», «GENERAZIONE NOTA DI CREDITO
// (TD04)» e «IMPORTATORI SORGENTE». Il parametro `app` resta in firma per
// uniformità con gli altri moduli rotte, anche se questo blocco non lo usa.

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Prisma, type Fattura, type FatturaRiga } from '@prisma/client';
import type { AppPort } from '../services/appPort.js';
import {
  prisma,
  conContestoInTransazione,
  riprovaSuConflitto,
} from '../util/prismaClient.js';
import { moduloKycAttivo } from '../util/guardiaModuli.js';
import { messaggioBloccoKyc, operativitaBloccataDaKyc } from '../services/kycGate.js';
import {
  calcolaTotaliFattura,
  generaPianoScadenze,
  formattaNumeroDocumento,
  intervalloAnnoSolare,
  ripartisciStornoScadenze,
  type RigaFatturaInput,
  type OpzioniCalcoloFattura,
} from '../services/fatturaEngine.js';
import { recordAudit } from '../util/serverHelpers.js';
import { creaMovimentoConSaldo } from '../services/primaNotaMovimento.js';
import { EmettiFatturaSchema, NotaCreditoSchema, type DatiNotaCredito } from '../schemas/contabilita.schema.js';
import { rifiutoDatiClienteMancanti, type TipoClienteFiscale } from '../domain/datiFiscaliCliente.js';
import { CAMPI_IMPORTI_NOTA_CREDITO, NotaCreditoNonValida, righeDaRettificare, verificaImportiNotaCredito } from '../domain/notaCredito.js';
import { fatturaSaldata } from '../domain/stornoIncasso.js';
import { contaVincoliDocumento, OperazioneDocumentoNonConsentita, verificaBozzaOperabile } from '../domain/bozzaFattura.js';

/** Porta fuori dalla transazione il rifiuto «mancano i dati del cliente», col suo corpo già pronto. */
class ErroreDatiClienteMancanti extends Error {
  constructor(readonly corpo: NonNullable<ReturnType<typeof rifiutoDatiClienteMancanti>>) {
    super(corpo.errore);
  }
}

const includeNotaBozza = {
  _count: contaVincoliDocumento,
  righe: { orderBy: { ordine: 'asc' as const } },
  auditLogFatture: { where: { azione: 'bozza_nota_credito' }, orderBy: { createdAt: 'desc' as const }, take: 1 },
};

type BozzaNotaCredito = Fattura & { righe: FatturaRiga[]; auditLogFatture: { dettagli: Prisma.JsonValue }[] };

function datiBozzaNotaCredito(bozza: BozzaNotaCredito) {
  const dettagli = bozza.auditLogFatture[0]?.dettagli as { modalita?: unknown; righeOrigineIds?: unknown[] } | undefined;
  const ids = dettagli?.righeOrigineIds;
  const dati = NotaCreditoSchema.safeParse({
    modalita: dettagli?.modalita,
    motivo: bozza.motivoNotaCredito,
    note: bozza.note ?? undefined,
    righe: dettagli?.modalita === 'parziale' && Array.isArray(ids)
      ? bozza.righe.map((riga, indice) => ({ rigaId: ids[indice], quantita: riga.quantita }))
      : undefined,
  });
  if (!bozza.fatturaOrigineId || !dati.success || !Array.isArray(ids) || ids.length !== bozza.righe.length) {
    throw new NotaCreditoNonValida('La nota di credito non ha un riferimento valido. Ricreala dalla fattura di origine.');
  }
  return { origineId: bozza.fatturaOrigineId, dati: dati.data, ids };
}

type TransazioneDocumento = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

function transazioneDocumento<T>(esegui: (tx: TransazioneDocumento) => Promise<T>) {
  return riprovaSuConflitto(() => prisma.$transaction(
    tx => conContestoInTransazione(tx, () => esegui(tx)),
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  ), 3, true);
}

function auditEmissioneNota(req: FastifyRequest, numeroNC: string | null, numeroOrigine: string | null) {
  return recordAudit({
    tenantId: req.tenantId,
    userId: req.userId,
    ruolo: req.ruolo,
    azione: 'NOTA_CREDITO_EMESSA',
    entita: numeroNC ?? 'Nota di credito',
    dettagli: `Emessa Nota di Credito ${numeroNC} a storno della fattura ${numeroOrigine}`,
    ipAddress: req.ip,
  });
}

export async function registraRotteContabilitaFatture(server: FastifyInstance, app: AppPort): Promise<void> {
  // ─── CREAZIONE NUOVA FATTURA O BOZZA ───────────────────────────────
  server.post<{
    Body: {
      clienteId: string;
      progettoId?: string | null;
      preventivoId?: string | null;
      contrattoRicorrenteId?: string | null;
      tipoDocumento?: 'fattura' | 'nota_credito';
      tipoClienteFiscale?: TipoClienteFiscale;
      canale?: 'sdi' | 'standard';
      serie?: string;
      condizionePagamento?: 'immediato' | 'bonifico_30gg' | 'bonifico_60gg' | 'bonifico_30_60gg' | 'bonifico_fine_mese' | 'personalizzato';
      metodoPagamento?: 'bonifico' | 'carta' | 'assegno' | 'contanti' | 'stripe';
      contoAccreditoId?: string | null;
      tipoCassa?: 'nessuna' | 'inps_gestione_separata' | 'cassa_commercialisti' | 'cassa_forense' | 'inarcassa';
      aliquotaCassa?: number;
      aliquotaRitenuta?: number;
      esigibilitaIva?: 'immediata' | 'differita' | 'split';
      righe: RigaFatturaInput[];
      note?: string | null;
      notePiePagina?: string | null;
      codiceDestinatario?: string | null;
      pecDestinatario?: string | null;
    };
  }>('/invoices', async (req, reply) => {
    const tenantId = req.tenantId;
    const parseResult = EmettiFatturaSchema.safeParse(req.body || {});
    if (!parseResult.success) {
      return reply.code(400).send({ errore: parseResult.error.issues[0]?.message || 'Dati fattura non validi' });
    }
    if (parseResult.data.tipoDocumento === 'nota_credito') {
      return reply.code(400).send({ errore: 'Crea la nota di credito dalla fattura di origine.' });
    }
    const body = req.body;

    try {
      const cliente = await prisma.cliente.findFirst({
        where: { id: body.clienteId, tenantId },
      });
      if (!cliente) return reply.code(404).send({ errore: 'Cliente non trovato' });

      // K4 — gate KYC (§8.1): con il modulo Compliance attivo, una FATTURA (non una nota di credito,
      // che serve a rettificare) è bloccata se lo studio non ha dichiarato il profilo regolatorio o se
      // il cliente ha una pratica che non consente l'operatività, salvo sblocco motivato recente.
      // Il gate fallisce chiuso: un errore di lettura blocca, non apre.
      if (body.tipoDocumento !== 'nota_credito' && (await moduloKycAttivo(tenantId))) {
        const gate = await operativitaBloccataDaKyc(prisma, tenantId, cliente.id);
        if (gate.bloccato) {
          return reply.code(409).send({ errore: messaggioBloccoKyc(gate, 'La fatturazione') });
        }
      }

      // Calcolo fiscale completo con OpenSTAManager Engine
      const opzioni: OpzioniCalcoloFattura = {
        tipoCassa: body.tipoCassa || 'nessuna',
        aliquotaCassa: body.aliquotaCassa,
        aliquotaRitenuta: body.aliquotaRitenuta,
        esigibilitaIva: body.esigibilitaIva || 'immediata',
      };
      const calcolo = calcolaTotaliFattura(body.righe, opzioni);

      const serie = body.serie || (body.tipoDocumento === 'nota_credito' ? 'NC' : 'FT');

      // Numerazione progressiva e creazione in un'unica transazione Serializable:
      // due richieste contemporanee che creano bozze nella stessa serie vengono
      // serializzate, così non possono leggere lo stesso "ultimo progressivo" e
      // assegnarlo a entrambe. In caso di conflitto la tx abortisce (P2034) e
      // `riprovaSuConflitto` rilancia con i progressivi aggiornati dell'altra.
      const nuovaFattura = await riprovaSuConflitto(() =>
        prisma.$transaction(          async (tx) =>
            conContestoInTransazione(tx, async () => {
              // Il progressivo provvisorio della bozza conta **dentro l'anno solare**: il numero
              // definitivo nascerà all'emissione e ripartirà da `001` a ogni gennaio, quindi anche
              // la prenotazione deve seguire lo stesso confine o mostrerebbe numeri di un altro
              // anno. (Le bozze sono fuori dall'indice unico, quindi qui l'anno è coerenza, non
              // vincolo: a renderlo obbligatorio è l'emissione, dove il vincolo entra in gioco.)
              const lastFattura = await tx.fattura.findFirst({
                where: { tenantId, serie, data: intervalloAnnoSolare() },
                orderBy: { numeroProgressivoSerie: 'desc' },
              });
              const nextProgressivo = (lastFattura?.numeroProgressivoSerie || 0) + 1;
              const numeroProvvisorio = `BOZZA-${serie}-${nextProgressivo}`;

              return tx.fattura.create({
                data: {
                  tenantId,
                  clienteId: cliente.id,
                  progettoId: body.progettoId || null,
                  preventivoId: body.preventivoId || null,
                  contrattoRicorrenteId: body.contrattoRicorrenteId || null,
                  tipoDocumento: body.tipoDocumento || 'fattura',
                  serie,
                  numeroProgressivoSerie: nextProgressivo,
                  numero: numeroProvvisorio,
                  data: new Date(),
                  stato: 'bozza',
                  tipoClienteFiscale: body.tipoClienteFiscale ?? (cliente.tipo === 'company' ? 'business_italia' : 'privato_italia'),
                  partitaIva: cliente.piva || null,
                  codiceFiscale: cliente.codiceFiscale || null,
                  canale: body.canale ?? 'sdi',
                  condizionePagamento: body.condizionePagamento || 'bonifico_30gg',
                  metodoPagamento: body.metodoPagamento || 'bonifico',
                  contoAccreditoId: body.contoAccreditoId || null,
                  tipoCassa: body.tipoCassa || 'nessuna',
                  aliquotaCassa: opzioni.aliquotaCassa || 0,
                  aliquotaRitenuta: opzioni.aliquotaRitenuta || 0,
                  esigibilitaIva: opzioni.esigibilitaIva || 'immediata',
                  totaleImponibileCentesimi: calcolo.totaleImponibileCentesimi,
                  totaleCassaCentesimi: calcolo.totaleCassaCentesimi,
                  totaleIvaCentesimi: calcolo.totaleIvaCentesimi,
                  totaleRitenutaCentesimi: calcolo.totaleRitenutaCentesimi,
                  totaleBolloCentesimi: calcolo.totaleBolloCentesimi,
                  totaleDocumentoCentesimi: calcolo.totaleDocumentoCentesimi,
                  nettoAPagareCentesimi: calcolo.nettoAPagareCentesimi,
                  note: body.note || null,
                  notePiePagina: body.notePiePagina || null,
                  codiceDestinatario: body.codiceDestinatario || cliente.sdiCode || '0000000',
                  pecDestinatario: body.pecDestinatario || null,
                  righe: {
                    create: calcolo.righe.map((r, idx) => ({
                      tenantId,
                      tipo: r.tipo || 'milestone_libera',
                      moduloProgettoId: r.moduloProgettoId || null,
                      articoloId: r.articoloId || null,
                      percentuale: r.percentuale || null,
                      importo: r.totaleRigaCentesimi,
                      descrizione: r.descrizione,
                      quantita: r.quantita,
                      unitaMisura: r.unitaMisura,
                      prezzoUnitarioCent: r.prezzoUnitarioCent,
                      scontoPercentuale: r.scontoPercentuale,
                      aliquotaIva: r.aliquotaIva,
                      naturaEsenzione: r.naturaEsenzione || null,
                      applicaCassa: r.applicaCassa,
                      applicaRitenuta: r.applicaRitenuta,
                      applicaBollo: r.applicaBollo,
                      imponibileCentesimi: r.imponibileCentesimi,
                      ivaCentesimi: r.ivaCentesimi,
                      totaleRigaCentesimi: r.totaleRigaCentesimi,
                      ordine: idx + 1,
                    })),
                  },
                },
                include: {
                  righe: true,
                  cliente: true,
                  progetto: true,
                },
              });
            }),
          { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        ),
        // `true`: ritenta anche sulla P2002 dell'indice UNIQUE della numerazione
        3,
        true,
      );

      await recordAudit({
        tenantId,
        userId: req.userId,
        ruolo: req.ruolo,
        azione: 'FATTURA_BOZZA_CREATA',
        entita: nuovaFattura.numero || `Bozza`,
        dettagli: `Creata bozza fattura per ${cliente.nome} di importo €${(calcolo.nettoAPagareCentesimi / 100).toFixed(2)}`,
        ipAddress: req.ip,
      });

      return reply.code(201).send(nuovaFattura);
    } catch (err: any) {
      return reply.code(500).send({ errore: err?.message || 'Errore creazione bozza fattura' });
    }
  });

  // ─── MODIFICA FATTURA IN BOZZA (CHECK IMMUTABILITÀ FISCALE) ────────
  server.put<{
    Params: { id: string };
    Body: {
      condizionePagamento?: 'immediato' | 'bonifico_30gg' | 'bonifico_60gg' | 'bonifico_30_60gg' | 'bonifico_fine_mese' | 'personalizzato';
      metodoPagamento?: 'bonifico' | 'carta' | 'assegno' | 'contanti' | 'stripe';
      contoAccreditoId?: string | null;
      tipoCassa?: 'nessuna' | 'inps_gestione_separata' | 'cassa_commercialisti' | 'cassa_forense' | 'inarcassa';
      aliquotaCassa?: number;
      aliquotaRitenuta?: number;
      esigibilitaIva?: 'immediata' | 'differita' | 'split';
      righe: RigaFatturaInput[];
      note?: string | null;
      notePiePagina?: string | null;
      codiceDestinatario?: string | null;
      pecDestinatario?: string | null;
    };
  }>('/invoices/:id', async (req, reply) => {
    const tenantId = req.tenantId;
    const { id } = req.params;

    try {
      const fatturaAggiornata = await transazioneDocumento(async tx => {
        const fattura = verificaBozzaOperabile(await tx.fattura.findFirst({ where: { id, tenantId }, include: { _count: contaVincoliDocumento } }));
        if (fattura.tipoDocumento === 'nota_credito') {
          throw new OperazioneDocumentoNonConsentita(409, 'Modifica la nota di credito scegliendo le righe della fattura di origine.');
        }
        const parse = EmettiFatturaSchema.safeParse({
          ...fattura, ...req.body, clienteId: fattura.clienteId, data: undefined, righe: req.body?.righe,
        });
        if (!parse.success) throw new Error(parse.error.issues[0]?.message ?? 'Dati fattura non validi.');
        const body = parse.data;

        const opzioni: OpzioniCalcoloFattura = {
          tipoCassa: (body.tipoCassa !== undefined ? body.tipoCassa : (fattura.tipoCassa || 'nessuna')) as OpzioniCalcoloFattura['tipoCassa'],
          aliquotaCassa: body.aliquotaCassa !== undefined ? body.aliquotaCassa : fattura.aliquotaCassa,
          aliquotaRitenuta: body.aliquotaRitenuta !== undefined ? body.aliquotaRitenuta : fattura.aliquotaRitenuta,
          esigibilitaIva: (body.esigibilitaIva || fattura.esigibilitaIva || 'immediata') as OpzioniCalcoloFattura['esigibilitaIva'],
        };
        const calcolo = calcolaTotaliFattura(body.righe, opzioni);

        await tx.fatturaRiga.deleteMany({ where: { fatturaId: id, tenantId } });
        return tx.fattura.update({
          where: { id, tenantId, stato: 'bozza' },
          data: {
            condizionePagamento: body.condizionePagamento || fattura.condizionePagamento,
            metodoPagamento: body.metodoPagamento || fattura.metodoPagamento,
            contoAccreditoId: body.contoAccreditoId !== undefined ? body.contoAccreditoId : fattura.contoAccreditoId,
            tipoCassa: body.tipoCassa || fattura.tipoCassa,
            aliquotaCassa: opzioni.aliquotaCassa || 0,
            aliquotaRitenuta: opzioni.aliquotaRitenuta || 0,
            esigibilitaIva: opzioni.esigibilitaIva || 'immediata',
            totaleImponibileCentesimi: calcolo.totaleImponibileCentesimi,
            totaleCassaCentesimi: calcolo.totaleCassaCentesimi,
            totaleIvaCentesimi: calcolo.totaleIvaCentesimi,
            totaleRitenutaCentesimi: calcolo.totaleRitenutaCentesimi,
            totaleBolloCentesimi: calcolo.totaleBolloCentesimi,
            totaleDocumentoCentesimi: calcolo.totaleDocumentoCentesimi,
            nettoAPagareCentesimi: calcolo.nettoAPagareCentesimi,
            note: body.note !== undefined ? body.note : fattura.note,
            notePiePagina: body.notePiePagina !== undefined ? body.notePiePagina : fattura.notePiePagina,
            codiceDestinatario: body.codiceDestinatario !== undefined ? body.codiceDestinatario : fattura.codiceDestinatario,
            pecDestinatario: body.pecDestinatario !== undefined ? body.pecDestinatario : fattura.pecDestinatario,
            auditLogFatture: { create: { tenantId, utenteId: req.userId || null, azione: 'modifica_bozza' } },
            righe: {
              create: calcolo.righe.map((r, idx) => ({
                tenantId,
                tipo: r.tipo || 'milestone_libera',
                moduloProgettoId: r.moduloProgettoId || null,
                articoloId: r.articoloId || null,
                percentuale: r.percentuale || null,
                importo: r.totaleRigaCentesimi,
                descrizione: r.descrizione,
                quantita: r.quantita,
                unitaMisura: r.unitaMisura,
                prezzoUnitarioCent: r.prezzoUnitarioCent,
                scontoPercentuale: r.scontoPercentuale,
                aliquotaIva: r.aliquotaIva,
                naturaEsenzione: r.naturaEsenzione || null,
                applicaCassa: r.applicaCassa,
                applicaRitenuta: r.applicaRitenuta,
                applicaBollo: r.applicaBollo,
                imponibileCentesimi: r.imponibileCentesimi,
                ivaCentesimi: r.ivaCentesimi,
                totaleRigaCentesimi: r.totaleRigaCentesimi,
                ordine: idx + 1,
              })),
            },
          },
          include: { righe: true, cliente: true, progetto: true },
        });
      });

      return reply.send(fatturaAggiornata);
    } catch (err: any) {
      if (err instanceof OperazioneDocumentoNonConsentita) return reply.code(err.statoHttp).send({ errore: err.message });
      return reply.code(400).send({ errore: err?.message || 'Errore modifica fattura' });
    }
  });

  // ─── ELIMINA FATTURA BOZZA ─────────────────────────────────────────
  server.delete<{ Params: { id: string } }>('/invoices/:id', async (req, reply) => {
    const tenantId = req.tenantId;
    const { id } = req.params;

    try {
      const fattura = await transazioneDocumento(async tx => {
        verificaBozzaOperabile(await tx.fattura.findFirst({ where: { id, tenantId }, include: { _count: contaVincoliDocumento } }));
        return tx.fattura.delete({ where: { id, tenantId, stato: 'bozza' } });
      });

      await recordAudit({
        tenantId,
        userId: req.userId,
        ruolo: req.ruolo,
        azione: 'FATTURA_BOZZA_ELIMINATA',
        entita: fattura.numero || id,
        dettagli: `Eliminata bozza ${fattura.tipoDocumento === 'nota_credito' ? 'nota di credito' : 'fattura'} ${fattura.numero ?? id}`,
        ipAddress: req.ip,
      });

      return reply.send({ ok: true, message: 'Bozza eliminata con successo' });
    } catch (err: any) {
      if (err instanceof OperazioneDocumentoNonConsentita) return reply.code(err.statoHttp).send({ errore: err.message });
      return reply.code(400).send({ errore: err?.message || 'Errore eliminazione bozza fattura' });
    }
  });

  // ─── EMISSIONE DEFINITIVA & GENERAZIONE SCADENZARIO RATE ───────────
  server.post<{ Params: { id: string } }>('/invoices/:id/emetti', async (req, reply) => {
    const tenantId = req.tenantId;
    const { id } = req.params;

    try {
      const esito = await transazioneDocumento(async tx => {
        const fattura = verificaBozzaOperabile(await tx.fattura.findFirst({
          where: { id, tenantId },
          include: { ...includeNotaBozza, cliente: true },
        }));
        if (fattura.tipoDocumento === 'nota_credito') {
          const { origineId, dati, ids } = datiBozzaNotaCredito(fattura);
          const emissione = await scriviNotaCredito(tx, tenantId, req.userId, origineId, dati, false, fattura, ids);
          return { tipo: 'nota_credito' as const, ...emissione };
        }
        const rifiuto = rifiutoDatiClienteMancanti(fattura.cliente, fattura.tipoClienteFiscale as TipoClienteFiscale);
        if (rifiuto) throw new ErroreDatiClienteMancanti(rifiuto);

        // Numerazione progressiva ufficiale atomica per serie (FT o NC), **e per anno**:
        // il numero legale riparte da `001` a ogni gennaio (art. 21 DPR 633/72). Il confine
        // dell'anno è lo stesso che `formattaNumeroDocumento` scrive dentro il numero.
        const dataEmissione = new Date();
        const lastEmessa = await tx.fattura.findFirst({
          where: {
            tenantId,
            serie: fattura.serie,
            stato: { not: 'bozza' },
            data: intervalloAnnoSolare(dataEmissione),
          },
          orderBy: { numeroProgressivoSerie: 'desc' },
        });
        const progressivoSerie = (lastEmessa?.numeroProgressivoSerie || 0) + 1;
        const numeroUff = formattaNumeroDocumento(fattura.serie, progressivoSerie, dataEmissione);

        // Generazione piano scadenze nello Scadenzario
        const rateCalcolate = generaPianoScadenze(
          fattura.nettoAPagareCentesimi,
          fattura.condizionePagamento,
          dataEmissione
        );

        // Aggiornamento atomico stato fattura e generazione scadenze
        const aggiornata = await tx.fattura.update({
          where: { id, tenantId, stato: 'bozza' },
          data: {
            stato: 'emessa',
            numeroProgressivoSerie: progressivoSerie,
            numero: numeroUff,
            data: dataEmissione,
            scadenzeIncasso: {
              create: rateCalcolate.map((r) => ({
                tenantId,
                numeroRata: r.numeroRata,
                importoCentesimi: r.importoCentesimi,
                dataScadenza: r.dataScadenza,
                stato: 'in_attesa',
                note: r.note,
              })),
            },
            auditLogFatture: {
              create: {
                tenantId,
                utenteId: req.userId || null,
                azione: 'emissione',
                dettagli: {
                  numero: numeroUff,
                  nettoAPagareCentesimi: fattura.nettoAPagareCentesimi,
                  rate: rateCalcolate.length,
                },
              },
            },
          },
          include: {
            righe: true,
            cliente: true,
            progetto: true,
            scadenzeIncasso: true,
          },
        });

        return {
          tipo: 'fattura' as const,
          fatturaEmessa: aggiornata,
          numeroUfficiale: numeroUff,
          rateCount: rateCalcolate.length,
          nettoAPagareCent: fattura.nettoAPagareCentesimi,
        };
      });

      if (esito.tipo === 'nota_credito') {
        await auditEmissioneNota(req, esito.notaCredito.numero, esito.numeroOrigine);
        return reply.send({ ok: true, fattura: esito.notaCredito, message: `Nota di credito ${esito.notaCredito.numero} emessa.` });
      }
      const { fatturaEmessa, numeroUfficiale, rateCount, nettoAPagareCent } = esito;

      await recordAudit({
        tenantId,
        userId: req.userId,
        ruolo: req.ruolo,
        azione: 'FATTURA_EMESSA',
        entita: numeroUfficiale,
        dettagli: `Fattura ${numeroUfficiale} emessa definitivamente per €${(nettoAPagareCent / 100).toFixed(2)} con ${rateCount} rate generate nello scadenzario`,
        ipAddress: req.ip,
      });

      return reply.send({
        ok: true,
        fattura: fatturaEmessa,
        message: `Fattura ${numeroUfficiale} emessa con successo. Generate ${rateCount} rate nello scadenzario.`,
      });
    } catch (err: any) {
      if (err instanceof ErroreDatiClienteMancanti) return reply.code(409).send(err.corpo);
      if (err instanceof OperazioneDocumentoNonConsentita) return reply.code(err.statoHttp).send({ errore: err.message });
      if (err instanceof NotaCreditoNonValida) return reply.code(409).send({ errore: err.message });
      return reply.code(500).send({ errore: err?.message || 'Errore durante l\'emissione della fattura' });
    }
  });

  // ─── GENERAZIONE NOTA DI CREDITO (TD04) ────────────────────────────
  server.post<{ Params: { id: string } }>('/invoices/:id/nota-credito', async (req, reply) => {
    const tenantId = req.tenantId;
    const { id } = req.params;
    const parse = NotaCreditoSchema.safeParse(req.body ?? {});
    if (!parse.success) return reply.code(400).send({ errore: parse.error.issues[0]?.message ?? 'Dati della nota di credito non validi.' });
    try {
      const salvaBozza = parse.data.bozza === true;
      const { notaCredito, numeroNC, numeroOrigine } = await transazioneDocumento(tx =>
        scriviNotaCredito(tx, tenantId, req.userId, id, parse.data, salvaBozza),
      );
      if (salvaBozza) return reply.code(201).send({ ok: true, notaCredito, message: 'Bozza di nota di credito salvata.' });
      await auditEmissioneNota(req, numeroNC, numeroOrigine);
      return reply.send({
        ok: true,
        notaCredito,
        message: `Nota di credito ${numeroNC} emessa con successo a storno della fattura ${numeroOrigine}`,
      });
    } catch (err: any) {
      if (err instanceof NotaCreditoNonValida) return reply.code(409).send({ errore: err.message });
      if (err instanceof OperazioneDocumentoNonConsentita) return reply.code(err.statoHttp).send({ errore: err.message });
      if (err?.message?.includes('Impossibile emettere nota di credito')) return reply.code(400).send({ errore: err.message });
      return reply.code(500).send({ errore: err?.message || 'Errore salvataggio nota di credito' });
    }
  });

  server.put<{ Params: { id: string } }>('/invoices/:id/nota-credito', async (req, reply) => {
    const tenantId = req.tenantId;
    const { id } = req.params;
    const parse = NotaCreditoSchema.safeParse(req.body ?? {});
    if (!parse.success) return reply.code(400).send({ errore: parse.error.issues[0]?.message ?? 'Dati della nota di credito non validi.' });
    try {
      const esito = await transazioneDocumento(async tx => {
        const bozza = verificaBozzaOperabile(await tx.fattura.findFirst({ where: { id, tenantId }, include: includeNotaBozza }));
        if (bozza.tipoDocumento !== 'nota_credito' || !bozza.fatturaOrigineId) {
          throw new NotaCreditoNonValida('Il documento non è una bozza di nota di credito collegata a una fattura.');
        }
        return scriviNotaCredito(tx, tenantId, req.userId, bozza.fatturaOrigineId, parse.data, true, bozza);
      });
      return reply.send({ ok: true, notaCredito: esito.notaCredito, message: 'Bozza di nota di credito aggiornata.' });
    } catch (err: any) {
      if (err instanceof OperazioneDocumentoNonConsentita) return reply.code(err.statoHttp).send({ errore: err.message });
      if (err instanceof NotaCreditoNonValida) return reply.code(409).send({ errore: err.message });
      return reply.code(500).send({ errore: err?.message || 'Errore modifica nota di credito' });
    }
  });

  async function scriviNotaCredito(
    tx: TransazioneDocumento,
    tenantId: string,
    utenteId: string | undefined,
    origineId: string,
    { modalita, motivo, note, righe }: DatiNotaCredito,
    salvaBozza: boolean,
    bozza?: BozzaNotaCredito,
    idsSalvati?: unknown[],
  ) {
    const isFull = modalita === 'totale';
    const fatturaOrigine = await tx.fattura.findFirst({
      where: { id: origineId, tenantId },
      include: { righe: { orderBy: { ordine: 'asc' } }, scadenzeIncasso: { include: { registrazioniRegistrate: true } } },
    });
    if (!fatturaOrigine) throw new OperazioneDocumentoNonConsentita(404, 'Fattura origine non trovata.');
    if (fatturaOrigine.tipoDocumento === 'nota_credito') {
      if (bozza || salvaBozza) throw new NotaCreditoNonValida('La fattura di origine non può essere un’altra nota di credito.');
      throw new Error('Impossibile emettere nota di credito su un’altra nota di credito');
    }
    if (fatturaOrigine.stato === 'bozza' || fatturaOrigine.stato === 'annullata') {
      if (bozza || salvaBozza) throw new NotaCreditoNonValida('La fattura di origine è in bozza o già annullata. Verifica i documenti collegati.');
      throw new Error('Impossibile emettere nota di credito per una fattura in bozza o già annullata');
    }
    if (fatturaOrigine.statoSdi === 'scartata') {
      throw new NotaCreditoNonValida('La fattura di origine è scartata da SdI: usa il flusso di ripresentazione, non una nota di credito.');
    }

    const precedenti = await tx.fattura.findMany({
      where: { tenantId, fatturaOrigineId: origineId, tipoDocumento: 'nota_credito', stato: { not: 'bozza' } },
      include: {
        righe: { orderBy: { ordine: 'asc' } },
        auditLogFatture: { where: { azione: 'nota_credito' }, select: { dettagli: true }, orderBy: { createdAt: 'desc' }, take: 1 },
      },
    });
    const righeStorno = righeDaRettificare(fatturaOrigine.righe, precedenti, righe);

    const dataEmissione = new Date();
    const lastNC = salvaBozza ? null : await tx.fattura.findFirst({
      where: {
        tenantId,
        serie: 'NC',
        stato: { not: 'bozza' },
        data: intervalloAnnoSolare(dataEmissione),
      },
      orderBy: { numeroProgressivoSerie: 'desc' },
    });
    const progressivoNC = salvaBozza ? 0 : (lastNC?.numeroProgressivoSerie || 0) + 1;
    const numNC = salvaBozza ? null : formattaNumeroDocumento('NC', progressivoNC, dataEmissione);

    const totaliNc = !isFull || precedenti.length > 0
      ? calcolaTotaliFattura(
          righeStorno.map(({ orig, qta }): RigaFatturaInput => ({
            descrizione: orig.descrizione,
            quantita: qta,
            prezzoUnitarioCent: orig.prezzoUnitarioCent,
            scontoPercentuale: orig.scontoPercentuale,
            aliquotaIva: orig.aliquotaIva,
            naturaEsenzione: orig.naturaEsenzione,
            applicaCassa: orig.applicaCassa,
            applicaRitenuta: orig.applicaRitenuta,
            applicaBollo: orig.applicaBollo,
          })),
          {
            aliquotaCassa: fatturaOrigine.aliquotaCassa,
            aliquotaRitenuta: fatturaOrigine.aliquotaRitenuta,
            esigibilitaIva: fatturaOrigine.esigibilitaIva,
            applicaBolloVirtuale: fatturaOrigine.totaleBolloCentesimi > precedenti.reduce((somma, nota) => somma + nota.totaleBolloCentesimi, 0),
          },
        )
      : null;
    const tot = totaliNc ?? fatturaOrigine;
    verificaImportiNotaCredito(fatturaOrigine, precedenti, tot, isFull);
    if (bozza && !salvaBozza && (
      !idsSalvati || righeStorno.length !== bozza.righe.length ||
      righeStorno.some(({ orig, qta }, indice) => orig.id !== idsSalvati[indice] || qta !== bozza.righe[indice]?.quantita) ||
      CAMPI_IMPORTI_NOTA_CREDITO.some(campo => tot[campo] !== bozza[campo])
    )) {
      throw new NotaCreditoNonValida('Il residuo della fattura è cambiato. Riapri la modifica e salva di nuovo la bozza prima di emetterla.');
    }
    const righeCreate = righeStorno.map(({ orig, qta }, idx) => {
      const calc = totaliNc?.righe[idx];
      return {
        tenantId,
        tipo: orig.tipo,
        moduloProgettoId: orig.moduloProgettoId,
        articoloId: orig.articoloId,
        importo: calc?.imponibileCentesimi ?? orig.importo,
        descrizione: `Storno: ${orig.descrizione}`,
        quantita: qta,
        unitaMisura: orig.unitaMisura,
        prezzoUnitarioCent: orig.prezzoUnitarioCent,
        scontoPercentuale: orig.scontoPercentuale,
        aliquotaIva: orig.aliquotaIva,
        naturaEsenzione: orig.naturaEsenzione,
        applicaCassa: orig.applicaCassa,
        applicaRitenuta: orig.applicaRitenuta,
        applicaBollo: orig.applicaBollo,
        imponibileCentesimi: calc?.imponibileCentesimi ?? orig.imponibileCentesimi,
        ivaCentesimi: calc?.ivaCentesimi ?? orig.ivaCentesimi,
        totaleRigaCentesimi: calc?.totaleRigaCentesimi ?? orig.totaleRigaCentesimi,
        ordine: idx + 1,
      };
    });
    const descrizioneStorno = !isFull ? 'Storno parziale' : precedenti.length ? 'Storno del residuo' : 'Storno totale';
    const noteNc = note || (fatturaOrigine.numero
      ? `${descrizioneStorno} della fattura ${fatturaOrigine.numero}`
      : descrizioneStorno);

    const datiDocumento = {
        tenantId,
        clienteId: fatturaOrigine.clienteId,
        progettoId: fatturaOrigine.progettoId,
        tipoDocumento: 'nota_credito',
        serie: 'NC',
        numeroProgressivoSerie: progressivoNC,
        numero: numNC,
        data: salvaBozza ? bozza?.data ?? dataEmissione : dataEmissione,
        stato: salvaBozza ? 'bozza' : 'emessa',
        fatturaOrigineId: fatturaOrigine.id,
        motivoNotaCredito: motivo,
        tipoClienteFiscale: fatturaOrigine.tipoClienteFiscale,
        partitaIva: fatturaOrigine.partitaIva,
        codiceFiscale: fatturaOrigine.codiceFiscale,
        canale: fatturaOrigine.canale,
        condizionePagamento: 'immediato',
        metodoPagamento: fatturaOrigine.metodoPagamento,
        contoAccreditoId: fatturaOrigine.contoAccreditoId,
        tipoCassa: fatturaOrigine.tipoCassa,
        aliquotaCassa: fatturaOrigine.aliquotaCassa,
        aliquotaRitenuta: fatturaOrigine.aliquotaRitenuta,
        esigibilitaIva: fatturaOrigine.esigibilitaIva,
        totaleImponibileCentesimi: tot.totaleImponibileCentesimi,
        totaleCassaCentesimi: tot.totaleCassaCentesimi,
        totaleIvaCentesimi: tot.totaleIvaCentesimi,
        totaleRitenutaCentesimi: tot.totaleRitenutaCentesimi,
        totaleBolloCentesimi: tot.totaleBolloCentesimi,
        totaleDocumentoCentesimi: tot.totaleDocumentoCentesimi,
        nettoAPagareCentesimi: tot.nettoAPagareCentesimi,
        note: salvaBozza ? note || null : noteNc,
        righe: { create: righeCreate },
        auditLogFatture: {
          create: {
            tenantId,
            utenteId: utenteId || null,
            azione: salvaBozza ? 'bozza_nota_credito' : 'nota_credito',
            dettagli: {
              fatturaOrigineId: fatturaOrigine.id,
              numeroOrigine: fatturaOrigine.numero,
              motivo,
              modalita,
              righeOrigineIds: righeStorno.map(({ orig }) => orig.id),
            },
          },
        },
    } satisfies Prisma.FatturaUncheckedCreateInput;
    const include = { righe: { orderBy: { ordine: 'asc' as const } }, cliente: true, progetto: true };
    if (bozza) await tx.fatturaRiga.deleteMany({ where: { tenantId, fatturaId: bozza.id } });
    const nc = bozza
      ? await tx.fattura.update({ where: { id: bozza.id, tenantId, stato: 'bozza' }, data: datiDocumento, include })
      : await tx.fattura.create({ data: datiDocumento, include });
    const esito = { notaCredito: nc, numeroNC: numNC, numeroOrigine: fatturaOrigine.numero };
    if (salvaBozza) return esito;

    // ── Impatto su scadenze e fattura d'origine (audit A5) ────────
    if (isFull) {
      // Storno TOTALE: rate ancora dovute → `stornata` (terminale, non `parziale` che le
      // farebbe ricomparire tra gli insoluti), fattura → `annullata`, e se era stata
      // incassata si rimborsa in Prima Nota.
      await tx.scadenzaIncasso.updateMany({
        where: { fatturaId: fatturaOrigine.id, stato: { in: ['in_attesa', 'scaduto', 'parziale'] } },
        data: { stato: 'stornata', note: `Stornata per emissione Nota di Credito ${numNC}` },
      });
      const totaleIncassato = fatturaOrigine.scadenzeIncasso
        .flatMap((s) => s.registrazioniRegistrate)
        .reduce((acc, r) => acc + r.importoIncassatoCentesimi, 0);
      if (totaleIncassato > 0) {
        // Il rimborso esce dal conto in cui il denaro è **entrato**. L'unica traccia di
        // dove sia finito è il movimento d'incasso in Prima Nota: la registrazione
        // dell'incasso il conto non lo conserva. Se gli incassi nominano conti diversi
        // (o nessuno) si ripiega sul conto di accredito della fattura e poi sul conto
        // predefinito — la stessa regola dell'incasso. Il rimborso è un movimento solo,
        // quindi incassi su più conti si rimborsano comunque da un conto: è una scelta,
        // non una derivazione, ed è l'unico caso in cui questo conto può non tornare.
        const contiIncasso = [
          ...new Set(
            (
              await tx.movimentoPrimaNota.findMany({
                where: { tenantId, fatturaId: fatturaOrigine.id, tipo: 'entrata' },
                select: { contoBancarioId: true },
              })
            )
              .map((m) => m.contoBancarioId)
              .filter((id): id is string => !!id),
          ),
        ];
        const contoRimborso =
          (contiIncasso.length === 1 ? contiIncasso[0] : null) ||
          fatturaOrigine.contoAccreditoId ||
          (
            await tx.contoBancario.findFirst({
              where: { tenantId, isDefault: true },
              select: { id: true },
            })
          )?.id ||
          null;
        // Anche qui movimento e saldo sono un atto solo: il conto teneva il denaro
        // rimborsato perché questa riga non c'era.
        await creaMovimentoConSaldo(tx, {
          data: {
            tenantId,
            contoBancarioId: contoRimborso,
            fatturaId: nc.id,
            clienteId: fatturaOrigine.clienteId,
            tipo: 'uscita',
            categoria: 'altro',
            descrizione: `Storno rimborso Nota di Credito ${numNC} su fattura ${fatturaOrigine.numero}`,
            importoCentesimi: totaleIncassato,
            metodoPagamento: fatturaOrigine.metodoPagamento,
          },
        });
      }
      await tx.fattura.update({ where: { id: fatturaOrigine.id }, data: { stato: 'annullata' } });
    } else {
      // Storno PARZIALE: la fattura resta viva; le rate aperte calano in proporzione al
      // netto stornato (nettoAPagare della NC). Nessun rimborso automatico dell'eventuale
      // acconto (decisione di tesoreria manuale): si riduce solo il dovuto futuro.
      const rateResidue = fatturaOrigine.scadenzeIncasso
        .filter((s) => s.stato === 'in_attesa' || s.stato === 'scaduto' || s.stato === 'parziale')
        .map((s) => ({
          id: s.id,
          importo: s.importoCentesimi,
          incassato: s.registrazioniRegistrate.reduce((a, r) => a + r.importoIncassatoCentesimi, 0),
        }));
      const riduzioni = ripartisciStornoScadenze(
        rateResidue.map((s) => ({ id: s.id, residuoCentesimi: s.importo - s.incassato })),
        tot.nettoAPagareCentesimi,
      );
      const statiRate = new Map(fatturaOrigine.scadenzeIncasso.map(rata => [rata.id, rata.stato]));
      for (const rid of riduzioni) {
        if (rid.riduzioneCentesimi <= 0) continue;
        const rata = rateResidue.find((s) => s.id === rid.id);
        if (!rata) continue;
        const nuovoStato = rid.azzerata ? (rata.incassato > 0 ? 'incassato' : 'stornata') : null;
        if (nuovoStato) statiRate.set(rata.id, nuovoStato);
        await tx.scadenzaIncasso.update({
          where: { id: rid.id },
          data: {
            importoCentesimi: rata.importo - rid.riduzioneCentesimi,
            note: `Ridotta di ${(rid.riduzioneCentesimi / 100).toFixed(2)} € per Nota di Credito parziale ${numNC}`,
            ...(nuovoStato ? { stato: nuovoStato } : {}),
          },
        });
      }
      if (fatturaOrigine.stato !== 'incassata' && fatturaSaldata([...statiRate.values()])) {
        await tx.fattura.update({ where: { id: origineId }, data: { stato: 'incassata' } });
      }
    }

    return esito;
  }

  // ─── IMPORTATORI SORGENTE (PROGETTO, PREVENTIVO, RETAINER, TIMESHEET) ─
  server.post<{
    Body: {
      progettoId: string;
      moduliIds?: string[];
      percentuale?: number;
    };
  }>('/fatture/da-progetto', async (req, reply) => {
    const tenantId = req.tenantId;
    const { progettoId, moduliIds, percentuale } = req.body;

    try {
      const progetto = await prisma.progetto.findFirst({
        where: { id: progettoId, tenantId },
        include: { cliente: true, moduli: { include: { moduloTemplate: true } } },
      });
      if (!progetto) return reply.code(404).send({ errore: 'Progetto non trovato' });

      const moduliDaFatturare = moduliIds && moduliIds.length > 0
        ? progetto.moduli.filter((m) => moduliIds.includes(m.id))
        : progetto.moduli;

      const perc = percentuale && percentuale > 0 ? Math.min(100, percentuale) : 100;

      const righeInput: RigaFatturaInput[] = moduliDaFatturare.map((m) => {
        const importoBase = m.moduloTemplate?.prezzoPacchetto || 50000;
        const importoCalcolato = Math.round(importoBase * (perc / 100));
        return {
          tipo: perc < 100 ? 'modulo_parziale' : 'modulo_completo',
          moduloProgettoId: m.id,
          percentuale: perc < 100 ? perc : null,
          descrizione: `${m.moduloTemplate?.nome || 'Modulo Progetto'}${perc < 100 ? ` (Avanzamento ${perc}%)` : ''}`,
          quantita: 1,
          unitaMisura: 'forfait',
          prezzoUnitarioCent: importoCalcolato,
          aliquotaIva: 22,
          applicaCassa: true,
          applicaRitenuta: true,
        };
      });

      return reply.send({
        ok: true,
        cliente: progetto.cliente,
        progettoId: progetto.id,
        righeSuggerite: righeInput,
      });
    } catch (err: any) {
      return reply.code(500).send({ errore: err?.message || 'Errore importazione da progetto' });
    }
  });

  server.post<{ Body: { preventivoId: string } }>('/fatture/da-preventivo', async (req, reply) => {
    const tenantId = req.tenantId;
    const { preventivoId } = req.body;

    try {
      const prev = await prisma.preventivo.findFirst({
        where: { id: preventivoId, tenantId },
        include: { cliente: true, progetto: true },
      });
      if (!prev) return reply.code(404).send({ errore: 'Preventivo non trovato' });

      interface RigaPreventivoJsonItem {
        moduloTemplateId?: string;
        prezzo?: number;
        [key: string]: unknown;
      }
      const righeJson: RigaPreventivoJsonItem[] = Array.isArray(prev.righeJson) ? (prev.righeJson as unknown as RigaPreventivoJsonItem[]) : [];
      const righeSuggerite: RigaFatturaInput[] = [];

      for (const r of righeJson) {
        let nomeModulo = 'Modulo da Preventivo';
        if (r.moduloTemplateId) {
          const mod = await prisma.moduloTemplate.findUnique({ where: { id: r.moduloTemplateId } });
          if (mod) nomeModulo = mod.nome;
        }
        righeSuggerite.push({
          tipo: 'milestone_libera',
          descrizione: nomeModulo,
          quantita: 1,
          unitaMisura: 'forfait',
          prezzoUnitarioCent: typeof r.prezzo === 'number' ? r.prezzo : Math.round(prev.valoreTotale / Math.max(1, righeJson.length)),
          aliquotaIva: 22,
          applicaCassa: true,
          applicaRitenuta: true,
        });
      }

      if (righeSuggerite.length === 0) {
        righeSuggerite.push({
          tipo: 'milestone_libera',
          descrizione: `Prestazioni come da Preventivo #${prev.id.slice(0, 8)}`,
          quantita: 1,
          unitaMisura: 'forfait',
          prezzoUnitarioCent: prev.valoreTotale,
          aliquotaIva: 22,
          applicaCassa: true,
          applicaRitenuta: true,
        });
      }

      return reply.send({
        ok: true,
        cliente: prev.cliente,
        progettoId: prev.progettoId,
        preventivoId: prev.id,
        righeSuggerite,
      });
    } catch (err: any) {
      return reply.code(500).send({ errore: err?.message || 'Errore importazione da preventivo' });
    }
  });

  server.post<{ Body: { progettoId: string; operatoreId?: string; tariffaOrariaCent?: number } }>('/fatture/da-timesheet', async (req, reply) => {
    const tenantId = req.tenantId;
    const { progettoId, operatoreId, tariffaOrariaCent } = req.body;

    try {
      const progetto = await prisma.progetto.findFirst({
        where: { id: progettoId, tenantId },
        include: { cliente: true },
      });
      if (!progetto) return reply.code(404).send({ errore: 'Progetto non trovato' });

      const whereTimesheet: any = { tenantId, progettoId };
      if (operatoreId) whereTimesheet.userId = operatoreId;

      const ore = await prisma.oraTimesheet.findMany({
        where: whereTimesheet,
        include: { utente: true },
      });

      const tariffaCent = tariffaOrariaCent || 12000; // default 120 €/ora
      const totaleMinuti = ore.reduce((acc, o) => acc + o.minuti, 0);
      const oreTotali = parseFloat((totaleMinuti / 60).toFixed(2));

      const righeSuggerite: RigaFatturaInput[] = [
        {
          tipo: 'milestone_libera',
          descrizione: `Consulenza Oraria Progetto ${progetto.nome} (${oreTotali} ore consuntivate)`,
          quantita: oreTotali,
          unitaMisura: 'ore',
          prezzoUnitarioCent: tariffaCent,
          aliquotaIva: 22,
          applicaCassa: true,
          applicaRitenuta: true,
        },
      ];

      return reply.send({
        ok: true,
        cliente: progetto.cliente,
        progettoId: progetto.id,
        oreConsuntivate: oreTotali,
        righeSuggerite,
      });
    } catch (err: any) {
      return reply.code(500).send({ errore: err?.message || 'Errore importazione da timesheet' });
    }
  });
}
