// Servizio Server-Side di Generazione PDF nativi conformi A4 per Fatture e Documenti
import PDFDocument from 'pdfkit';
import { formattaEuro, rigaPagamento, rigaSdiSedeCliente } from './pdfFatturaTesti.js';

export interface FatturaPdfRigaData {
  descrizione: string;
  quantita?: number;
  unitaMisura?: string;
  prezzoUnitarioCent?: number;
  aliquotaIva?: number;
  naturaEsenzione?: string | null;
  scontoPercentuale?: number;
  importo: number; // centesimi
}

export interface FatturaPdfData {
  numero: string;
  data: string;
  tipoDocumento: string;
  fatturaOrigine?: { numero: string; data?: string };
  clienteNome: string;
  clientePiva?: string;
  clienteCodiceFiscale?: string;
  clienteSede?: string;
  clienteSdiCode?: string;
  tenantNome: string;
  tenantIban?: string;
  tenantPiva?: string;
  tenantCodiceFiscale?: string;
  tenantSede?: string;
  righe: FatturaPdfRigaData[];
  totaleImponibileEuro?: number;
  totaleCassaEuro?: number;
  totaleIvaEuro?: number;
  esigibilitaIva?: string;
  totaleRitenutaEuro?: number;
  totaleBolloEuro?: number;
  totaleEuro: number;
  nettoAPagareEuro?: number;
  condizionePagamento?: string;
  metodoPagamento?: string;
  scadenze?: Array<{ numeroRata: number; importoEuro: number; dataScadenza: string }>;
  scadenzeIndicative?: boolean;
  note?: string;
  notePiePagina?: string;
}

const MARGINE = 40;
const FONT = 'Helvetica';

function pdfDocToBuffer(doc: PDFKit.PDFDocument): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.end();
  });
}

export async function generateInvoicePdfBuffer(data: FatturaPdfData): Promise<Buffer> {
  const isNote = data.tipoDocumento === 'nota_credito';
  const proforma = data.tipoDocumento === 'proforma';
  const titoloDoc = proforma ? 'Avviso di parcella - Proforma' : isNote ? 'Nota di credito' : 'Fattura';
  const doc = new PDFDocument({
    size: 'A4',
    margin: MARGINE,
    compress: false,
    bufferPages: true,
    info: {
      Title: proforma ? titoloDoc : `${titoloDoc} ${data.numero}`,
      Author: data.tenantNome,
      Subject: titoloDoc,
    },
  });

  const larghezzaUtile = doc.page.width - MARGINE * 2;

  // 1. Intestazione Studio
  doc.font(`${FONT}-Bold`).fontSize(16).fillColor('#1e3a8a').text(data.tenantNome.toUpperCase(), MARGINE, MARGINE, { width: larghezzaUtile });
  doc.font(FONT).fontSize(8.5).fillColor('#475569');
  let yStudio = doc.y + 4;
  if (data.tenantSede) {
    doc.text(`Sede: ${data.tenantSede}`, MARGINE, yStudio, { width: larghezzaUtile });
    yStudio = doc.y + 2;
  }
  const codiciStudio = [
    data.tenantPiva ? `P.IVA: ${data.tenantPiva}` : null,
    data.tenantCodiceFiscale ? `C.F.: ${data.tenantCodiceFiscale}` : null,
  ].filter(Boolean).join(' | ');
  if (codiciStudio) {
    doc.text(codiciStudio, MARGINE, yStudio, { width: larghezzaUtile });
    yStudio = doc.y + 2;
  }

  // Filetto separatore
  yStudio += 4;
  doc.moveTo(MARGINE, yStudio).lineTo(MARGINE + larghezzaUtile, yStudio).strokeColor('#cbd5e1').lineWidth(1).stroke();
  yStudio += 10;

  // 2. Riquadro Dati Documento & Riquadro Committente (2 Colonne affiancate)
  const colWidth = (larghezzaUtile - 16) / 2;
  const col1X = MARGINE;
  const col2X = MARGINE + colWidth + 16;
  const yBoxes = yStudio;
  const testoPagamento = isNote ? '' : rigaPagamento(data.condizionePagamento, data.metodoPagamento);
  const testoSdiSede = rigaSdiSedeCliente(data);
  const codiciCliente = [
    data.clientePiva ? `P.IVA: ${data.clientePiva}` : null,
    data.clienteCodiceFiscale ? `C.F.: ${data.clienteCodiceFiscale}` : null,
  ].filter(Boolean).join(' | ');
  const documento = [titoloDoc.toUpperCase(), proforma ? 'Documento non fiscale' : `Numero: ${data.numero}`, `Data: ${data.data}`, testoPagamento];
  const committente = ['COMMITTENTE / CESSIONARIO', data.clienteNome, codiciCliente, testoSdiSede];
  const larghezzaBox = colWidth - 16;
  const stileBox = (indice: number) => {
    doc.font(indice === 0 ? `${FONT}-Bold` : FONT).fontSize(indice === 0 ? 10 : 8.5).fillColor('#334155');
  };
  const altezzaBox = (righe: string[]) => righe.reduce((totale, testo, indice) => {
    stileBox(indice);
    return testo ? totale + doc.heightOfString(testo, { width: larghezzaBox }) + 4 : totale;
  }, 16);
  const altezzaRiquadri = Math.max(altezzaBox(documento), altezzaBox(committente));
  const scriviBox = (x: number, righe: string[]) => {
    doc.rect(x, yBoxes, colWidth, altezzaRiquadri).fillAndStroke('#f8fafc', '#e2e8f0');
    let y = yBoxes + 8;
    righe.forEach((testo, indice) => {
      if (!testo) return;
      stileBox(indice);
      doc.text(testo, x + 8, y, { width: larghezzaBox });
      y = doc.y + 4;
    });
  };

  scriviBox(col1X, documento);
  scriviBox(col2X, committente);

  let curY = yBoxes + altezzaRiquadri + 14;
  const nuovaPaginaSeServe = (altezza: number) => {
    if (curY + altezza <= doc.page.height - MARGINE) return false;
    doc.addPage();
    curY = MARGINE;
    return true;
  };

  // 3. Tabella Righe Prestazioni / Articoli
  const intestazioneTabella = () => {
    doc.rect(MARGINE, curY, larghezzaUtile, 18).fill('#1e3a8a');
    doc.font(`${FONT}-Bold`).fontSize(8).fillColor('#ffffff');
    doc.text('DESCRIZIONE PRESTAZIONE / ARTICOLO', MARGINE + 8, curY + 5, { width: larghezzaUtile * 0.5 });
    doc.text('Q.TÀ', MARGINE + larghezzaUtile * 0.52, curY + 5, { width: larghezzaUtile * 0.1, align: 'center' });
    doc.text('P.UNITARIO', MARGINE + larghezzaUtile * 0.63, curY + 5, { width: larghezzaUtile * 0.15, align: 'right' });
    doc.text('IVA', MARGINE + larghezzaUtile * 0.79, curY + 5, { width: larghezzaUtile * 0.08, align: 'center' });
    doc.text('TOT. RIGA', MARGINE + larghezzaUtile * 0.86, curY + 5, { width: larghezzaUtile * 0.13, align: 'right' });
    curY += 20;
  };
  intestazioneTabella();

  for (const [indice, riga] of data.righe.entries()) {
    const descrizione = [riga.descrizione,
      riga.scontoPercentuale ? `Sconto: ${riga.scontoPercentuale.toLocaleString('it-IT')}%` : '',
      riga.naturaEsenzione ? `Natura IVA: ${riga.naturaEsenzione}` : '',
    ].filter(Boolean).join('\n');
    const quantita = `${riga.quantita?.toLocaleString('it-IT', { maximumFractionDigits: 9 }) ?? ''} ${riga.unitaMisura || ''}`.trim();
    const larghezzaDescrizione = larghezzaUtile * 0.49;
    const larghezzaQuantita = larghezzaUtile * 0.1;
    doc.font(FONT).fontSize(8.5);
    const rigaH = Math.max(18, doc.heightOfString(descrizione, { width: larghezzaDescrizione }) + 8,
      doc.heightOfString(quantita, { width: larghezzaQuantita }) + 8);
    if (nuovaPaginaSeServe(rigaH)) intestazioneTabella();
    const isEven = indice % 2 === 0;
    if (isEven) {
      doc.rect(MARGINE, curY - 2, larghezzaUtile, rigaH).fill('#f8fafc');
    }
    doc.font(FONT).fontSize(8.5).fillColor('#0f172a');
    doc.text(descrizione, MARGINE + 8, curY + 2, { width: larghezzaDescrizione });
    doc.text(quantita, MARGINE + larghezzaUtile * 0.52, curY + 2, { width: larghezzaQuantita, align: 'center' });
    if (riga.prezzoUnitarioCent !== undefined) doc.text(formattaEuro(riga.prezzoUnitarioCent / 100), MARGINE + larghezzaUtile * 0.63, curY + 2, { width: larghezzaUtile * 0.15, align: 'right' });
    if (riga.aliquotaIva !== undefined) doc.text(`${riga.aliquotaIva.toLocaleString('it-IT')}%`, MARGINE + larghezzaUtile * 0.79, curY + 2, { width: larghezzaUtile * 0.08, align: 'center' });
    doc.text(formattaEuro(riga.importo / 100), MARGINE + larghezzaUtile * 0.86, curY + 2, { width: larghezzaUtile * 0.13, align: 'right' });
    curY += rigaH;
  }

  const ivaSplit = data.esigibilitaIva === 'split' && !isNote ? data.totaleIvaEuro ?? 0 : 0;
  const extraRiepilogo = [data.totaleCassaEuro, data.totaleIvaEuro, data.totaleBolloEuro, data.totaleRitenutaEuro, ivaSplit].filter(valore => (valore ?? 0) > 0).length;
  const altezzaRiepilogo = Math.max(110, 36 + (2 + extraRiepilogo) * 13);
  nuovaPaginaSeServe(altezzaRiepilogo + 24);
  curY += 10;
  doc.moveTo(MARGINE, curY).lineTo(MARGINE + larghezzaUtile, curY).strokeColor('#cbd5e1').lineWidth(0.5).stroke();
  curY += 12;

  // 4. Sezione Totali & Coordinate Bancarie (2 Colonne affiancate)
  const sumColWidth = larghezzaUtile * 0.45;
  const bankColWidth = larghezzaUtile * 0.5;
  const ySummary = curY;

  if (isNote && data.fatturaOrigine) {
    doc.rect(MARGINE, ySummary, bankColWidth, 58).fillAndStroke('#f1f5f9', '#cbd5e1');
    doc.font(`${FONT}-Bold`).fontSize(9).fillColor('#1e293b').text('FATTURA DI RIFERIMENTO', MARGINE + 8, ySummary + 8);
    doc.font(FONT).fontSize(8).fillColor('#475569');
    doc.text(`Numero: ${data.fatturaOrigine.numero}`, MARGINE + 8, ySummary + 24, { width: bankColWidth - 16 });
    if (data.fatturaOrigine.data) doc.text(`Data: ${data.fatturaOrigine.data}`, MARGINE + 8, ySummary + 38, { width: bankColWidth - 16 });
  } else if (!isNote) {
    const iban = !data.metodoPagamento || data.metodoPagamento === 'bonifico' ? data.tenantIban?.trim() : undefined;
    const scadenze = data.scadenze ?? [];
    if (iban || scadenze.length) {
      doc.rect(MARGINE, ySummary, bankColWidth, 110).fillAndStroke('#f1f5f9', '#cbd5e1');
      doc.font(`${FONT}-Bold`).fontSize(9).fillColor('#1e293b').text('DATI DI PAGAMENTO', MARGINE + 8, ySummary + 8);
      if (iban) {
        doc.font(FONT).fontSize(8).fillColor('#475569');
        doc.text(`IBAN: ${iban}`, MARGINE + 8, ySummary + 24, { width: bankColWidth - 16 });
        if (!proforma) doc.text(`Causale: Fattura ${data.numero}`, MARGINE + 8, ySummary + 38, { width: bankColWidth - 16 });
      }
      if (scadenze.length) {
        const yScadenze = ySummary + (iban ? 56 : 24);
        const titoloScadenze = data.scadenzeIndicative ? 'Scadenze indicative:' : scadenze.length > 3 ? 'Prime 3 scadenze:' : 'Scadenze:';
        doc.font(`${FONT}-Bold`).fontSize(8).fillColor('#334155').text(titoloScadenze, MARGINE + 8, yScadenze);
        doc.font(FONT).fontSize(7.5).fillColor('#475569');
        for (const [indice, scadenza] of scadenze.slice(0, 3).entries()) {
          doc.text(`Rata ${scadenza.numeroRata}: ${formattaEuro(scadenza.importoEuro)} entro il ${scadenza.dataScadenza}`, MARGINE + 12, yScadenze + 12 + indice * 11);
        }
      }
    }
  }

  // Box Totali Finanziari a Destra
  const sumX = MARGINE + larghezzaUtile - sumColWidth;
  doc.rect(sumX, ySummary, sumColWidth, altezzaRiepilogo).fillAndStroke('#f8fafc', '#e2e8f0');
  let sumY = ySummary + 8;

  const rigaTotale = (label: string, valoreEur: number, isBold = false) => {
    doc.font(isBold ? `${FONT}-Bold` : FONT).fontSize(8.5).fillColor(isBold ? '#0f172a' : '#475569');
    doc.text(label, sumX + 8, sumY, { width: sumColWidth * 0.6 });
    doc.text(formattaEuro(valoreEur), sumX + sumColWidth * 0.6, sumY, { width: sumColWidth * 0.35, align: 'right' });
    sumY += 13;
  };

  const impEur = data.totaleImponibileEuro !== undefined ? data.totaleImponibileEuro : data.totaleEuro;
  rigaTotale('Imponibile:', impEur);
  if (data.totaleCassaEuro && data.totaleCassaEuro > 0) {
    rigaTotale('Rivalsa previdenziale:', data.totaleCassaEuro);
  }
  if (data.totaleIvaEuro !== undefined && data.totaleIvaEuro > 0) {
    rigaTotale(data.esigibilitaIva === 'differita' ? 'IVA a esigibilità differita:' : 'IVA:', data.totaleIvaEuro);
  }
  if (data.totaleBolloEuro && data.totaleBolloEuro > 0) {
    rigaTotale('Bollo Virtuale:', data.totaleBolloEuro);
  }

  doc.moveTo(sumX + 6, sumY).lineTo(sumX + sumColWidth - 6, sumY).strokeColor('#cbd5e1').lineWidth(0.5).stroke();
  sumY += 4;
  rigaTotale(proforma ? 'TOTALE PROFORMA:' : isNote ? 'TOTALE NOTA DI CREDITO:' : 'TOTALE FATTURA:', data.totaleEuro, true);

  if (data.totaleRitenutaEuro && data.totaleRitenutaEuro > 0) {
    rigaTotale("Ritenuta d'acconto:", -data.totaleRitenutaEuro);
  }
  if (ivaSplit > 0) rigaTotale('IVA split payment:', -ivaSplit);

  const nettoEur = data.nettoAPagareEuro !== undefined ? data.nettoAPagareEuro : data.totaleEuro;
  doc.rect(sumX + 4, sumY - 2, sumColWidth - 8, 18).fill('#1e3a8a');
  doc.font(`${FONT}-Bold`).fontSize(9).fillColor('#ffffff');
  doc.text(isNote ? 'NETTO A CREDITO:' : 'NETTO A PAGARE:', sumX + 8, sumY + 3);
  doc.text(formattaEuro(nettoEur), sumX + sumColWidth * 0.5, sumY + 3, { width: sumColWidth * 0.45, align: 'right' });

  // 5. Note a piè di pagina
  curY = ySummary + altezzaRiepilogo + 12;
  for (const [titolo, testo] of [['Note:', data.note], ['Note a piè di pagina:', data.notePiePagina]]) {
    if (!testo || !titolo) continue;
    nuovaPaginaSeServe(24);
    doc.font(`${FONT}-Bold`).fontSize(8).fillColor('#475569').text(titolo, MARGINE, curY);
    doc.font(FONT).fontSize(7.5).fillColor('#64748b').text(testo, MARGINE, curY + 10, { width: larghezzaUtile });
    curY = doc.y + 10;
  }

  const pagine = doc.bufferedPageRange();
  const testoFooter = proforma ? 'Proforma - Documento non fiscale' : 'Copia PDF generata con BluMan';
  for (let pagina = pagine.start; pagina < pagine.start + pagine.count; pagina += 1) {
    doc.switchToPage(pagina);
    const etichetta = pagine.count === 1 ? testoFooter : `${testoFooter}  |  ${pagina + 1}/${pagine.count}`;
    doc.font(FONT).fontSize(7).fillColor('#94a3b8');
    doc.text(etichetta, (doc.page.width - doc.widthOfString(etichetta)) / 2, doc.page.height - 30, { lineBreak: false });
  }

  return await pdfDocToBuffer(doc);
}
