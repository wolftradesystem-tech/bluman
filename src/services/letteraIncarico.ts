import crypto from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { MODELLO_LETTERA_INCARICO } from '../domain/modelloLetteraIncarico.js';
import { scontoApplicabile } from '../domain/importiFatturabili.js';
import { escapeHtmlTesto } from '../util/htmlSanitizer.js';
import { prisma, conContestoInTransazione } from '../util/prismaClient.js';
import { blocchiSalvati, righeAttestazione, haSlotFirma } from './copiaFirmata.js';
import { blocchiDaHtml, generaPdfDocumento, type BloccoDocumento } from './generazioneDocumenti.js';
import { marcatoreSlot } from './slotFirma.js';
import { uploadDocumento } from './storageService.js';
import type { DatiVerbaleFirma } from './verbaleFirma.js';

type DatiLettera = {
  progetto: { id: string; nome: string; createdAt: Date; valoreTotale: number; scontoCentesimi: number };
  cliente: { nome: string; piva: string | null; codiceFiscale: string | null; sedeLegale: string | null; sdiCode: string | null; referentiJson: unknown };
  studio: { ragioneSociale: string | null; piva: string | null; sedeLegale: string | null; iban: string | null; leadAdvisorNome: string | null } | null;
  moduli: { nome: string; categoria: string; prezzo: number }[];
};

const euro = new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR', useGrouping: 'always' as unknown as boolean });
const euroDaCentesimi = (centesimi: number) => euro.format(centesimi / 100);
const dataItaliana = new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome' });
export const TIPO_SNAPSHOT_LETTERA = 'lettera_incarico_v1';
const TIPO_CONTROFIRMA_LETTERA = 'lettera_incarico_controfirmata_v1';

type FirmaLettera = Parameters<typeof righeAttestazione>[0] & { id: string; firmaGrafometricaPng: string | null };

function attestazione(firma: FirmaLettera) {
  return { immaginePng: firma.firmaGrafometricaPng, righe: righeAttestazione(firma) };
}

export function componiLetteraIncarico({ progetto, cliente, studio, moduli }: DatiLettera) {
  const referenti = cliente.referentiJson as { legaleRappresentante?: unknown } | null;
  const legale = typeof referenti?.legaleRappresentante === 'string' ? referenti.legaleRappresentante.trim() : '';
  const sommaModuliCentesimi = moduli.reduce((totale, modulo) => totale + modulo.prezzo, 0);
  const scontoApplicatoCentesimi = scontoApplicabile(sommaModuliCentesimi, progetto.scontoCentesimi);
  const totaleCentesimi = moduli.length ? sommaModuliCentesimi - scontoApplicatoCentesimi : progetto.valoreTotale;
  const valori: Record<string, string | null | undefined> = {
    data_odierna: dataItaliana.format(progetto.createdAt),
    'progetto.titolo': progetto.nome,
    'progetto.importo_totale': euroDaCentesimi(totaleCentesimi),
    'cliente.ragione_sociale': cliente.nome,
    'cliente.sede_legale': cliente.sedeLegale,
    'cliente.partita_iva': cliente.piva || cliente.codiceFiscale,
    'cliente.sdi': cliente.sdiCode,
    'cliente.referente': legale || cliente.nome,
    'studio.ragione_sociale': studio?.ragioneSociale,
    'studio.sede_legale': studio?.sedeLegale,
    'studio.piva': studio?.piva,
    'studio.lead_advisor': studio?.leadAdvisorNome,
    'studio.iban': studio?.iban,
  };
  const testo = (valore: string) => escapeHtmlTesto(valore.replace(/\[\[firma:(cliente|studio)\]\]/g, '[firma:$1]'));
  const righeModuli = moduli.map((modulo) =>
    `<p>${testo(modulo.nome)} (${testo(modulo.categoria)}) — ${euroDaCentesimi(modulo.prezzo)}</p>`,
  );
  const rigaSconto = scontoApplicatoCentesimi > 0 ? `<p>Sconto concordato: ${euroDaCentesimi(-scontoApplicatoCentesimi)}</p>` : '';
  const prestazioni = righeModuli.length ? `<h3>Prestazioni incluse</h3>${righeModuli.join('')}${rigaSconto}` : '';
  const risolvi = (perPdf: boolean) => MODELLO_LETTERA_INCARICO.replace(/<!-- \{\{ELENCO_MODULI\}\} -->|\{\{([\w.]+)\}\}/g, (_tag, chiave?: string) => {
    if (!chiave) return prestazioni;
    if (chiave === 'firma_cliente') return perPdf ? marcatoreSlot('cliente') : '';
    if (chiave === 'firma_studio') return perPdf ? marcatoreSlot('studio') : '';
    return testo(valori[chiave]?.trim() || 'Non indicato');
  }).replace(/\r\n/g, '\n');

  const html = risolvi(false);
  const sorgentePdf = risolvi(true);
  const hash = crypto.createHash('sha256').update(JSON.stringify([progetto.id, sorgentePdf])).digest('hex');
  const blocchi = blocchiDaHtml(sorgentePdf);
  if (!haSlotFirma(blocchi, 'cliente') || !haSlotFirma(blocchi, 'studio')) {
    throw new Error('Aree firma mancanti nella lettera d’incarico.');
  }
  return { html, hash, blocchi, importi: { totaleCentesimi, scontoApplicatoCentesimi } };
}

export async function archiviaLetteraIncaricoFirmata(params: {
  tenantId: string;
  clienteId: string;
  progettoId: string;
  blocchi: BloccoDocumento[];
  firma: FirmaLettera;
  verbale: DatiVerbaleFirma | null;
}) {
  const { tenantId, clienteId, progettoId, blocchi, firma, verbale } = params;
  const pdf = await generaPdfDocumento(blocchi, {
    cliente: attestazione(firma),
  }, undefined, verbale ? [verbale] : undefined);
  const nome = `Lettera_incarico_firmata_${firma.signatureId}.pdf`;
  const caricato = await uploadDocumento(nome, pdf.toString('base64'), tenantId);
  if (!caricato.ok) throw new Error('Copia firmata della lettera non caricata.');
  const snapshot: Prisma.InputJsonObject = JSON.parse(JSON.stringify({
    tipo: TIPO_SNAPSHOT_LETTERA, blocchi, firmaClienteId: firma.id, verbaleCliente: verbale,
  }));
  const fileFirmatoHash = crypto.createHash('sha256').update(pdf).digest('hex');
  const documento = await prisma.$transaction(async (tx) => conContestoInTransazione(tx, async () => {
    const copia = await tx.documento.create({
      data: {
        tenantId,
        progettoId,
        tipo: 'firmato',
        fileUrl: caricato.url,
        filePdfUrl: caricato.url,
        contenutoBlocchiJson: snapshot,
        categoriaDoc: 'generico',
        statoDoc: 'firmato',
        pubblicatoAt: firma.firmatoAt,
        statoScansione: 'pulito',
        scansionatoAt: firma.firmatoAt,
      },
    });
    await tx.firmaElettronica.update({
      where: { id: firma.id, tenantId, clienteId, ambito: 'engagement_letter', riferimentoId: progettoId },
      data: { fileFirmatoUrl: caricato.url, fileFirmatoHash },
    });
    return copia;
  }));
  return { documentoId: documento.id, url: caricato.url, nome };
}

export function leggiSnapshotLettera(contenuto: Prisma.JsonValue | null) {
  if (!contenuto || typeof contenuto !== 'object' || Array.isArray(contenuto) || contenuto.tipo !== TIPO_SNAPSHOT_LETTERA) return null;
  const blocchi = blocchiSalvati(contenuto.blocchi);
  if (!blocchi || !haSlotFirma(blocchi, 'cliente') || !haSlotFirma(blocchi, 'studio') || typeof contenuto.firmaClienteId !== 'string') return null;
  const verbaleCliente = (contenuto.verbaleCliente ?? null) as DatiVerbaleFirma | null;
  return { blocchi, firmaClienteId: contenuto.firmaClienteId, verbaleCliente };
}

export async function utenteTitolareStudio(tenantId: string, userId?: string): Promise<boolean> {
  if (!userId) return false;
  const utente = await prisma.user.findFirst({
    where: { id: userId, tenantId, ruolo: 'advisor' },
    select: { email: true, tenant: { select: { leadAdvisorEmail: true } } },
  });
  const emailTitolare = utente?.tenant?.leadAdvisorEmail?.trim().toLowerCase();
  return Boolean(emailTitolare && emailTitolare === utente?.email.trim().toLowerCase());
}

export async function archiviaLetteraIncaricoControfirmata(params: {
  tenantId: string;
  progettoId: string;
  documentoId: string;
  userId?: string;
  snapshot: NonNullable<ReturnType<typeof leggiSnapshotLettera>>;
  firmaCliente: FirmaLettera;
  firmaStudio: FirmaLettera;
  verbaleStudio: DatiVerbaleFirma | null;
}) {
  const { tenantId, progettoId, documentoId, userId, snapshot, firmaCliente, firmaStudio, verbaleStudio } = params;
  const verbali = [snapshot.verbaleCliente, verbaleStudio].filter((verbale) => verbale !== null);
  const pdf = await generaPdfDocumento(snapshot.blocchi, {
    cliente: attestazione(firmaCliente),
    studio: attestazione(firmaStudio),
  }, undefined, verbali);
  const nome = `Lettera_incarico_controfirmata_${firmaStudio.signatureId}.pdf`;
  const caricato = await uploadDocumento(nome, pdf.toString('base64'), tenantId);
  if (!caricato.ok) throw new Error('Copia controfirmata della lettera non caricata.');

  const documento = await prisma.$transaction(async (tx) => conContestoInTransazione(tx, async () => {
    const copia = await tx.documento.create({
      data: {
        tenantId,
        progettoId,
        documentoPadreId: documentoId,
        tipo: 'firmato',
        fileUrl: caricato.url,
        filePdfUrl: caricato.url,
        contenutoBlocchiJson: { tipo: TIPO_CONTROFIRMA_LETTERA },
        caricatoDa: userId,
        categoriaDoc: 'generico',
        statoDoc: 'firmato',
        pubblicatoAt: firmaStudio.firmatoAt,
        statoScansione: 'pulito',
        scansionatoAt: firmaStudio.firmatoAt,
      },
    });
    await tx.firmaElettronica.update({
      where: { id: firmaStudio.id, tenantId, parte: 'studio', ambito: 'documento_vault', riferimentoId: documentoId },
      data: { fileFirmatoUrl: caricato.url, fileFirmatoHash: crypto.createHash('sha256').update(pdf).digest('hex') },
    });
    return copia;
  }));
  return { documentoId: documento.id, url: caricato.url, nome };
}

export async function copieControfirmateLettere(tenantId: string, urlOriginali: string[]) {
  const copiePerOriginale = new Map<string, string>();
  if (urlOriginali.length === 0) return copiePerOriginale;

  const copie = await prisma.documento.findMany({
    where: {
      tenantId, tipo: 'firmato', isArchiviato: false,
      contenutoBlocchiJson: { path: ['tipo'], equals: TIPO_CONTROFIRMA_LETTERA },
      documentoPadre: { is: { tenantId, fileUrl: { in: urlOriginali } } },
    },
    select: { fileUrl: true, documentoPadre: { select: { fileUrl: true } } },
  });
  for (const copia of copie) {
    if (copia.documentoPadre) copiePerOriginale.set(copia.documentoPadre.fileUrl, copia.fileUrl);
  }
  return copiePerOriginale;
}
