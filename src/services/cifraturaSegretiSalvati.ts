/**
 * Porta a cifratura le credenziali già salvate: quelle scritte in chiaro prima di
 * `util/segretiStudio.ts` e quelle cifrate con un `JWT_SECRET` precedente.
 *
 * Gira all'avvio del server (`index.ts`) e a mano (`scripts/cifraSegretiStudio.ts`, a vuoto di
 * serie). All'avvio usa la chiave del server stesso: è l'unica che poi le rileggerà, e uno script
 * lanciato da un'altra macchina con un altro `JWT_SECRET` le renderebbe illeggibili. Dopo una
 * rotazione di `JWT_SECRET`, finché il vecchio è in `JWT_PREVIOUS_SECRETS`, il primo avvio le
 * ricifra con il nuovo: così la rotazione non spegne i canali dello studio.
 *
 * Ripetibile senza danni: un valore già cifrato con la chiave corrente non si tocca. Ogni valore
 * nuovo si riapre prima di scriverlo, e la scrittura vale solo se nel frattempo nessuno ha
 * cambiato quel campo (`updateMany` col valore letto nel `where`). Nei conteggi e nei log non
 * finisce mai un valore, solo lo studio e il nome del campo.
 */
import {
  ambitoServizioEsterno,
  apriSegretoTenant,
  apriValore,
  apriValoreDettaglio,
  CAMPI_SEGRETI_TENANT,
  cifraSegretoTenant,
  cifraValore,
  SegretoNonLeggibile,
  statoSegretoTenant,
  type ValoreAperto,
} from '../util/segretiStudio.js';

type Riga = Record<string, unknown> & { id: string };

/** Quello che serve del client Prisma: si passa `prismaAmministrativo()`, nei test un finto. */
export interface ClientSegreti {
  tenant: {
    findMany(args: { select: Record<string, true> }): Promise<Riga[]>;
    updateMany(args: { where: Record<string, unknown>; data: Record<string, unknown> }): Promise<{ count: number }>;
  };
  credenzialeServizioEsterno: {
    findMany(args: { select: Record<string, true> }): Promise<Riga[]>;
    updateMany(args: { where: Record<string, unknown>; data: Record<string, unknown> }): Promise<{ count: number }>;
  };
}

export interface RapportoCifratura {
  /** Falso senza `JWT_SECRET`: non c'è una chiave stabile con cui cifrare, e non si scrive niente. */
  attiva: boolean;
  /** Valori in chiaro o con una chiave precedente. */
  daCifrare: number;
  /** Valori riscritti (solo con `applica`). */
  cifrati: number;
  /** Valori cambiati da qualcun altro fra lettura e scrittura: ci pensa il prossimo giro. */
  saltati: number;
  /** Valori che nessuna chiave apre: vanno reinseriti dallo studio. */
  nonLeggibili: Array<{ tabella: 'tenant' | 'credenziale_servizio_esterno'; id: string; campo: string }>;
}

interface Voce {
  tabella: 'tenant' | 'credenziale_servizio_esterno';
  id: string;
  campo: string;
  vecchio: string;
  leggi: () => ValoreAperto;
  cifra: (chiaro: string) => string;
  verifica: (cifrato: string) => string | null;
}

function voci(tenant: Riga[], credenziali: Riga[]): Voce[] {
  const elenco: Voce[] = [];
  for (const riga of tenant) {
    for (const campo of CAMPI_SEGRETI_TENANT) {
      const vecchio = riga[campo];
      if (typeof vecchio !== 'string' || vecchio === '') continue;
      elenco.push({
        tabella: 'tenant',
        id: riga.id,
        campo,
        vecchio,
        leggi: () => statoSegretoTenant(campo, vecchio),
        cifra: (chiaro) => cifraSegretoTenant(campo, chiaro) as string,
        verifica: (cifrato) => apriSegretoTenant(campo, cifrato),
      });
    }
  }
  for (const riga of credenziali) {
    const vecchio = riga.segreto;
    if (typeof vecchio !== 'string' || vecchio === '') continue;
    // La chiave Claude dell'AI Studio ha la sua cifratura (AI_CREDENTIALS_ENCRYPTION_KEY,
    // `modules/ai/providers/claude-settings.ts`) e si rilegge senza prefisso: qui non si tocca.
    if (riga.servizio === 'ai_claude') continue;
    const ambito = ambitoServizioEsterno(String(riga.servizio));
    elenco.push({
      tabella: 'credenziale_servizio_esterno',
      id: riga.id,
      campo: 'segreto',
      vecchio,
      leggi: () => apriValoreDettaglio(vecchio, ambito, 'segreto'),
      cifra: (chiaro) => cifraValore(chiaro, ambito),
      verifica: (cifrato) => apriValore(cifrato, ambito, 'segreto'),
    });
  }
  return elenco;
}

export async function cifraSegretiSalvati(client: ClientSegreti, opzioni: { applica: boolean }): Promise<RapportoCifratura> {
  const rapporto: RapportoCifratura = { attiva: Boolean(process.env.JWT_SECRET), daCifrare: 0, cifrati: 0, saltati: 0, nonLeggibili: [] };
  if (!rapporto.attiva) return rapporto;

  const selectTenant: Record<string, true> = { id: true };
  for (const campo of CAMPI_SEGRETI_TENANT) selectTenant[campo] = true;
  const tenant = await client.tenant.findMany({ select: selectTenant });
  const credenziali = await client.credenzialeServizioEsterno.findMany({ select: { id: true, servizio: true, segreto: true } });

  for (const voce of voci(tenant, credenziali)) {
    let aperto: ValoreAperto;
    try {
      aperto = voce.leggi();
    } catch (err) {
      if (!(err instanceof SegretoNonLeggibile)) throw err;
      rapporto.nonLeggibili.push({ tabella: voce.tabella, id: voce.id, campo: voce.campo });
      continue;
    }
    if (!aperto.daRiscrivere || aperto.chiaro === null) continue;
    rapporto.daCifrare++;
    if (!opzioni.applica) continue;

    const nuovo = voce.cifra(aperto.chiaro);
    // Si scrive solo ciò che si è appena riaperto con la chiave corrente: un errore qui lascia
    // il valore vecchio, che si legge ancora, invece di uno che non si apre più.
    if (voce.verifica(nuovo) !== aperto.chiaro) throw new Error(`Verifica della cifratura fallita (${voce.tabella}.${voce.campo}).`);

    const delegato = voce.tabella === 'tenant' ? client.tenant : client.credenzialeServizioEsterno;
    const esito = await delegato.updateMany({
      where: { id: voce.id, [voce.campo]: voce.vecchio },
      data: { [voce.campo]: nuovo },
    });
    if (esito.count === 1) rapporto.cifrati++;
    else rapporto.saltati++;
  }
  return rapporto;
}

/** Una riga di log leggibile, senza valori. */
export function descriviRapporto(r: RapportoCifratura, applica: boolean): string {
  if (!r.attiva) return 'Credenziali dello studio: JWT_SECRET assente, nessuna cifratura (solo sviluppo).';
  const parti = [
    applica ? `${r.cifrati} cifrate` : `${r.daCifrare} da cifrare`,
    ...(applica && r.saltati ? [`${r.saltati} cambiate nel frattempo, al prossimo avvio`] : []),
    ...(r.nonLeggibili.length
      ? [`${r.nonLeggibili.length} non leggibili, da reinserire: ${r.nonLeggibili.map((n) => `${n.tabella} ${n.id} ${n.campo}`).join(', ')}`]
      : []),
  ];
  return `Credenziali dello studio: ${parti.join('; ')}.`;
}
