import { API_BASE, erroreDellaRisposta, fetchWithTimeout, getAuthHeaders } from './http';

// ── FIRMA ELETTRONICA SEMPLICE: CANALI, OTP, FILE FIRMATO ──────────────────
//
// Qui c'erano due ripieghi che rendevano la firma una finzione:
//
//   · se `/portal/request-otp` non rispondeva, la funzione restituiva
//     `{ ok: true, devOtp: '482910', maskedTarget: '+39 333 *** 6278' }`. Il portale
//     mostrava "codice inviato" e il numero di una persona reale, senza che partisse niente;
//   · se `/portal/verify-otp-and-sign` non rispondeva, digitando `482910` o `123456` il
//     browser fabbricava da sé un sigillo eIDAS — id, timestamp e un SHA-256 costante che
//     è l'hash della stringa vuota — e il portale lo mostrava come firma apposta. Nessuna
//     riga a database: la firma esisteva solo nella schermata, e chiunque leggesse il
//     bundle JavaScript conosceva le due cifre per produrne una.
//
// Ora un errore è un errore. Se il backend non risponde la firma non avviene, e il
// cliente legge perché.

export type CanaleOtp = 'whatsapp' | 'email' | 'telegram' | 'signal';
export type AmbitoFirma = 'engagement_letter' | 'documento_vault' | 'modulo_completato' | 'addendum';

export interface CanaleFirma {
  canale: CanaleOtp;
  disponibile: boolean;
  motivo?: string;
  recapitoMascherato: string | null;
}

/** Su quali canali il cliente può ricevere il codice, e perché non sugli altri. */
export async function canaliFirmaApi(clienteId?: string): Promise<{
  ok: boolean;
  canalePreferito: CanaleOtp | null;
  canali: CanaleFirma[];
  botTelegram: string | null;
  /**
   * Fase 3 FEA (misura 1) — l'elenco chiuso dei firmatari che l'anagrafica ammette
   * (nome del cliente o legale rappresentante in referentiJson). Il server lo espone
   * per offrirlo come scelta nel selettore, e lo fa rispettare in tutte le rotte di firma.
   */
  firmatariAmmessi: string[];
}> {
  const query = clienteId ? `?clienteId=${encodeURIComponent(clienteId)}` : '';
  const res = await fetchWithTimeout(`${API_BASE}/portal/canali-firma${query}`, { headers: getAuthHeaders() });
  if (!res.ok) throw await erroreDellaRisposta(res, 'Impossibile leggere i canali di firma disponibili.');
  return await res.json();
}

export interface AnteprimaLetteraIncarico {
  html: string;
  versione: string;
  importi: { totaleCentesimi: number; scontoApplicatoCentesimi: number };
}

export async function anteprimaLetteraIncaricoApi(progettoId: string, clienteId: string): Promise<AnteprimaLetteraIncarico> {
  const query = new URLSearchParams({ clienteId });
  const url = `${API_BASE}/portal/lettera-incarico/${encodeURIComponent(progettoId)}?${query}`;
  const res = await fetchWithTimeout(url, { headers: getAuthHeaders() });
  if (!res.ok) throw await erroreDellaRisposta(res, 'Impossibile caricare la lettera d’incarico.');
  return await res.json();
}

export async function requestPortalOtpApi(input: {
  canale: CanaleOtp;
  ambito?: AmbitoFirma;
  riferimentoId?: string;
  versioneLettera?: string;
  /** Recapito diverso da quello in anagrafica, digitato dal firmatario. */
  recapitoDichiarato?: string;
  clienteId?: string;
  signerName?: string;
}): Promise<{
  ok: boolean;
  canale: CanaleOtp;
  maskedTarget: string;
  recapitoDichiarato: boolean;
  expiresInSeconds: number;
  reinviiRimanenti: number;
  attesaReinvioSecondi: number;
}> {
  const res = await fetchWithTimeout(
    `${API_BASE}/portal/request-otp`,
    { method: 'POST', headers: getAuthHeaders(), body: JSON.stringify(input) },
    15000, // La consegna passa da WhatsApp Cloud API o da un SMTP: 8 secondi sono pochi.
  );
  if (!res.ok) throw await erroreDellaRisposta(res, 'Invio del codice non riuscito.');
  return await res.json();
}

/**
 * Marca temporale RFC 3161 legata alla firma. `ok: false` non annulla la firma: dice che
 * la TSA non ha risposto (o che lo studio non l'ha configurata) e ne riporta il motivo.
 */
export interface MarcaTemporaleFirma {
  ok: boolean;
  /** Impronta inviata alla TSA (hex): qui coincide con il digest del sigillo. */
  impronta: string | null;
  tsa: string | null;
  /** Ora attestata dalla TSA, ISO 8601. */
  genTime: string | null;
  policy: string | null;
  serialNumber: string | null;
  /** SHA-256 del token conservato: serve a verificarne l'integrità. */
  tokenHash: string | null;
  /** Limiti della verifica dichiarati dalla TSA/adapter (CMS, catena, revoca). */
  avviso: string | null;
  errore: string | null;
}

export interface SigilloFirma {
  id: string;
  signatureId: string;
  tipoFirma: string;
  /** Piano firma §3 — valore legale effettivo (ses|fea|feq) fissato dal server al momento della firma. */
  valoreLegale?: string | null;
  signerName: string;
  documentoTitolo: string;
  timestampIso: string;
  documentoHash: string;
  sha256Digest: string;
  ipAddress: string | null;
  userAgent: string | null;
  canaleVerificato: string;
  standard: string;
  fileFirmatoUrl?: string;
  /** P1.2 — esito della marca temporale ottenuta al momento della firma. */
  marcaTemporale?: MarcaTemporaleFirma | null;
}

export async function verifyPortalOtpAndSignApi(input: {
  otp: string;
  documentoHash?: string;
  versioneLettera?: string;
  signerName?: string;
  firmatarioRuolo?: string;
  documentoTitolo?: string;
  ambito?: AmbitoFirma;
  riferimentoId?: string;
  clienteId?: string;
  /** Grafometrica raccolta dopo l'OTP, allegata al sigillo. */
  firmaGrafometricaPng?: string;
  /**
   * Fase 3 FEA (misura 1) — documento di riconoscimento caricato una tantum dal
   * firmatario (data URL base64). Raccomandato per la FEA, non obbligatorio: quando
   * presente il server lo scandisce, ne calcola l'hash e lo lega al digest del sigillo.
   */
  docRiconoscimentoBase64?: string;
  /** Tipo dichiarato del documento (per il verbale, es. "Carta d'identità"). */
  docRiconoscimentoTipo?: string;
}): Promise<{ ok: boolean; seal: SigilloFirma; progettoAttivato: string | null; message: string }> {
  const res = await fetchWithTimeout(
    `${API_BASE}/portal/verify-otp-and-sign`,
    { method: 'POST', headers: getAuthHeaders(), body: JSON.stringify(input) },
    // La firma può ora attendere la TSA (fino a 5 s) dopo aver registrato il sigillo:
    // il margine copre elaborazione, upload e marca senza tagliare una firma valida.
    25000,
  );
  if (!res.ok) throw await erroreDellaRisposta(res, 'Codice non valido: la firma non è stata apposta.');
  return await res.json();
}

/** Documento scaricato e firmato a penna, o firmato con il provider digitale del cliente. */
export async function firmaConFileApi(input: {
  tipoFirma: 'manuale_scansionata' | 'qualificata_esterna';
  /** Impronta dell'originale: facoltativa per i documenti del fascicolo, vedi sopra. */
  documentoHash?: string;
  filename: string;
  contentBase64: string;
  ambito?: AmbitoFirma;
  riferimentoId?: string;
  clienteId?: string;
  documentoTitolo?: string;
  signerName?: string;
  firmatarioRuolo?: string;
  otp?: string;
}): Promise<{ ok: boolean; seal: SigilloFirma }> {
  const res = await fetchWithTimeout(
    `${API_BASE}/portal/firma-con-file`,
    { method: 'POST', headers: getAuthHeaders(), body: JSON.stringify(input) },
    30000, // Caricamento di un file: qui il timeout breve tagliava le scansioni pesanti.
  );
  if (!res.ok) throw await erroreDellaRisposta(res, 'Caricamento del documento firmato non riuscito.');
  return await res.json();
}

/** Le firme registrate: il cliente vede le proprie, lo studio quelle del tenant. */
export async function elencoFirmeApi(filtri?: { clienteId?: string; ambito?: AmbitoFirma }): Promise<{
  ok: boolean;
  firme: Array<SigilloFirma & {
    ambito: string;
    riferimentoId: string | null;
    firmatarioNome: string;
    firmatarioRuolo: string | null;
    fileFirmatoHash: string | null;
    firmatoAt: string;
    cliente: { id: string; nome: string };
  }>;
}> {
  const params = new URLSearchParams();
  if (filtri?.clienteId) params.set('clienteId', filtri.clienteId);
  if (filtri?.ambito) params.set('ambito', filtri.ambito);
  const query = params.toString() ? `?${params}` : '';
  const res = await fetchWithTimeout(`${API_BASE}/firme${query}`, { headers: getAuthHeaders() });
  if (!res.ok) throw await erroreDellaRisposta(res, 'Impossibile leggere le firme registrate.');
  return await res.json();
}

export async function grafometricaFirmaApi(firmaId: string): Promise<string | null> {
  const res = await fetchWithTimeout(`${API_BASE}/firme/${firmaId}/grafometrica`, { headers: getAuthHeaders() });
  if (!res.ok) return null;
  const body = await res.json();
  return body?.firmaGrafometricaPng ?? null;
}

/**
 * Scarica il token RFC 3161 conservato con la firma. Il token arriva in base64 perché è
 * binario DER: chi chiama lo converte in `.tsr` e lo verifica con
 * `openssl ts -verify -token_in -digest <marcaTemporale.impronta> -in token.tsr -CAfile <CA TSA>`
 * (`-token_in`: il file è il TimeStampToken, non la TimeStampResp).
 */
export async function scaricaMarcaTemporaleApi(firmaId: string): Promise<{
  ok: boolean;
  firma: {
    id: string;
    signatureId: string;
    documentoTitolo: string;
    sigilloDigest: string | null;
    impronta: string | null;
    tsa: string | null;
    genTime: string | null;
    policy: string | null;
    serialNumber: string | null;
    tokenHash: string | null;
    richiestaAt: string | null;
  };
  tokenBase64: string;
}> {
  const res = await fetchWithTimeout(`${API_BASE}/firme/${firmaId}/marca-temporale`, { headers: getAuthHeaders() });
  if (!res.ok) throw await erroreDellaRisposta(res, 'Nessuna marca temporale disponibile per questa firma.');
  return await res.json();
}
