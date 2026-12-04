/**
 * Credenziali dei canali e dei servizi esterni dello studio, cifrate a riposo.
 *
 * Password SMTP e IMAP, token di Meta, del bot Telegram e del demone Signal, segreti dei servizi
 * esterni (TSA, KYC): il server deve poterli rileggere per spedire, quindi non si possono ridurre
 * a un hash. Stavano in chiaro sulla riga dello studio: una copia del database o un backup bastava
 * a spedire a nome dello studio. Qui si cifrano con `util/cifraturaSegreti.ts` (AES-256-GCM,
 * chiave derivata da `JWT_SECRET`, un ambito per campo: un valore spostato su un altro campo non
 * si apre).
 *
 * Il valore cifrato porta il prefisso `cifrato:`; un valore senza prefisso è uno salvato prima di
 * questa modifica e si legge com'è, finché `scripts/cifraSegretiStudio.ts --apply` non lo cifra.
 * Senza `JWT_SECRET` (solo sviluppo: in produzione è obbligatorio, `jwt.ts`) si scrive in chiaro,
 * come il canale protetto: una chiave casuale di processo renderebbe illeggibili al riavvio i
 * segreti appena salvati.
 */
import { cifraSegreto, decifraSegreto } from './cifraturaSegreti.js';

const PREFISSO = 'cifrato:';

/** Le colonne segrete della riga Tenant. Le stesse che `GET /tenant/info` maschera. */
export const CAMPI_SEGRETI_TENANT = [
  'smtpPass',
  'imapPass',
  'waAccessToken',
  'waVerifyToken',
  'waAppSecret',
  'tgBotToken',
  'signalToken',
] as const;

export type CampoSegretoTenant = (typeof CAMPI_SEGRETI_TENANT)[number];

/** Un segreto salvato che le chiavi di questo ambiente non aprono: va reinserito. */
export class SegretoNonLeggibile extends Error {
  constructor(readonly campo: string) {
    super(`La credenziale «${campo}» salvata non si apre con le chiavi di questo server: va reinserita nelle impostazioni dello studio.`);
    this.name = 'SegretoNonLeggibile';
  }
}

export function eSegretoCifrato(valore: unknown): valore is string {
  return typeof valore === 'string' && valore.startsWith(PREFISSO);
}

function cifraturaAttiva(): boolean {
  return Boolean(process.env.JWT_SECRET);
}

/**
 * Cifra un valore da salvare. Vuoto e null restano come sono. Non salta i valori che sembrano già
 * cifrati: quello che arriva da una rotta è ciò che l'operatore ha digitato, anche se comincia con
 * `cifrato:`. Lo script che cifra i valori vecchi sceglie da sé quali passare.
 */
export function cifraValore(valore: string, ambito: string): string;
export function cifraValore(valore: string | null | undefined, ambito: string): string | null | undefined;
export function cifraValore(valore: string | null | undefined, ambito: string): string | null | undefined {
  if (valore === null || valore === undefined || valore === '') return valore;
  if (!cifraturaAttiva()) return valore;
  return PREFISSO + cifraSegreto(valore, ambito);
}

export interface ValoreAperto {
  chiaro: string | null;
  /** Cifrato con una chiave precedente, o ancora in chiaro: lo script di cifratura lo riscrive. */
  daRiscrivere: boolean;
}

/** Riapre un valore salvato. Solleva `SegretoNonLeggibile` se nessuna chiave lo apre. */
export function apriValoreDettaglio(valore: string | null | undefined, ambito: string, campo = ambito): ValoreAperto {
  if (valore === null || valore === undefined || valore === '') return { chiaro: valore ?? null, daRiscrivere: false };
  if (!eSegretoCifrato(valore)) return { chiaro: valore, daRiscrivere: cifraturaAttiva() };
  try {
    const aperto = decifraSegreto(valore.slice(PREFISSO.length), ambito);
    return { chiaro: aperto.chiaro, daRiscrivere: aperto.daRicifrare };
  } catch {
    throw new SegretoNonLeggibile(campo);
  }
}

export function apriValore(valore: string | null | undefined, ambito: string, campo = ambito): string | null {
  return apriValoreDettaglio(valore, ambito, campo).chiaro;
}

const ambitoTenant = (campo: CampoSegretoTenant) => `tenant.${campo}`;

/** Ambito della credenziale di un servizio esterno: il segreto della TSA non apre quello del KYC. */
export const ambitoServizioEsterno = (servizio: string) => `servizio-esterno.${servizio}`;

/**
 * Copia della riga Tenant (o di una sua `select`) con i segreti presenti in chiaro, per chi deve
 * usarli. Le chiavi assenti dalla `select` restano assenti.
 */
export function apriSegretiTenant<T>(riga: T): T {
  if (!riga || typeof riga !== 'object') return riga;
  const copia: Record<string, unknown> = { ...(riga as Record<string, unknown>) };
  for (const campo of CAMPI_SEGRETI_TENANT) {
    if (campo in copia) {
      copia[campo] = apriValore(copia[campo] as string | null | undefined, ambitoTenant(campo), campo);
    }
  }
  return copia as T;
}

/** Cifra, sul posto, i segreti presenti in un `data` di scrittura della riga Tenant. */
export function cifraSegretiTenant<T extends Record<string, unknown>>(dati: T): T {
  for (const campo of CAMPI_SEGRETI_TENANT) {
    const valore = dati[campo];
    if (typeof valore === 'string') {
      (dati as Record<string, unknown>)[campo] = cifraValore(valore, ambitoTenant(campo));
    }
  }
  return dati;
}

/** Apre un solo campo segreto della riga Tenant. */
export function apriSegretoTenant(campo: CampoSegretoTenant, valore: string | null | undefined): string | null {
  return apriValore(valore, ambitoTenant(campo), campo);
}

/** Cifra un solo campo segreto della riga Tenant. */
export function cifraSegretoTenant(campo: CampoSegretoTenant, valore: string | null | undefined): string | null | undefined {
  return cifraValore(valore, ambitoTenant(campo));
}

/** Esito della lettura dei segreti di una riga, per lo script che li cifra. */
export function statoSegretoTenant(campo: CampoSegretoTenant, valore: string | null | undefined): ValoreAperto {
  return apriValoreDettaglio(valore, ambitoTenant(campo), campo);
}
