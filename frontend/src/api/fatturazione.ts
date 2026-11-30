import { API_BASE, apiFetch, getAuthHeaders, leggiErroreApi } from './http';
import { erroreEmissione } from './erroriEmissione';
import { toast } from '../components/ui/ToastProvider';
import { queryPaginazione, type ParametriListaPaginata } from './paginazione';
import { cachedQuery, invalidateCache } from './cache';
import { getCurrentTenantId } from '../utils/tenant';
import type { RigaAnteprimaFattura, TotaliAnteprimaFattura } from '../utils/fatturazione';

export interface RigaDocumentoFattura extends RigaAnteprimaFattura {
  id?: string;
  tipo?: 'modulo_completo' | 'modulo_parziale' | 'milestone_libera';
  moduloProgettoId?: string | null;
  articoloId?: string | null;
  percentuale?: number | null;
  descrizione: string;
  unitaMisura: string;
  totaleRigaCentesimi?: number;
  moduloProgetto?: { nome: string } | null;
  articolo?: { nome: string } | null;
}

interface RiferimentoFattura {
  id: string;
  numero: string | null;
  data: string | null;
  stato?: 'bozza' | 'emessa' | 'incassata' | 'annullata';
}

export interface DettaglioFattura extends RiferimentoFattura, TotaliAnteprimaFattura {
  tipoDocumento: 'fattura' | 'nota_credito';
  stato: 'bozza' | 'emessa' | 'incassata' | 'annullata';
  statoSdi?: 'n_a' | 'inviata' | 'consegnata' | 'scartata' | 'mancata_consegna';
  canale: 'sdi' | 'standard';
  cliente: { nome: string; piva?: string | null; codiceFiscale?: string | null } | null;
  progetto: { nome: string } | null;
  righe: RigaDocumentoFattura[];
  tipoCassa: string;
  aliquotaCassa: number;
  aliquotaRitenuta: number;
  esigibilitaIva: string;
  condizionePagamento: string;
  metodoPagamento: string;
  contoAccreditoId?: string | null;
  contoAccredito: { nomeConto: string; iban: string | null; banca: string | null } | null;
  note: string | null;
  notePiePagina?: string | null;
  motivoNotaCredito: string | null;
  fatturaOrigine: RiferimentoFattura | null;
  noteCredito: RiferimentoFattura[];
  operazioniBozza?: { modificabile: boolean; eliminabile: boolean; motivoBlocco: string | null };
  auditLogFatture?: Array<{ azione: string; dettagli?: { modalita?: string; parziale?: boolean; righeOrigineIds?: string[] } | null }>;
  scadenzeIncasso: Array<{
    id: string;
    numeroRata: number;
    dataScadenza: string;
    importoCentesimi: number;
    stato: 'in_attesa' | 'incassato' | 'parziale' | 'scaduto' | 'stornata';
    registrazioniRegistrate: Array<{ importoIncassatoCentesimi: number }>;
  }>;
}

export interface FatturaPortale {
  id: string;
  numero: string;
  tipoDocumento: 'fattura' | 'nota_credito';
  data: string | null;
  stato: 'emessa' | 'incassata';
  pagata: boolean;
  totaleCentesimi: number;
  progettoId: string;
  progetto: string | null;
  prossimaScadenza: { dataScadenza: string; importoCentesimi: number; /** Calcolato dal server: rata non pagata, scadenza prima di oggi. */ scaduta?: boolean } | null;
}

export async function fatturePortaleApi(clienteId?: string): Promise<FatturaPortale[]> {
  const query = clienteId ? `?clienteId=${encodeURIComponent(clienteId)}` : '';
  const res = await apiFetch(`${API_BASE}/portal/fatture${query}`, { headers: getAuthHeaders() });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.errore ?? 'Errore lettura fatture');
  }
  const data = await res.json();
  return data.fatture ?? [];
}

export { ErroreDatiClienteMancanti } from './erroriEmissione';

export async function emettiFatturaApi(input: {
  progettoId: string;
  tipoClienteFiscale: 'privato_italia' | 'business_italia' | 'estero';
  partitaIva?: string;
  codiceFiscale?: string;
  canale: 'sdi' | 'standard';
  righe: Array<{
    tipo: 'modulo_completo' | 'modulo_parziale' | 'milestone_libera';
    moduloProgettoId?: string;
    percentuale?: number;
    importo: number;
    descrizione: string;
  }>;
}) {
  const res = await apiFetch(`${API_BASE}/progetti/${input.progettoId}/fatture`, {
    method: 'POST',
    headers: getAuthHeaders(),
    body: JSON.stringify(input),
  });
  if (!res.ok) throw await erroreEmissione(res, 'Errore emissione fattura');
  invalidateCache('fattur');
  invalidateCache('scadenz');
  invalidateCache('progett');
  return await res.json();
}

export async function fetchTutteFattureStudioApi(parametri?: ParametriListaPaginata, options?: { forceRefresh?: boolean }) {
  const currentTenantId = getCurrentTenantId();
  const key = `fatture_${currentTenantId}_${JSON.stringify(parametri || {})}`;

  return cachedQuery(
    key,
    async () => {
      try {
        const res = await apiFetch(`${API_BASE}/invoices${queryPaginazione(parametri)}`, { headers: getAuthHeaders() });
        if (!res.ok) throw new Error(await leggiErroreApi(res, 'Errore recupero fatture studio'));
        return await res.json();
      } catch (err) {
        if (parametri) throw err;
        console.warn('Fetch tutte le fatture API fallback', err);
        return [];
      }
    },
    { ttlMs: 30_000, forceRefresh: options?.forceRefresh }
  );
}

/**
 * F6 — `rigettaSuErrore`: chi lo passa riceve l'errore invece di `null`/`[]`, e può mostrare
 * «errore, riprova» invece di «nessun dato». Gli altri chiamanti restano come prima. La chiave di
 * cache è distinta, così un `[]` di ripiego memorizzato per gli altri non arriva a chi vuole l'errore.
 */
type OpzioniLettura = { forceRefresh?: boolean; rigettaSuErrore?: boolean };

export async function fetchScadenzarioIncassiApi(
  parametri?: { dataDa?: string; dataA?: string },
  options?: OpzioniLettura,
) {
  const currentTenantId = getCurrentTenantId();
  const qs = new URLSearchParams();
  if (parametri?.dataDa) qs.set('dataDa', parametri.dataDa);
  if (parametri?.dataA) qs.set('dataA', parametri.dataA);
  const query = qs.toString();
  return cachedQuery(
    `scadenzario_${currentTenantId}_${query}${options?.rigettaSuErrore ? '_rigetta' : ''}`,
    async () => {
      try {
        const res = await apiFetch(`${API_BASE}/invoices/scadenzario${query ? `?${query}` : ''}`, { headers: getAuthHeaders() });
        if (!res.ok) throw new Error('Errore recupero scadenzario incassi');
        return await res.json();
      } catch (err) {
        if (options?.rigettaSuErrore) throw err;
        console.warn('Scadenzario incassi API fallback', err);
        return null;
      }
    },
    { ttlMs: 30_000, forceRefresh: options?.forceRefresh }
  );
}

/** `dataIncasso` è il giorno dell'incasso (AAAA-MM-GG); senza, il server usa oggi. Il conto è obbligatorio. */
export async function registraIncassoApi(scadenzaId: string, input: { importoIncassatoCentesimi: number; dataIncasso?: string; contoBancarioId: string; metodoPagamento?: string; riferimentoTransazione?: string; noteOperatore?: string }) {
  const res = await apiFetch(`${API_BASE}/invoices/scadenze/${scadenzaId}/incassi`, {
    method: 'POST',
    headers: getAuthHeaders(),
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await leggiErroreApi(res, 'Errore durante la registrazione dell\'incasso'));
  invalidateCache('fattur');
  invalidateCache('scadenz');
  invalidateCache('prima_nota');
  return await res.json();
}

/** Storna un incasso registrato per errore: riga contraria, rata riaperta, uscita in Prima Nota. */
export async function stornaIncassoApi(scadenzaId: string, incassoId: string, input: { motivo: string }) {
  const res = await apiFetch(`${API_BASE}/invoices/scadenze/${scadenzaId}/incassi/${incassoId}/storno`, {
    method: 'POST',
    headers: getAuthHeaders(),
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await leggiErroreApi(res, 'Errore durante lo storno dell\'incasso'));
  invalidateCache('fattur');
  invalidateCache('scadenz');
  invalidateCache('prima_nota');
  return await res.json();
}

export async function downloadFatturaXmlApi(fatturaId: string, numero?: string) {
  try {
    const res = await apiFetch(`${API_BASE}/invoices/${fatturaId}/sdi-xml`, { headers: getAuthHeaders() });
    if (!res.ok) throw new Error(await leggiErroreApi(res, 'Errore durante la generazione dell\'XML'));
    const blob = await res.blob();
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Fattura_${numero || fatturaId}.xml`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.URL.revokeObjectURL(url);
    return { ok: true };
  } catch (err: any) {
    toast.errore('Errore download XML: ' + err.message);
    return null;
  }
}

export async function fetchContrattiRicorrentiApi(options?: OpzioniLettura) {
  const currentTenantId = getCurrentTenantId();
  return cachedQuery(
    `contratti_ricorrenti_${currentTenantId}${options?.rigettaSuErrore ? '_rigetta' : ''}`,
    async () => {
      try {
        const res = await apiFetch(`${API_BASE}/contratti-ricorrenti`, { headers: getAuthHeaders() });
        if (!res.ok) throw new Error('Errore recupero contratti');
        return await res.json();
      } catch (err) {
        if (options?.rigettaSuErrore) throw err;
        console.warn('Contratti ricorrenti API fallback', err);
        return null;
      }
    },
    { ttlMs: 30_000, forceRefresh: options?.forceRefresh }
  );
}

export async function creaContrattoRicorrenteApi(input: { clienteId: string; progettoId?: string; titolo: string; frequenza?: string; importoCentesimi: number; prossimaFatturazione: string; note?: string }) {
  const res = await apiFetch(`${API_BASE}/contratti-ricorrenti`, {
    method: 'POST',
    headers: getAuthHeaders(),
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await leggiErroreApi(res, 'Errore creazione contratto'));
  invalidateCache('contratti_ricorrenti');
  return await res.json();
}

export async function generaFatturaRetainerApi(contrattoId: string) {
  const res = await apiFetch(`${API_BASE}/contratti-ricorrenti/${contrattoId}/genera-fattura`, {
    method: 'POST',
    headers: getAuthHeaders(),
  });
  if (!res.ok) throw await erroreEmissione(res, 'Errore generazione fattura retainer');
  invalidateCache('contratti_ricorrenti');
  invalidateCache('fattur');
  return await res.json();
}

async function scaricaPdfContabile(rotta: string, nome: string) {
  try {
    const res = await apiFetch(`${API_BASE}${rotta}`, { headers: getAuthHeaders() });
    if (!res.ok) throw new Error(await leggiErroreApi(res, 'Errore generazione PDF server'));
    const blob = await res.blob();
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${nome.replace(/[^a-zA-Z0-9._-]/g, '-')}.pdf`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.URL.revokeObjectURL(url);
    return { ok: true };
  } catch (err: any) {
    toast.errore('Errore download PDF: ' + err.message);
    return null;
  }
}

export function downloadFatturaPdfServerApi(fatturaId: string, numero?: string, tipoDocumento?: string) {
  const prefisso = tipoDocumento === 'nota_credito' ? 'Nota_di_credito' : 'Fattura';
  return scaricaPdfContabile(`/invoices/${encodeURIComponent(fatturaId)}/pdf`, `${prefisso}_${numero || fatturaId}`);
}

export function downloadProformaPdfApi(fatturaId: string) {
  return scaricaPdfContabile(`/invoices/${encodeURIComponent(fatturaId)}/proforma-pdf`, `Proforma_${fatturaId}`);
}

export async function inviaFatturaEmailApi(fatturaId: string, emailDestinatario?: string) {
  try {
    const res = await apiFetch(`${API_BASE}/invoices/${fatturaId}/invia-email`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify({ emailDestinatario }),
    });
    if (!res.ok) throw new Error('Errore invio email fattura');
    return await res.json();
  } catch (err: any) {
    toast.errore('Errore invio email: ' + err.message);
    return null;
  }
}

export async function inviaWebhookSdiApi(fatturaId: string, statoSdi: 'consegnata' | 'scartata' | 'mancata_consegna') {
  // §3.3 — il webhook SDI aggiorna lo stato fiscale della fattura: se la scrittura
  // fallisce l'errore si propaga, nessun "consegnata" finto.
  const res = await apiFetch(`${API_BASE}/webhooks/sdi`, {
    method: 'POST',
    headers: getAuthHeaders(),
    body: JSON.stringify({ fatturaId, statoSdi }),
  });
  if (!res.ok) throw new Error(await leggiErroreApi(res, 'Errore invio webhook SDI'));
  return await res.json();
}

export async function fetchContiBancariApi(options?: OpzioniLettura) {
  const currentTenantId = getCurrentTenantId();
  return cachedQuery(
    `conti_bancari_${currentTenantId}${options?.rigettaSuErrore ? '_rigetta' : ''}`,
    async () => {
      try {
        const res = await apiFetch(`${API_BASE}/conti-bancari`, { headers: getAuthHeaders() });
        if (!res.ok) throw new Error('Errore recupero conti bancari');
        return await res.json();
      } catch (err) {
        if (options?.rigettaSuErrore) throw err;
        // §3.3 — prima il fallback restituiva QUATTRO conti bancari inventati (IBAN fittizi, saldi
        // a 7 cifre, Unicredit/Intesa/Stripe/Cassa) spacciandoli per reali in una schermata
        // finanziaria. Una lettura che fallisce restituisce lista vuota, non un bilancio immaginario.
        console.warn('Conti bancari API non disponibile:', err);
        return [];
      }
    },
    { ttlMs: 60_000, forceRefresh: options?.forceRefresh }
  );
}

export async function creaContoBancarioApi(input: { nomeConto: string; banca: string; iban?: string; bicSwift?: string; saldoInizialeEur: number; isDefault?: boolean }) {
  // §3.3 — un conto bancario/cassa è dato contabile: se la creazione non va a buon fine il
  // conto non esiste e non va mostrato come aggiunto. L'errore si propaga al chiamante.
  const res = await apiFetch(`${API_BASE}/conti-bancari`, {
    method: 'POST',
    headers: getAuthHeaders(),
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await leggiErroreApi(res, 'Errore creazione conto bancario'));
  invalidateCache('conti_bancari');
  return await res.json();
}

export async function preparaInvioManualeSdiApi(fatturaId: string) {
  // §3.5 — la vecchia «trasmissione 1-click a SdI» fabbricava un identificativo finto
  // senza alcun provider collegato. Ora il sistema prepara la fattura per l'invio
  // manuale (XML scaricabile; trasmissione a cura dell'operatore tramite il portale
  // «Fatture & Corrispettivi» o l'intermediario). Gli errori si propagano (§3.3).
  const res = await apiFetch(`${API_BASE}/invoices/${fatturaId}/prepara-invio-manuale`, {
    method: 'POST',
    headers: getAuthHeaders(),
  });
  if (!res.ok) throw new Error(await leggiErroreApi(res, 'Errore preparazione invio manuale'));
  return await res.json();
}

// ─── NUOVE FUNZIONI CONTABILITÀ INTEGRATA OPENSTAMANAGER ─────────────
export async function createInvoiceApi(input: any) {
  const res = await apiFetch(`${API_BASE}/invoices`, {
    method: 'POST',
    headers: getAuthHeaders(),
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await leggiErroreApi(res, 'Errore creazione bozza fattura'));
  invalidateCache('fattur');
  invalidateCache('scadenz');
  return await res.json();
}

export async function fetchDettaglioFatturaApi(id: string): Promise<DettaglioFattura> {
  const res = await apiFetch(`${API_BASE}/invoices/${encodeURIComponent(id)}`, { headers: getAuthHeaders() });
  if (!res.ok) throw new Error(await leggiErroreApi(res, 'Errore lettura dettaglio documento'));
  return await res.json();
}

export async function updateInvoiceApi(id: string, input: any) {
  const res = await apiFetch(`${API_BASE}/invoices/${id}`, {
    method: 'PUT',
    headers: getAuthHeaders(),
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await leggiErroreApi(res, 'Errore modifica fattura'));
  invalidateCache('fattur');
  invalidateCache('scadenz');
  return await res.json();
}

export async function deleteInvoiceApi(id: string) {
  const res = await apiFetch(`${API_BASE}/invoices/${id}`, {
    method: 'DELETE',
    headers: getAuthHeaders(),
  });
  if (!res.ok) throw new Error(await leggiErroreApi(res, 'Errore eliminazione bozza fattura'));
  invalidateCache('fattur');
  invalidateCache('scadenz');
  return await res.json();
}

export async function emettiInvoiceApi(id: string) {
  const res = await apiFetch(`${API_BASE}/invoices/${id}/emetti`, {
    method: 'POST',
    headers: getAuthHeaders(),
  });
  if (!res.ok) throw await erroreEmissione(res, 'Errore emissione fattura');
  invalidateCache('fattur');
  invalidateCache('scadenz');
  invalidateCache('prima_nota');
  return await res.json();
}

export type SelezioneNotaCredito = { motivo: string; note?: string } & (
  { modalita: 'totale' } | { modalita: 'parziale'; righe: Array<{ rigaId: string; quantita: number }> }
);

export async function emettiNotaCreditoApi(
  id: string,
  input: SelezioneNotaCredito,
) {
  const res = await apiFetch(`${API_BASE}/invoices/${id}/nota-credito`, {
    method: 'POST',
    headers: getAuthHeaders(),
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await leggiErroreApi(res, 'Errore emissione nota di credito'));
  invalidateCache('fattur');
  invalidateCache('scadenz');
  invalidateCache('prima_nota');
  return await res.json();
}

export async function salvaBozzaNotaCreditoApi(origineId: string, input: SelezioneNotaCredito, bozzaId?: string): Promise<{ notaCredito: DettaglioFattura }> {
  const res = await apiFetch(`${API_BASE}/invoices/${encodeURIComponent(bozzaId ?? origineId)}/nota-credito`, {
    method: bozzaId ? 'PUT' : 'POST',
    headers: getAuthHeaders(),
    body: JSON.stringify({ ...input, bozza: true }),
  });
  if (!res.ok) throw new Error(await leggiErroreApi(res, 'Errore salvataggio bozza nota di credito'));
  invalidateCache('fattur');
  return await res.json();
}

/** W1 — riapre una fattura SdI scartata (scarto tecnico) per la ritrasmissione manuale. */
export async function ripresentaSdiApi(id: string) {
  const res = await apiFetch(`${API_BASE}/invoices/${id}/ripresenta-sdi`, {
    method: 'POST',
    headers: getAuthHeaders(),
  });
  if (!res.ok) throw new Error(await leggiErroreApi(res, 'Errore ripresentazione SdI'));
  invalidateCache('fattur');
  return await res.json();
}

export async function importFromProjectApi(progettoId: string, moduliIds?: string[], percentuale?: number) {
  const res = await apiFetch(`${API_BASE}/fatture/da-progetto`, {
    method: 'POST',
    headers: getAuthHeaders(),
    body: JSON.stringify({ progettoId, moduliIds, percentuale }),
  });
  if (!res.ok) throw new Error(await leggiErroreApi(res, 'Errore importazione da progetto'));
  invalidateCache('fattur');
  invalidateCache('scadenz');
  return await res.json();
}

export async function importFromPreventivoApi(preventivoId: string) {
  const res = await apiFetch(`${API_BASE}/fatture/da-preventivo`, {
    method: 'POST',
    headers: getAuthHeaders(),
    body: JSON.stringify({ preventivoId }),
  });
  if (!res.ok) throw new Error(await leggiErroreApi(res, 'Errore importazione da preventivo'));
  invalidateCache('fattur');
  invalidateCache('scadenz');
  return await res.json();
}

export async function importFromTimesheetApi(progettoId: string, operatoreId?: string, tariffaOrariaCent?: number) {
  const res = await apiFetch(`${API_BASE}/fatture/da-timesheet`, {
    method: 'POST',
    headers: getAuthHeaders(),
    body: JSON.stringify({ progettoId, operatoreId, tariffaOrariaCent }),
  });
  if (!res.ok) throw new Error(await leggiErroreApi(res, 'Errore importazione da timesheet'));
  invalidateCache('fattur');
  invalidateCache('scadenz');
  return await res.json();
}

export async function fetchPrimaNotaApi(parametri?: ParametriListaPaginata, options?: { forceRefresh?: boolean }) {
  const currentTenantId = getCurrentTenantId();
  const key = `prima_nota_${currentTenantId}_${JSON.stringify(parametri || {})}`;

  return cachedQuery(
    key,
    async () => {
      const res = await apiFetch(`${API_BASE}/prima-nota${queryPaginazione(parametri)}`, { headers: getAuthHeaders() });
      if (!res.ok) throw new Error(await leggiErroreApi(res, 'Errore lettura prima nota'));
      return await res.json();
    },
    { ttlMs: 30_000, forceRefresh: options?.forceRefresh }
  );
}

export async function createPrimaNotaApi(input: any) {
  const res = await apiFetch(`${API_BASE}/prima-nota`, {
    method: 'POST',
    headers: getAuthHeaders(),
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await leggiErroreApi(res, 'Errore registrazione prima nota'));
  invalidateCache('prima_nota');
  return await res.json();
}

export async function importCsvPrimaNotaApi(csvContent: string, contoBancarioId?: string) {
  const res = await apiFetch(`${API_BASE}/prima-nota/import-csv`, {
    method: 'POST',
    headers: getAuthHeaders(),
    body: JSON.stringify({ csvContent, contoBancarioId }),
  });
  if (!res.ok) throw new Error(await leggiErroreApi(res, 'Errore importazione CSV'));
  invalidateCache('prima_nota');
  return await res.json();
}

export async function deletePrimaNotaApi(id: string) {
  const res = await apiFetch(`${API_BASE}/prima-nota/${id}`, {
    method: 'DELETE',
    headers: getAuthHeaders(),
  });
  if (!res.ok) throw new Error(await leggiErroreApi(res, 'Errore eliminazione movimento'));
  invalidateCache('prima_nota');
  return await res.json();
}

