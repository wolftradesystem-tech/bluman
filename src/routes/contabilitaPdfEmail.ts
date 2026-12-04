// Modulo estratto da contabilita.ts (split meccanico, zero cambi di comportamento):
// rotte del blocco «GENERATORE PDF SERVER-SIDE & EMAIL NODEMAILER». Il parametro
// `app` resta in firma per uniformità con gli altri moduli rotte, anche se questo
// blocco non lo usa.

import type { FastifyInstance } from 'fastify';
import type { Prisma, Tenant } from '@prisma/client';
import type { AppPort } from '../services/appPort.js';
import { prisma } from '../util/prismaClient.js';
import { inviaEmail } from '../services/emailService.js';
import { formattaEuro } from '../services/pdfFatturaTesti.js';
import { generateInvoicePdfBuffer, type FatturaPdfData } from '../services/pdfService.js';
import { generaPianoScadenze } from '../services/fatturaEngine.js';
import { recordAudit } from '../util/serverHelpers.js';
import { apriSegretiTenant } from '../util/segretiStudio.js';
import { escapeHtmlTesto } from '../util/htmlSanitizer.js';

const includeDatiPdf = {
  righe: { orderBy: { ordine: 'asc' } },
  cliente: true,
  progetto: { include: { cliente: true } },
  contoAccredito: true,
  scadenzeIncasso: { orderBy: { numeroRata: 'asc' } },
  fatturaOrigine: { select: { numero: true, data: true } },
} satisfies Prisma.FatturaInclude;

function datiPdfFattura(fattura: Prisma.FatturaGetPayload<{ include: typeof includeDatiPdf }>, studio: Tenant | null): FatturaPdfData {
  const cliente = fattura.cliente || fattura.progetto?.cliente;
  const originale = fattura.fatturaOrigine;
  const totaleCentesimi = fattura.totaleDocumentoCentesimi || fattura.righe.reduce((somma, riga) => somma + riga.importo, 0);
  const nettoCentesimi = fattura.totaleDocumentoCentesimi === 0 && fattura.nettoAPagareCentesimi === 0
    ? totaleCentesimi
    : fattura.nettoAPagareCentesimi;
  return {
    numero: fattura.numero || `${fattura.serie}-${fattura.numeroProgressivoSerie}`,
    data: (fattura.data || new Date()).toLocaleDateString('it-IT'),
    tipoDocumento: fattura.tipoDocumento,
    fatturaOrigine: originale?.numero ? { numero: originale.numero, data: originale.data?.toLocaleDateString('it-IT') } : undefined,
    clienteNome: cliente?.nome || 'Cliente',
    clientePiva: fattura.partitaIva || cliente?.piva || undefined,
    clienteCodiceFiscale: fattura.codiceFiscale || cliente?.codiceFiscale || undefined,
    clienteSede: cliente?.sedeLegale || cliente?.indirizzoResidenza || undefined,
    clienteSdiCode: fattura.codiceDestinatario || cliente?.sdiCode || undefined,
    tenantNome: studio?.ragioneSociale || 'Studio',
    tenantPiva: studio?.piva || undefined,
    tenantCodiceFiscale: studio?.codiceFiscale || studio?.piva || undefined,
    tenantSede: studio?.sedeLegale || undefined,
    tenantIban: fattura.contoAccredito ? fattura.contoAccredito.iban || undefined : studio?.iban || undefined,
    righe: fattura.righe.map(riga => ({
      descrizione: riga.descrizione,
      quantita: riga.quantita,
      unitaMisura: riga.unitaMisura,
      prezzoUnitarioCent: riga.prezzoUnitarioCent,
      aliquotaIva: riga.aliquotaIva,
      naturaEsenzione: riga.naturaEsenzione,
      scontoPercentuale: riga.scontoPercentuale,
      importo: riga.totaleRigaCentesimi || riga.importo,
    })),
    totaleImponibileEuro: fattura.totaleImponibileCentesimi / 100,
    totaleCassaEuro: fattura.totaleCassaCentesimi / 100,
    totaleIvaEuro: fattura.totaleIvaCentesimi / 100,
    esigibilitaIva: fattura.esigibilitaIva,
    totaleRitenutaEuro: fattura.totaleRitenutaCentesimi / 100,
    totaleBolloEuro: fattura.totaleBolloCentesimi / 100,
    totaleEuro: totaleCentesimi / 100,
    nettoAPagareEuro: nettoCentesimi / 100,
    condizionePagamento: fattura.condizionePagamento,
    metodoPagamento: fattura.metodoPagamento,
    scadenze: fattura.scadenzeIncasso.map(scadenza => ({
      numeroRata: scadenza.numeroRata,
      importoEuro: scadenza.importoCentesimi / 100,
      dataScadenza: scadenza.dataScadenza.toLocaleDateString('it-IT'),
    })),
    note: fattura.note || undefined,
    notePiePagina: fattura.notePiePagina || undefined,
  };
}

function nomeFilePdf(dati: FatturaPdfData): string {
  const prefisso = dati.tipoDocumento === 'nota_credito' ? 'Nota_di_credito' : 'Fattura';
  return `${prefisso}_${dati.numero.replace(/[^a-zA-Z0-9._-]/g, '-')}.pdf`;
}

export async function registraRotteContabilitaPdfEmail(server: FastifyInstance, app: AppPort): Promise<void> {
  // ─── GENERATORE PDF SERVER-SIDE & EMAIL NODEMAILER ──────────────────
  for (const formato of ['pdf', 'proforma-pdf'] as const) {
    const proforma = formato === 'proforma-pdf';
    server.get<{ Params: { id: string } }>(`/invoices/:id/${formato}`, async (req, reply) => {
      const tenantId = req.tenantId;
      try {
        const fattura = await prisma.fattura.findFirst({
          where: { id: req.params.id, tenantId },
          include: includeDatiPdf,
        });
        if (!fattura) return reply.code(404).send({ errore: 'Fattura non trovata' });
        if (!proforma && fattura.stato === 'bozza') return reply.code(409).send({ errore: 'Emetti il documento prima di scaricare il PDF della fattura.' });
        if (proforma && (fattura.tipoDocumento !== 'fattura' || fattura.stato === 'annullata')) {
          return reply.code(409).send({ errore: 'La proforma si può generare solo da una fattura non annullata, non da una nota di credito.' });
        }

        const studio = await prisma.tenant.findUnique({ where: { id: tenantId } });
        const datiPdf = datiPdfFattura(fattura, studio);
        if (proforma) {
          datiPdf.tipoDocumento = 'proforma';
          datiPdf.numero = '';
          if (fattura.stato === 'bozza') {
            const dataAvviso = new Date();
            datiPdf.data = dataAvviso.toLocaleDateString('it-IT');
            datiPdf.scadenzeIndicative = true;
            datiPdf.scadenze = fattura.condizionePagamento === 'personalizzato' ? [] :
              generaPianoScadenze(fattura.nettoAPagareCentesimi, fattura.condizionePagamento, dataAvviso).map(scadenza => ({
                numeroRata: scadenza.numeroRata,
                importoEuro: scadenza.importoCentesimi / 100,
                dataScadenza: scadenza.dataScadenza.toLocaleDateString('it-IT'),
              }));
          }
        }
        const nome = proforma ? `Proforma_${fattura.id.replace(/[^a-zA-Z0-9-]/g, '-')}.pdf` : nomeFilePdf(datiPdf);
        const pdfBuffer = await generateInvoicePdfBuffer(datiPdf);

        reply.header('Content-Type', 'application/pdf');
        reply.header('Content-Disposition', `attachment; filename="${nome}"`);
        return reply.send(pdfBuffer);
      } catch (err: any) {
        return reply.code(500).send({ errore: err?.message || 'Errore generazione PDF server-side' });
      }
    });
  }

  server.post<{ Params: { id: string }; Body: { emailDestinatario?: string } }>('/invoices/:id/invia-email', async (req, reply) => {
    const tenantId = req.tenantId;
    try {
      const fattura = await prisma.fattura.findFirst({
        where: { id: req.params.id, tenantId },
        include: includeDatiPdf,
      });
      if (!fattura) return reply.code(404).send({ errore: 'Fattura non trovata' });
      if (fattura.stato === 'bozza') return reply.code(409).send({ errore: 'Emetti il documento prima di inviarlo.' });

      const cliente = fattura.cliente || fattura.progetto?.cliente;
      const emailDestinatario = req.body?.emailDestinatario?.trim() || cliente?.email || '';
      if (!emailDestinatario) {
        return reply.code(400).send({
          errore: `Nessun indirizzo email per ${cliente?.nome || 'il cliente'}: indicane uno o compila l'anagrafica.`,
        });
      }

      const studio = apriSegretiTenant(await prisma.tenant.findUnique({ where: { id: tenantId } }));
      const datiPdf = datiPdfFattura(fattura, studio);
      const pdfBuffer = await generateInvoicePdfBuffer(datiPdf);
      const { numero: numeroDocumento, tenantNome: nomeStudio, clienteNome } = datiPdf;
      const tipoLeggibile = datiPdf.tipoDocumento === 'nota_credito' ? 'nota di credito' : 'fattura';
      const titolo = tipoLeggibile.charAt(0).toUpperCase() + tipoLeggibile.slice(1);

      const esitoInvio = await inviaEmail({
        to: emailDestinatario,
        subject: `${titolo} ${numeroDocumento} — ${nomeStudio}`,
        html: `
          <div style="font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif; max-width: 600px; margin: 0 auto; color: #1e293b;">
            <h2 style="font-size: 18px; color: #0f172a;">Gentile ${escapeHtmlTesto(clienteNome)},</h2>
            <p style="line-height: 1.6; color: #475569;">
              in allegato trova la ${tipoLeggibile} <strong>${escapeHtmlTesto(numeroDocumento)}</strong> del
              ${datiPdf.data}, per un totale di <strong>${formattaEuro(datiPdf.totaleEuro)}</strong>.
            </p>
            <p style="font-size: 12px; color: #94a3b8; margin-top: 24px;">${escapeHtmlTesto(nomeStudio)}</p>
          </div>
        `,
        smtp: studio?.smtpHost && studio?.smtpUser && studio?.smtpPass ? {
          host: studio.smtpHost,
          servername: studio.smtpServername || undefined,
          port: studio.smtpPort || 465,
          secure: studio.smtpSecure ?? true,
          user: studio.smtpUser,
          pass: studio.smtpPass,
        } : undefined,
        fromEmail: studio?.smtpFromEmail || studio?.smtpUser || undefined,
        fromName: studio?.smtpFromName || nomeStudio,
        allegati: [{
          filename: nomeFilePdf(datiPdf),
          content: pdfBuffer,
          contentType: 'application/pdf',
        }],
        etichetta: 'fattura',
      });

      if (!esitoInvio.ok) {
        return reply.code(502).send({
          errore: `La ${tipoLeggibile} ${numeroDocumento} non è stata inviata a ${emailDestinatario}: ${esitoInvio.errore}`,
        });
      }

      await recordAudit({
        tenantId,
        userId: req.userId,
        ruolo: req.ruolo,
        azione: 'FATTURA_INVIATA_EMAIL',
        entita: numeroDocumento,
        dettagli: `${titolo} inviata a ${emailDestinatario} con il PDF in allegato (${esitoInvio.via})`,
        ipAddress: req.ip,
      });

      return reply.send({ ok: true, message: `${titolo} ${numeroDocumento} inviata a ${emailDestinatario}` });
    } catch (err: any) {
      return reply.code(500).send({ errore: err?.message || 'Errore durante l\'invio dell\'email' });
    }
  });
}
