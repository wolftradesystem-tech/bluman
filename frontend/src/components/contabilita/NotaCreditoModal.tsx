import { useEffect, useState, type FormEvent } from 'react';
import { fetchDettaglioFatturaApi, salvaBozzaNotaCreditoApi, type DettaglioFattura, type SelezioneNotaCredito } from '../../api/fatturazione';
import { Modal } from '../ui/Modal';

export const MOTIVI_NOTA_CREDITO: Record<string, string> = {
  errore_esposizione: 'Errore di esposizione', reso_merce: 'Reso merce', sconto_post_fattura: 'Sconto dopo la fattura',
  abbuono: 'Abbuono', annullo_totale: 'Annullo totale', correzione_dati: 'Correzione dei dati',
};

export function NotaCreditoModal({ origineId, bozza, onClose, onSalvata }: {
  origineId: string;
  bozza?: DettaglioFattura;
  onClose: () => void;
  onSalvata: (id: string) => void;
}) {
  const dettagli = bozza?.auditLogFatture?.find(evento => evento.azione === 'bozza_nota_credito')?.dettagli;
  const [origine, setOrigine] = useState<DettaglioFattura | null>(null);
  const [parziale, setParziale] = useState(dettagli?.modalita === 'parziale');
  const [motivo, setMotivo] = useState(bozza?.motivoNotaCredito ?? 'annullo_totale');
  const [note, setNote] = useState(bozza?.note ?? '');
  const [selezione, setSelezione] = useState<Record<string, number>>(() => Object.fromEntries(
    (dettagli?.righeOrigineIds ?? []).map((id, indice) => [id, bozza?.righe[indice]?.quantita ?? 1]),
  ));
  const [salvataggio, setSalvataggio] = useState(false);
  const [errore, setErrore] = useState('');

  useEffect(() => {
    let attiva = true;
    void fetchDettaglioFatturaApi(origineId).then(fattura => {
      if (attiva) setOrigine(fattura);
    }).catch(problema => {
      if (attiva) setErrore(problema instanceof Error ? problema.message : 'Fattura di origine non disponibile.');
    });
    return () => { attiva = false; };
  }, [origineId]);

  const righe = (origine?.righe ?? []).flatMap(riga => riga.id && riga.id in selezione
    ? [{ rigaId: riga.id, quantita: selezione[riga.id]!, massimo: riga.quantita ?? 1 }] : []);
  const valida = !parziale || (righe.length > 0 && righe.every(riga => Number.isFinite(riga.quantita) && riga.quantita > 0 && riga.quantita <= riga.massimo));

  function cambiaModalita(valore: boolean) {
    setParziale(valore);
    if (valore && motivo === 'annullo_totale') setMotivo('errore_esposizione');
  }

  async function salva(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    if (!origine || !valida || salvataggio) return;
    setSalvataggio(true);
    setErrore('');
    try {
      const input: SelezioneNotaCredito = parziale
        ? { motivo, note, modalita: 'parziale', righe: righe.map(({ rigaId, quantita }) => ({ rigaId, quantita })) }
        : { motivo, note, modalita: 'totale' };
      const esito = await salvaBozzaNotaCreditoApi(origine.id, input, bozza?.id);
      onSalvata(esito.notaCredito.id);
    } catch (problema) {
      setErrore(problema instanceof Error ? problema.message : 'Errore salvataggio nota di credito.');
    } finally {
      setSalvataggio(false);
    }
  }

  return <Modal onClose={() => { if (!salvataggio) onClose(); }} labelledBy="nota-credito-titolo" zIndex={1000}>
    {chiudi => <form onSubmit={salva} style={{ background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 16, padding: 'clamp(14px, 3vw, 24px)', width: '100%', maxWidth: 680, maxHeight: '90vh', overflowY: 'auto', display: 'grid', gap: 14 }}>
      <header style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
        <h3 id="nota-credito-titolo" style={{ margin: 0 }}>{bozza ? 'Modifica bozza di nota di credito' : 'Nuova nota di credito (TD04)'}</h3>
        <button type="button" className="btn-close" onClick={chiudi} aria-label="Chiudi" disabled={salvataggio}>✕</button>
      </header>
      <p style={{ margin: 0, color: 'var(--muted)' }}>La bozza non ha numero definitivo e non modifica rate, incassi o Prima Nota. Potrai emetterla dalla sua scheda dopo aver controllato gli importi.</p>
      {!origine && !errore && <p role="status">Caricamento della fattura di origine…</p>}
      {origine && <>
        <div>Fattura di origine: <strong>{origine.numero ?? 'Senza numero'}</strong> · {origine.cliente?.nome}</div>
        <label>Modalità di storno <select value={parziale ? 'parziale' : 'totale'} onChange={evento => cambiaModalita(evento.target.value === 'parziale')} disabled={salvataggio}>
          <option value="totale">Totale (tutto il residuo)</option><option value="parziale">Parziale (righe e quantità)</option>
        </select></label>
        {parziale && <fieldset disabled={salvataggio} style={{ border: '1px solid var(--border)', borderRadius: 8, display: 'grid', gap: 8 }}>
          <legend>Righe da rettificare</legend>
          {origine.righe.map(riga => {
            const id = riga.id;
            if (!id) return null;
            const scelta = id in selezione;
            return <div key={id} style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'space-between' }}>
              <label><input type="checkbox" checked={scelta} onChange={evento => {
                const selezionata = evento.target.checked;
                setSelezione(precedente => {
                  const prossima = { ...precedente };
                  if (selezionata) prossima[id] = riga.quantita ?? 1;
                  else delete prossima[id];
                  return prossima;
                });
              }} /> {riga.descrizione}</label>
              {scelta && <input type="number" aria-label={`Quantità da rettificare: ${riga.descrizione}`} step="any" min={0} max={riga.quantita ?? 1} value={selezione[id] || ''} onChange={evento => setSelezione({ ...selezione, [id]: Number(evento.target.value) })} style={{ width: 100 }} />}
            </div>;
          })}
        </fieldset>}
        <label>Motivo <select value={motivo} onChange={evento => setMotivo(evento.target.value)} disabled={salvataggio}>
          {Object.entries(MOTIVI_NOTA_CREDITO).filter(([codice]) => !parziale || codice !== 'annullo_totale').map(([codice, etichetta]) => <option key={codice} value={codice}>{etichetta}</option>)}
        </select></label>
        <label>Note <textarea value={note} maxLength={2000} rows={3} onChange={evento => setNote(evento.target.value)} disabled={salvataggio} style={{ display: 'block', width: '100%', marginTop: 4 }} /></label>
      </>}
      {errore && <div role="alert" style={{ color: 'var(--pill-red-fg)' }}>{errore}</div>}
      <footer style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
        <button type="button" onClick={chiudi} className="btn btn-secondary" disabled={salvataggio}>Annulla</button>
        <button type="submit" className="btn btn-primary" disabled={!origine || !valida || salvataggio}>{salvataggio ? 'Salvataggio…' : 'Salva bozza'}</button>
      </footer>
    </form>}
  </Modal>;
}
