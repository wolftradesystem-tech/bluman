import { useEffect, useState } from 'react';
import { anteprimaLetteraIncaricoApi, type AnteprimaLetteraIncarico } from '../../api/firma';

export function useAnteprimaLetteraIncarico(progettoId?: string, clienteId?: string) {
  const [tentativo, setTentativo] = useState(0);
  const [esito, setEsito] = useState<{ chiave: string; anteprima: AnteprimaLetteraIncarico | null; errore: string | null } | null>(null);
  const chiave = progettoId && clienteId ? `${clienteId}:${progettoId}:${tentativo}` : '';

  useEffect(() => {
    if (!chiave || !progettoId || !clienteId) return;
    let attiva = true;
    anteprimaLetteraIncaricoApi(progettoId, clienteId).then(
      (anteprima) => { if (attiva) setEsito({ chiave, anteprima, errore: null }); },
      (err: unknown) => {
        if (attiva) setEsito({ chiave, anteprima: null, errore: err instanceof Error ? err.message : 'Lettera non disponibile.' });
      },
    );
    return () => { attiva = false; };
  }, [chiave, progettoId, clienteId]);

  return {
    anteprimaLettera: esito?.chiave === chiave ? esito.anteprima : null,
    erroreLettera: esito?.chiave === chiave ? esito.errore : null,
    riprovaLettera: () => setTentativo((precedente) => precedente + 1),
  };
}
