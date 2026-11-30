// Punto 2 piano gap — Verbale di firma.
//
// FirmaElettronica contiene i dati probatori (hash, IP, canale verificato, OTP collegata,
// eventuale grafometrica) ma non un documento umano-leggibile che riassuma l'evento. Questo
// builder puro genera il PDF del verbale con pdfkit a partire dai dati del sigillo e della
// firma: nessuna lettura DB qui, solo resa grafica di dati già raccolti dal chiamante.
//
// Il verbale è un atto certificativo: dice esattamente quello che la piattaforma ha
// registrato, niente di più. Se l'IP manca scrive "non registrato", se l'OTP non c'è
// (manuale_scansionata / qualificata_esterna) la sezione è omessa, e per la firma
// qualificata esterna dichiara che il certificato non è stato validato — un'etichetta non
// può promettere più di quanto è avvenuto.

import PDFDocument from 'pdfkit';
import { mascheraRecapito } from './otpService.js';
import { DESCRIZIONE_LIVELLO_FIRMA, normalizzaLivelloFirma } from './livelloFirmaService.js';

export interface DatiOtpVerbale {
  canale: string;
  target: string;
  targetDichiarato: boolean;
  targetAnagrafica: string | null;
  ultimoInvioAt?: Date | string | null;
  usatoAt?: Date | string | null;
}

/**
 * Marca temporale RFC 3161 legata al sigillo. `ok: false` non è un errore del verbale:
 * la firma resta valida, e il verbale dichiara perché la marca non c'è. `impronta` è
 * l'impronta esatta inviata alla TSA (qui: il digest del sigillo), `tokenHash` lo
 * SHA-256 del token conservato accanto alla firma.
 */
export interface DatiMarcaTemporaleVerbale {
  ok: boolean;
  impronta: string | null;
  tsa: string | null;
  genTime: string | null;
  policy: string | null;
  serialNumber: string | null;
  tokenHash: string | null;
  avviso: string | null;
  errore: string | null;
}

export interface DatiVerbaleFirma {
  signatureId: string;
  tipoFirma: string; // fea_otp | manuale_scansionata | qualificata_esterna
  standard: string;
  documentoTitolo: string;
  /** SHA-256 del contenuto firmato: è l'impronta su cui si fissa il valore probatorio. */
  documentoHash: string;
  /**
   * Ambito della firma: serve a dire **cosa copre** l'impronta. Per la lettera d'incarico non
   * è l'impronta di un file — la lettera non è archiviata — ma dei dati dell'incarico e della
   * versione delle clausole del mandato (§8.4): dirlo è parte del valore del verbale.
   */
  ambito?: string | null;
  firmatarioNome: string;
  firmatarioRuolo: string | null;
  /** Nome del cliente (scheda anagrafica) a cui appartiene il firmatario. */
  clienteNome?: string | null;
  canaleVerificato: string | null;
  timestampIso: string;
  ipAddress: string | null;
  userAgent: string | null;
  /** Sigillo HMAC-SHA256 (chiave del server): lega insieme tutti gli elementi del verbale. */
  sha256Digest: string;
  /** Presente solo se un codice OTP è stato effettivamente usato per questa firma. */
  otp?: DatiOtpVerbale | null;
  /** Data URL della grafometrica raccolta sul portale (§1.11), se presente. */
  firmaGrafometricaPng?: string | null;
  /** Per manuale_scansionata/qualificata_esterna: impronta del file ricaricato. */
  fileFirmatoHash?: string | null;
  /**
   * Piano §3.1 — valore legale effettivo della firma apposta (ses|fea|feq), scritto dal
   * server al momento della firma. Per le firme storiche precedenti alla migrazione può
   * mancare: si normalizza su 'ses', che è il valore che hanno sempre avuto.
   */
  valoreLegale?: string | null;
  // Fase 3 FEA (misura 3) — certificato di sessione: null quando la firma non proviene
  // dal flusso FEA del portale (firme SES, canale file, righe pre-Fase 3).
  sessionId?: string | null;
  /** Momento del login del firmatario sul portale (claim `iat` del token di sessione). */
  loginAt?: Date | string | null;
  // Fase 3 FEA (misura 1) — documento di riconoscimento caricato una tantum dal
  // firmatario: quando presente l'hash è entrato nel digest del sigillo.
  docRiconoscimentoHash?: string | null;
  docRiconoscimentoTipo?: string | null;
  /** Marca temporale RFC 3161: presente quando la richiesta è stata fatta (riuscita o no). */
  marcaTemporale?: DatiMarcaTemporaleVerbale | null;
}

/**
 * Descrizione in chiaro del tipo di firma: il valore tecnico da solo non parla.
 *
 * `valoreLegale` è opzionale per retrocompatibilità (le chiamate e i test esistenti
 * passano solo il meccanismo): senza di esso `fea_otp` continua a dichiararsi SES,
 * che è il valore che tutte le firme storiche di quel tipo hanno sempre avuto.
 * Fase 3: lo stesso meccanismo `fea_otp`, percorso dal flusso misurato (grafometrica
 * obbligatoria + sessione certificata + firmatario identificato), produce FEA — e il
 * verbale deve dichiarare il valore effettivo scritto dal server, non il meccanismo.
 */
export function descrizioneTipoFirma(tipoFirma: string, valoreLegale?: string | null): string {
  switch (tipoFirma) {
    case 'fea_otp':
      return valoreLegale === 'fea'
        ? 'Firma Elettronica Avanzata con codice OTP monouso verificato, firma grafica e sessione certificata · eIDAS art. 26 / art. 25 CAD'
        : 'Firma Elettronica Semplice con codice OTP monouso verificato · art. 20 CAD';
    case 'manuale_scansionata':
      return 'Sottoscrizione autografa su carta, scansionata e ricaricata dal firmatario';
    case 'qualificata_esterna':
      return 'Firma Elettronica Qualificata (QES) apposta con provider esterno';
    // La firma dello studio (§8.2/§8.3 del piano firma, dal 03/10/2026): il meccanismo è
    // grafometrica o OTP, ma il record la marca `studio` perché è la *parte* che conta qui —
    // senza questo caso il verbale stampava la parola nuda «studio» nel campo Tipo di firma.
    case 'studio':
      return valoreLegale === 'fea'
        ? 'Sottoscrizione dello studio · Firma Elettronica Avanzata (FEA) · art. 20 c. 1-bis CAD'
        : 'Sottoscrizione dello studio · Firma Elettronica Semplice (SES) · art. 20 CAD';
    default:
      return tipoFirma;
  }
}

function formattaData(iso: Date | string | null | undefined): string {
  if (!iso) return 'non registrato';
  const data = typeof iso === 'string' ? new Date(iso) : iso;
  if (Number.isNaN(data.getTime())) return 'non registrato';
  const utc = data.toLocaleString('it-IT', {
    timeZone: 'UTC',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  return `${utc} UTC`;
}

/** Converte un data URL in Buffer per pdfkit; null se non è un'immagine incorporabile. */
function dataUrlABuffer(dataUrl: string): Buffer | null {
  const match = /^data:image\/(png|jpeg|jpg);base64,(.+)$/i.exec(dataUrl.trim());
  const base64 = match?.[2];
  if (!base64) return null;
  try {
    return Buffer.from(base64, 'base64');
  } catch {
    return null;
  }
}

const MARGINE = 46;
const FONT = 'Helvetica';
const NERO = '#0f172a';
const GRIGIO = '#64748b';

function pdfDocToBuffer(doc: PDFKit.PDFDocument): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.end();
  });
}

/** Intestazione di sezione: filetto grigio + titolo maiuscolo. */
function sezione(doc: PDFKit.PDFDocument, titolo: string): void {
  doc.moveDown(0.9);
  const y = doc.y;
  doc.moveTo(MARGINE, y).lineTo(doc.page.width - MARGINE, y).lineWidth(0.6).stroke('#cbd5e1');
  doc.moveDown(0.4);
  doc.font(`${FONT}-Bold`).fontSize(10).fillColor(NERO).text(titolo.toUpperCase(), MARGINE);
  doc.moveDown(0.35);
}

/** Coppia etichetta/valore su una riga; il valore lungo va a capo rientrato. */
function riga(doc: PDFKit.PDFDocument, etichetta: string, valore: string): void {
  const larghezza = doc.page.width - MARGINE * 2;
  const altezzaEtichetta = doc.font(`${FONT}-Bold`).fontSize(9).heightOfString(etichetta, { width: larghezza });
  const altezzaValore = doc.font(FONT).fontSize(9.5).heightOfString(valore, { width: larghezza - 8 });
  const altezzaRiga = altezzaEtichetta + altezzaValore + 1.5;
  const fondo = doc.page.height - doc.page.margins.bottom;
  if (doc.y + altezzaRiga > fondo && altezzaRiga <= fondo - doc.page.margins.top) doc.addPage();
  doc.font(`${FONT}-Bold`).fontSize(9).fillColor(GRIGIO).text(etichetta, MARGINE, doc.y, { width: larghezza });
  doc.font(FONT).fontSize(9.5).fillColor(NERO).text(valore, MARGINE + 8, doc.y + 1.5, {
    width: larghezza - 8,
    lineBreak: true,
  });
  doc.moveDown(0.25);
}

/**
 * Genera il PDF del verbale di firma. `compress: false` mantiene il contenuto ispezionabile
 * (il verbale è un atto che deve poter essere verificato anche a occhio nudo sul file).
 */
export function generaPdfVerbaleFirma(dati: DatiVerbaleFirma): Promise<Buffer> {
  const doc = new PDFDocument({ size: 'A4', margin: MARGINE, compress: false, bufferPages: true });
  scriviVerbaleFirma(doc, dati);
  return pdfDocToBuffer(doc);
}

export function scriviVerbaleFirma(doc: PDFKit.PDFDocument, dati: DatiVerbaleFirma): void {
  // Testata
  doc.font(`${FONT}-Bold`).fontSize(16).fillColor(NERO)
    .text('Verbale di firma elettronica', MARGINE, MARGINE);
  doc.moveDown(0.3);
  doc.font(FONT).fontSize(9).fillColor(GRIGIO)
    .text('Atto generato automaticamente dalla piattaforma a registrazione della firma. Documento certificativo: non modificabile e non soggetto a richieste di revisione.', MARGINE, doc.y, {
      width: doc.page.width - MARGINE * 2,
    });
  doc.moveDown(0.5);
  doc.font(`${FONT}-Bold`).fontSize(10).fillColor('#4338ca')
    .text(`Identificativo firma: ${dati.signatureId}`, MARGINE);

  // Documento firmato
  sezione(doc, 'Documento sottoscritto');
  riga(doc, 'Titolo', dati.documentoTitolo);
  riga(doc, 'Impronta SHA-256', dati.documentoHash.toLowerCase());
  if (dati.ambito === 'engagement_letter') {
    riga(
      doc,
      "Cosa copre l'impronta",
      "Il progetto e il contenuto della proposta predisposta dal server: parti, clausole e corrispettivi. Non è l'impronta dei byte del PDF firmato.",
    );
  }
  if (dati.fileFirmatoHash) {
    riga(doc, 'Impronta SHA-256 del file ricaricato', dati.fileFirmatoHash.toLowerCase());
  }

  // Firmatario
  sezione(doc, 'Firmatario');
  riga(doc, 'Nome e cognome', dati.firmatarioNome);
  if (dati.firmatarioRuolo) riga(doc, 'Ruolo dichiarato', dati.firmatarioRuolo);
  if (dati.clienteNome) riga(doc, 'Cliente', dati.clienteNome);
  // Fase 3 FEA — documento di riconoscimento: citato solo se davvero caricato, stesso
  // principio delle righe condizionali qui sopra. Le firme SES e quelle storiche non
  // lo hanno, e la sua assenza non va scritta come "non registrato" in un verbale che
  // non lo richiede: si omette, come per l'OTP.
  if (dati.docRiconoscimentoHash) {
    riga(doc, 'Documento di riconoscimento', dati.docRiconoscimentoTipo || 'caricato dal firmatario');
    riga(doc, 'Impronta SHA-256 documento di riconoscimento', dati.docRiconoscimentoHash.toLowerCase());
  }

  // Modalità di firma
  sezione(doc, 'Modalità di sottoscrizione');
  riga(doc, 'Tipo di firma', descrizioneTipoFirma(dati.tipoFirma, dati.valoreLegale));
  riga(doc, 'Standard di riferimento', dati.standard);
  // Il valore legale è quello effettivo scritto dal server (vincolo 7), mai dichiarato dal
  // firmatario: normalizzato perché le firme pre-migrazione possono non avere il campo.
  riga(doc, 'Valore legale della firma', DESCRIZIONE_LIVELLO_FIRMA[normalizzaLivelloFirma(dati.valoreLegale)]);
  if (dati.canaleVerificato) riga(doc, 'Verifica del firmatario', dati.canaleVerificato);

  // Dati della registrazione
  sezione(doc, 'Dati della registrazione');
  riga(doc, 'Data e ora (UTC)', formattaData(dati.timestampIso));
  riga(doc, 'Indirizzo IP', dati.ipAddress ?? 'non registrato');
  riga(doc, 'User agent', dati.userAgent ?? 'non registrato');
  // Fase 3 FEA (misura 3) — certificato di sessione: lega la firma al login verificato
  // dello stesso firmatario. Solo per le firme prodotte dal flusso misurato del portale;
  // per le SES e le storiche la coppia non esiste e si omette.
  if (dati.sessionId) {
    riga(doc, 'Sessione portale certificata', dati.sessionId);
    riga(doc, 'Momento del login del firmatario', formattaData(dati.loginAt));
  }
  // A12 — il sigillo è un HMAC-SHA256 con la chiave del server, non un'impronta ricalcolabile.
  riga(doc, 'Sigillo HMAC-SHA256', dati.sha256Digest.toLowerCase());

  // Marca temporale RFC 3161 — sezione presente solo se la richiesta è stata fatta.
  // Quando la TSA non ha risposto, il verbale lo dice: un'assenza dichiarata è un
  // fatto documentato, un'assenza taciuta è una lacuna che sembra una svista.
  if (dati.marcaTemporale) {
    sezione(doc, 'Marca temporale RFC 3161');
    if (dati.marcaTemporale.ok) {
      riga(doc, 'Ora attestata dalla TSA (UTC)', formattaData(dati.marcaTemporale.genTime));
      riga(doc, 'Autorità di marca temporale', dati.marcaTemporale.tsa ?? 'non registrata');
      if (dati.marcaTemporale.policy) riga(doc, 'Policy', dati.marcaTemporale.policy);
      if (dati.marcaTemporale.serialNumber) {
        riga(doc, 'Numero di serie del token', dati.marcaTemporale.serialNumber);
      }
      if (dati.marcaTemporale.impronta) {
        riga(doc, 'Impronta marcata (SHA-256)', dati.marcaTemporale.impronta.toLowerCase());
      }
      if (dati.marcaTemporale.tokenHash) {
        riga(doc, 'Impronta SHA-256 del token conservato', dati.marcaTemporale.tokenHash.toLowerCase());
      }
      riga(doc, 'Conservazione del token', 'Il token RFC 3161 è conservato nella registrazione della firma.');
      riga(
        doc,
        'Verifica del token',
        dati.marcaTemporale.avviso ||
          'La piattaforma non ha validato la firma crittografica del token, la catena del certificato e la revoca.',
      );
    } else {
      riga(
        doc,
        'Esito',
        `Marca temporale non ottenuta${dati.marcaTemporale.tsa ? ` dalla TSA ${dati.marcaTemporale.tsa}` : ''}: ${
          dati.marcaTemporale.errore || 'motivo non registrato'
        }. La firma resta valida: la marca temporale non è un requisito della sua apposizione.`,
      );
    }
  }

  // Sezione OTP — solo se un codice è stato davvero usato: per manuale_scansionata e
  // qualificata_esterna senza OTP va omessa, non lasciata vuota.
  if (dati.otp) {
    const otp = dati.otp;
    sezione(doc, 'Verifica con codice OTP monouso');
    const nomiCanale: Record<string, string> = { whatsapp: 'WhatsApp', email: 'email', telegram: 'Telegram' };
    riga(doc, 'Canale di consegna', nomiCanale[otp.canale] || otp.canale);
    riga(doc, 'Recapito di consegna', mascheraRecapito(otp.target));
    riga(doc, 'Origine del recapito', otp.targetDichiarato
      ? `dichiarato dal firmatario in fase di firma${otp.targetAnagrafica ? ` (in anagrafica: ${mascheraRecapito(otp.targetAnagrafica)})` : ''}`
      : 'da scheda anagrafica');
    riga(doc, 'Ultimo invio del codice', formattaData(otp.ultimoInvioAt));
    riga(doc, 'Codice utilizzato il', formattaData(otp.usatoAt));
  }

  // Firma grafometrica — incorporata solo se presente e decodificabile; un errore di
  // decodifica non deve far fallire l'intero verbale.
  if (dati.firmaGrafometricaPng) {
    const immagine = dataUrlABuffer(dati.firmaGrafometricaPng);
    if (immagine) {
      try {
        const larghezzaMax = 180;
        const altezzaMax = 90;
        const fondo = doc.page.height - doc.page.margins.bottom;
        if (doc.y + altezzaMax + 64 > fondo) doc.addPage();
        sezione(doc, 'Firma grafometrica');
        const inizioFirma = doc.y;
        doc.image(immagine, MARGINE, inizioFirma, { fit: [larghezzaMax, altezzaMax] });
        doc.y = Math.max(doc.y, inizioFirma + altezzaMax);
      } catch {
        // Immagine non incorporabile: il dato resta nel sigillo, il verbale prosegue.
      }
    }
  }

  // Chiusura
  doc.moveDown(1.2);
  doc.font(FONT).fontSize(8).fillColor(GRIGIO)
    .text('Il presente verbale è stato generato automaticamente dal sistema al momento della registrazione della firma e riflette esclusivamente i dati conservati a database. Non è negoziabile: per contestazioni sul contenuto fa fede il sigillo informatico associato.', MARGINE, doc.y, {
      width: doc.page.width - MARGINE * 2,
    });

}
