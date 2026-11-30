type RigaRettificabile = {
  id: string;
  descrizione: string;
  quantita: number;
  tipo: string;
  moduloProgettoId: string | null;
  articoloId: string | null;
  unitaMisura: string;
  prezzoUnitarioCent: number;
  scontoPercentuale: number;
  aliquotaIva: number;
  naturaEsenzione: string | null;
};

type NotaPrecedente = {
  righe: ReadonlyArray<RigaRettificabile>;
  auditLogFatture: ReadonlyArray<{ dettagli: unknown }>;
};

export const CAMPI_IMPORTI_NOTA_CREDITO = [
  'totaleImponibileCentesimi', 'totaleCassaCentesimi', 'totaleIvaCentesimi', 'totaleBolloCentesimi',
  'totaleRitenutaCentesimi', 'totaleDocumentoCentesimi', 'nettoAPagareCentesimi',
] as const;
type ImportiNotaCredito = Record<(typeof CAMPI_IMPORTI_NOTA_CREDITO)[number], number>;
const TOLLERANZA_QUANTITA = 1e-9;

export class NotaCreditoNonValida extends Error {}

function rigaStoricaCorrisponde(riga: RigaRettificabile, originale: RigaRettificabile): boolean {
  return riga.descrizione === `Storno: ${originale.descrizione}` && riga.tipo === originale.tipo &&
    riga.moduloProgettoId === originale.moduloProgettoId && riga.articoloId === originale.articoloId &&
    riga.unitaMisura === originale.unitaMisura && riga.prezzoUnitarioCent === originale.prezzoUnitarioCent &&
    riga.scontoPercentuale === originale.scontoPercentuale && riga.aliquotaIva === originale.aliquotaIva &&
    riga.naturaEsenzione === originale.naturaEsenzione;
}

export function righeDaRettificare<T extends RigaRettificabile>(
  originali: ReadonlyArray<T>,
  precedenti: ReadonlyArray<NotaPrecedente>,
  selezione?: ReadonlyArray<{ rigaId: string; quantita?: number }>,
): Array<{ orig: T; qta: number }> {
  const originaliPerId = new Map(originali.map(riga => [riga.id, riga]));
  const giaStornate = new Map<string, number>();
  for (const nota of precedenti) {
    const dati = nota.auditLogFatture[0]?.dettagli;
    const ids = dati && typeof dati === 'object' && 'righeOrigineIds' in dati ? dati.righeOrigineIds : undefined;
    if (!nota.righe.length || (ids !== undefined && (!Array.isArray(ids) || ids.length !== nota.righe.length))) {
      throw new NotaCreditoNonValida('Impossibile verificare le righe delle note di credito precedenti. Nessuna nuova nota è stata emessa.');
    }
    nota.righe.forEach((riga, indice) => {
      const candidati = ids === undefined ? originali.filter(originale => rigaStoricaCorrisponde(riga, originale)) : [];
      const id = Array.isArray(ids) ? ids[indice] : candidati.length === 1 ? candidati[0]?.id : undefined;
      if (typeof id !== 'string' || !originaliPerId.has(id) || !Number.isFinite(riga.quantita) || riga.quantita <= 0) {
        throw new NotaCreditoNonValida('Le note di credito precedenti non sono abbinabili con certezza alle righe della fattura.');
      }
      giaStornate.set(id, (giaStornate.get(id) ?? 0) + riga.quantita);
    });
  }

  const residue = new Map<string, { orig: T; qta: number }>();
  for (const orig of originali) {
    const qta = orig.quantita - (giaStornate.get(orig.id) ?? 0);
    if (!Number.isFinite(qta) || qta < -TOLLERANZA_QUANTITA) {
      throw new NotaCreditoNonValida('Le rettifiche già emesse superano la quantità della fattura. Verifica le note collegate.');
    }
    if (qta > TOLLERANZA_QUANTITA) residue.set(orig.id, { orig, qta });
  }
  if (!residue.size) throw new NotaCreditoNonValida('Non ci sono quantità da rettificare su questa fattura.');
  if (!selezione) return [...residue.values()];
  if (!selezione.length) throw new NotaCreditoNonValida('Seleziona almeno una riga da rettificare.');

  const scelte = new Set<string>();
  const righe = selezione.map(({ rigaId, quantita }) => {
    if (scelte.has(rigaId)) throw new NotaCreditoNonValida('Ogni riga della fattura può essere selezionata una sola volta.');
    scelte.add(rigaId);
    if (!originaliPerId.has(rigaId)) throw new NotaCreditoNonValida('La riga selezionata non appartiene a questa fattura.');
    const residua = residue.get(rigaId);
    if (!residua) throw new NotaCreditoNonValida('La riga selezionata è già stata interamente rettificata.');
    const qta = quantita ?? residua.qta;
    if (!Number.isFinite(qta) || qta <= 0 || qta - residua.qta > TOLLERANZA_QUANTITA) {
      const massimo = new Intl.NumberFormat('it-IT', { maximumFractionDigits: 9 }).format(residua.qta);
      throw new NotaCreditoNonValida(`Per «${residua.orig.descrizione}» la quantità ancora rettificabile è ${massimo}.`);
    }
    return { orig: residua.orig, qta: Math.min(qta, residua.qta) };
  });
  if (righe.length === residue.size && righe.every(({ orig, qta }) => (residue.get(orig.id)?.qta ?? 0) - qta <= TOLLERANZA_QUANTITA)) {
    throw new NotaCreditoNonValida('La selezione copre tutte le quantità residue. Scegli esplicitamente l’annullo totale per chiudere la fattura.');
  }
  return righe;
}

export function verificaImportiNotaCredito(
  fattura: ImportiNotaCredito,
  precedenti: ReadonlyArray<ImportiNotaCredito>,
  nota: ImportiNotaCredito,
  totale: boolean,
): void {
  for (const campo of CAMPI_IMPORTI_NOTA_CREDITO) {
    const residuo = fattura[campo] - precedenti.reduce((somma, precedente) => somma + precedente[campo], 0);
    if (nota[campo] > residuo) throw new NotaCreditoNonValida('La nota di credito supererebbe gli importi ancora rettificabili sulla fattura.');
    if (totale && nota[campo] !== residuo) {
      throw new NotaCreditoNonValida('Gli importi residui non coincidono con le righe selezionate. Verifica le note precedenti prima di annullare la fattura.');
    }
  }
  if (!totale && nota.totaleDocumentoCentesimi <= 0) throw new NotaCreditoNonValida('La nota di credito parziale deve avere un importo maggiore di zero.');
}
