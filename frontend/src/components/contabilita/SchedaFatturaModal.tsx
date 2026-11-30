import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import {
  createInvoiceApi, deleteInvoiceApi, downloadFatturaPdfServerApi, downloadProformaPdfApi, emettiInvoiceApi, fetchDettaglioFatturaApi, updateInvoiceApi,
  importFromProjectApi, importFromTimesheetApi, type DettaglioFattura, type RigaDocumentoFattura,
} from '../../api/fatturazione';
import { calcolaTotaliAnteprimaFattura, type TipoClienteFiscale } from '../../utils/fatturazione';
import { residuoRataCentesimi } from '../../../../src/domain/stornoIncasso';
import { Modal } from '../ui/Modal';
import { confirm } from '../ui/ConfirmProvider';
import { useToast } from '../ui/ToastProvider';
import { MOTIVI_NOTA_CREDITO, NotaCreditoModal } from './NotaCreditoModal';

type ContoDisponibile = { id: string; nomeConto: string; banca?: string | null; iban?: string | null };
type Azioni = { aggiornaRegistro: () => void | Promise<void>; intercettaErrore: (errore: unknown) => boolean };
export interface BozzaProformaIniziale {
  clienteId: string;
  progettoId: string;
  canale: 'sdi' | 'standard';
  tipoClienteFiscale: TipoClienteFiscale;
  note: string;
  righe: RigaDocumentoFattura[];
}

type Modalita = Azioni & (
  | { tipo: 'dettaglio'; id: string; apriCollegato: (id: string) => void; preparaNota?: (id: string) => void; contiBancari?: ContoDisponibile[] }
  | {
      tipo: 'nuova';
      clienti: Array<{ id: string; nome: string; piva?: string | null }>;
      progetti: Array<{ id: string; nome: string; cliente?: { nome: string } | null }>;
      contiBancari: ContoDisponibile[];
      iniziale?: BozzaProformaIniziale;
      apriSalvata?: (id: string) => void;
    }
);

const CAMPI_INIZIALI = {
  clienteId: '', progettoId: '', contoAccreditoId: '', condizionePagamento: 'bonifico_30gg', metodoPagamento: 'bonifico',
  tipoCassa: 'nessuna', aliquotaCassa: 4, aliquotaRitenuta: 20, esigibilitaIva: 'immediata', note: '', notePiePagina: '',
};
const RIGA_INIZIALE = {
  descrizione: 'Consulenza Direzionale & Assistenza Operativa', quantita: 1, unitaMisura: 'forfait', prezzoUnitarioCent: 150000,
  scontoPercentuale: 0, aliquotaIva: 22, naturaEsenzione: '', applicaCassa: true, applicaRitenuta: true, applicaBollo: false,
};

const CASSA = { nessuna: 'Nessuna cassa', inps_gestione_separata: 'INPS Gestione Separata', cassa_commercialisti: 'Cassa Dottori Commercialisti', cassa_forense: 'Cassa Forense', inarcassa: 'Inarcassa' };
const CONDIZIONI = { bonifico_30gg: 'A 30 giorni', immediato: 'A vista', bonifico_60gg: 'A 60 giorni', bonifico_30_60gg: 'A 30 e 60 giorni', bonifico_fine_mese: 'A fine mese' };
const CONDIZIONI_SALVATE = { ...CONDIZIONI, personalizzato: 'Scadenze personalizzate' };
const METODI = { bonifico: 'Bonifico bancario', carta: 'Carta di credito', contanti: 'Contanti', assegno: 'Assegno', stripe: 'Stripe' };
const ESIGIBILITA = { immediata: 'Immediata', differita: 'Differita', split: 'Split Payment (P.A.)' };
const STATI_RATE = { in_attesa: 'In attesa', incassato: 'Incassata', parziale: 'Parziale', scaduto: 'Scaduta', stornata: 'Stornata' };
const STATI_DOCUMENTO = { bozza: 'Bozza', emessa: 'Emessa', incassata: 'Saldata', annullata: 'Annullata' };

const formatoEuro = new Intl.NumberFormat('it-IT', { useGrouping: true, minimumFractionDigits: 2, maximumFractionDigits: 2 });
const euro = (centesimi: number) => `€ ${formatoEuro.format(centesimi / 100)}`;
const dataIt = (data: string) => new Date(data).toLocaleDateString('it-IT');
const percentuale = (valore: number) => `${valore.toLocaleString('it-IT')}%`;
const campoStyle: CSSProperties = { width: '100%', minWidth: 0, padding: '6px 8px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--card)', color: 'var(--text)' };
const griglia: CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(190px, 100%), 1fr))', gap: 12 };
const testoPiccolo: CSSProperties = { color: 'var(--muted)', fontSize: 12 };
const titoloSezione: CSSProperties = { margin: '0 0 8px', fontSize: 14 };
const box: CSSProperties = { background: 'var(--bg)', padding: 12, borderRadius: 8, border: '1px solid var(--border)' };
const cella: CSSProperties = { padding: '8px 6px', borderBottom: '1px solid var(--border)', textAlign: 'left' };

function Campo({ titolo, id, children }: { titolo: string; id?: string; children: ReactNode }) {
  return <div style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
    {id ? <label htmlFor={id} style={{ ...testoPiccolo, display: 'block', marginBottom: 4 }}>{titolo}</label> : <div style={{ ...testoPiccolo, marginBottom: 4 }}>{titolo}</div>}
    {children}
  </div>;
}

function Scelta({ id, titolo, valore, opzioni, aggiorna }: {
  id: string; titolo: string; valore: string; opzioni: Record<string, string>; aggiorna?: (valore: string) => void;
}) {
  return <Campo titolo={titolo} id={aggiorna ? id : undefined}>
    {aggiorna ? (
      <select id={id} value={valore} onChange={evento => aggiorna(evento.target.value)} style={campoStyle}>
        {Object.entries(opzioni).map(([codice, etichetta]) => <option key={codice} value={codice}>{etichetta}</option>)}
      </select>
    ) : <strong>{opzioni[valore] ?? '—'}</strong>}
  </Campo>;
}

export function SchedaFatturaModal({ modalita, onClose }: { modalita: Modalita; onClose: () => void }) {
  const toast = useToast();
  const documentoId = modalita.tipo === 'dettaglio' ? modalita.id : null;
  const iniziale = modalita.tipo === 'nuova' ? modalita.iniziale : undefined;
  const campiIniziali = iniziale ? {
    ...CAMPI_INIZIALI, clienteId: iniziale.clienteId, progettoId: iniziale.progettoId,
    note: iniziale.note, aliquotaCassa: 0, aliquotaRitenuta: 0,
  } : CAMPI_INIZIALI;
  const righeIniziali = iniziale?.righe ?? [RIGA_INIZIALE];
  const [documento, setDocumento] = useState<DettaglioFattura | null>(null);
  const [erroreDettaglio, setErroreDettaglio] = useState('');
  const [tentativo, setTentativo] = useState(0);
  const [campi, setCampi] = useState(campiIniziali);
  const [righeBozza, setRigheBozza] = useState<RigaDocumentoFattura[]>(righeIniziali);
  const [salvataggio, setSalvataggio] = useState(false);
  const [importazione, setImportazione] = useState(false);
  const [inModifica, setInModifica] = useState(false);
  const [erroreAzione, setErroreAzione] = useState('');
  const [snapshot, setSnapshot] = useState(() => JSON.stringify([campiIniziali, righeIniziali]));

  useEffect(() => {
    if (!documentoId) return;
    let attiva = true;
    setDocumento(null);
    setErroreDettaglio('');
    void fetchDettaglioFatturaApi(documentoId).then(dettaglio => {
      if (attiva) setDocumento(dettaglio);
    }).catch(errore => {
      if (attiva) setErroreDettaglio(errore instanceof Error ? errore.message : 'Dettaglio non disponibile.');
    });
    return () => { attiva = false; };
  }, [documentoId, tentativo]);

  const fattura = documento?.id === documentoId ? documento : null;
  const solaLettura = modalita.tipo === 'dettaglio' && !inModifica;
  const bozza = fattura?.stato === 'bozza';
  const operazioni = fattura?.operazioniBozza;
  const notaCredito = fattura?.tipoDocumento === 'nota_credito';
  const origine = fattura?.fatturaOrigine;
  const auditNota = notaCredito ? fattura.auditLogFatture?.find(evento => evento.azione === (bozza ? 'bozza_nota_credito' : 'nota_credito'))?.dettagli : null;
  const tipoStorno = auditNota?.modalita ?? (auditNota?.parziale === true ? 'parziale' : auditNota?.parziale === false ? 'totale' : undefined);
  const valori = solaLettura && fattura ? fattura : campi;
  const righe = solaLettura && fattura ? fattura.righe : righeBozza;
  const totali = solaLettura && fattura ? fattura : calcolaTotaliAnteprimaFattura(righeBozza, campi);
  const titolo = fattura ? `${inModifica ? 'Modifica bozza fattura' : notaCredito ? 'Nota di credito' : 'Fattura'}${fattura.numero ? ` ${fattura.numero}` : bozza && !inModifica ? ' · Bozza' : ''}`
    : solaLettura ? 'Dettaglio documento' : 'Nuova Fattura Professionale / Bozza';
  const titoloId = 'scheda-fattura-titolo';

  function apriModifica() {
    if (!fattura || !bozza || !operazioni?.modificabile) return;
    const iniziali = {
      ...CAMPI_INIZIALI,
      contoAccreditoId: fattura.contoAccreditoId ?? '', condizionePagamento: fattura.condizionePagamento,
      metodoPagamento: fattura.metodoPagamento, tipoCassa: fattura.tipoCassa, aliquotaCassa: fattura.aliquotaCassa,
      aliquotaRitenuta: fattura.aliquotaRitenuta, esigibilitaIva: fattura.esigibilitaIva,
      note: fattura.note ?? '', notePiePagina: fattura.notePiePagina ?? '',
    };
    setCampi(iniziali);
    setRigheBozza(fattura.righe);
    setSnapshot(JSON.stringify([iniziali, fattura.righe]));
    setErroreAzione('');
    setInModifica(true);
  }

  function chiudiScheda() {
    if (salvataggio || importazione) return;
    if (inModifica) {
      setInModifica(false);
      setErroreAzione('');
    } else onClose();
  }

  async function aggiornaScheda() {
    setInModifica(false);
    setTentativo(precedente => precedente + 1);
    await modalita.aggiornaRegistro();
  }

  function aggiornaCampo<Chiave extends keyof typeof CAMPI_INIZIALI>(chiave: Chiave, valore: typeof CAMPI_INIZIALI[Chiave]) {
    setCampi(precedenti => ({ ...precedenti, [chiave]: valore }));
  }

  function aggiornaRiga(indice: number, modifica: Partial<RigaDocumentoFattura>) {
    setRigheBozza(precedenti => precedenti.map((riga, posizione) => posizione === indice ? { ...riga, ...modifica } : riga));
  }

  async function importa(sorgente: 'progetto' | 'timesheet') {
    if (!campi.progettoId || importazione) return;
    setImportazione(true);
    try {
      const risposta = await (sorgente === 'progetto' ? importFromProjectApi(campi.progettoId) : importFromTimesheetApi(campi.progettoId));
      if (risposta.righeSuggerite?.length) {
        setRigheBozza(risposta.righeSuggerite);
        if (sorgente === 'progetto' && risposta.cliente?.id) aggiornaCampo('clienteId', risposta.cliente.id);
        toast.successo(sorgente === 'progetto' ? `Importati ${risposta.righeSuggerite.length} moduli dal progetto!` : `Importate ${risposta.oreConsuntivate} ore dal timesheet!`);
      }
    } catch (errore) {
      toast.errore(errore instanceof Error ? errore.message : 'Errore di importazione');
    } finally {
      setImportazione(false);
    }
  }

  async function salva(emettiSubito: boolean) {
    if (solaLettura || salvataggio || importazione) return;
    if (modalita.tipo === 'nuova' && !campi.clienteId) { toast.attenzione('Seleziona il cliente committente'); return; }
    if (!righeBozza.length) { toast.attenzione('Aggiungi almeno una prestazione o articolo'); return; }
    setSalvataggio(true);
    setErroreAzione('');
    try {
      const dati = { ...campi, contoAccreditoId: campi.contoAccreditoId || null, note: campi.note || null, notePiePagina: campi.notePiePagina || null, righe: righeBozza };
      if (fattura && inModifica) {
        await updateInvoiceApi(fattura.id, dati);
        await aggiornaScheda();
        toast.successo('Modifiche alla bozza salvate.');
        return;
      }
      const nuova = await createInvoiceApi({
        ...dati, progettoId: campi.progettoId || undefined,
        canale: iniziale?.canale,
        tipoClienteFiscale: iniziale?.clienteId === campi.clienteId ? iniziale?.tipoClienteFiscale : undefined,
      });
      if (emettiSubito && nuova?.id) await emettiInvoiceApi(nuova.id);
      if (!emettiSubito && nuova?.id && modalita.tipo === 'nuova' && modalita.apriSalvata) modalita.apriSalvata(nuova.id);
      else onClose();
      await modalita.aggiornaRegistro();
      toast.successo(emettiSubito ? 'Fattura emessa definitivamente con successo!' : 'Bozza salvata con successo nel registro!');
    } catch (errore) {
      if (modalita.intercettaErrore(errore)) { onClose(); await modalita.aggiornaRegistro(); return; }
      setErroreAzione(errore instanceof Error ? errore.message : 'Errore salvataggio fattura');
    } finally {
      setSalvataggio(false);
    }
  }

  async function gestisciBozza(azione: 'emetti' | 'elimina') {
    if (!fattura || !bozza || salvataggio || !(azione === 'emetti' ? operazioni?.modificabile : operazioni?.eliminabile)) return;
    setSalvataggio(true);
    setErroreAzione('');
    try {
      const emetti = azione === 'emetti';
      const nome = notaCredito ? 'la nota di credito' : 'la fattura';
      if (!(await confirm({
        messaggio: emetti
          ? `Emettere ${nome}? Otterrà il numero definitivo e non potrai più modificarla. ${notaCredito ? 'La rettifica avrà effetto sui conti. Non verrà eseguito alcun bonifico.' : 'Verranno generate le scadenze di incasso.'} L’emissione non trasmette il documento a SdI.`
          : `Eliminare definitivamente la bozza ${notaCredito ? 'della nota di credito' : 'della fattura'}?`,
        confermaLabel: emetti ? 'Emetti' : 'Elimina', pericolo: !emetti,
      }))) return;
      if (emetti) {
        await emettiInvoiceApi(fattura.id);
        await aggiornaScheda();
        toast.successo(notaCredito ? 'Nota di credito emessa.' : 'Fattura emessa.');
      } else {
        await deleteInvoiceApi(fattura.id);
        onClose();
        await modalita.aggiornaRegistro();
        toast.successo('Bozza eliminata.');
      }
    } catch (errore) {
      if (modalita.intercettaErrore(errore)) { onClose(); return; }
      setErroreAzione(errore instanceof Error ? errore.message : 'Operazione non riuscita.');
    } finally {
      setSalvataggio(false);
    }
  }

  if (inModifica && notaCredito && origine) {
    return <NotaCreditoModal origineId={origine.id} bozza={fattura} onClose={chiudiScheda} onSalvata={() => {
      void aggiornaScheda();
      toast.successo('Bozza di nota di credito aggiornata.');
    }} />;
  }

  return <Modal onClose={chiudiScheda} labelledBy={titoloId} dirty={!solaLettura && snapshot !== JSON.stringify([campi, righeBozza])} zIndex={1000}>
    {chiudi => <div style={{ background: 'var(--card)', borderRadius: 16, padding: 'clamp(14px, 3vw, 28px)', width: '100%', maxWidth: 960, maxHeight: '90vh', overflowY: 'auto', border: '1px solid var(--border)', display: 'grid', gap: 16 }}>
      <header style={{ display: 'flex', gap: 12, justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <div>
          <h3 id={titoloId} style={{ margin: 0 }}>{titolo}</h3>
          {fattura && <div style={{ ...testoPiccolo, marginTop: 4 }}>
            {STATI_DOCUMENTO[fattura.stato]}{fattura.data ? ` · ${dataIt(fattura.data)}` : ''}{inModifica ? ' · In modifica' : !bozza || !operazioni?.modificabile ? ' · Sola lettura' : ' · Modificabile'}
          </div>}
        </div>
        <button type="button" onClick={chiudi} aria-label="Chiudi" className="btn-close">✕</button>
      </header>

      {solaLettura && !fattura ? (
        erroreDettaglio ? <div role="alert"><p>{erroreDettaglio}</p><button type="button" className="btn btn-secondary" onClick={() => setTentativo(precedente => precedente + 1)}>Riprova</button></div>
          : <p role="status">Caricamento del documento…</p>
      ) : <>
        {solaLettura && operazioni?.motivoBlocco && <p style={{ ...box, margin: 0 }}>{operazioni.motivoBlocco}</p>}
        {bozza && operazioni?.modificabile && <p style={{ ...testoPiccolo, margin: 0 }}>Numero definitivo, PDF fiscale, XML e invio sono disponibili dopo l’emissione.</p>}
        {iniziale && <p style={{ ...testoPiccolo, margin: 0 }}>Controlla gli importi e salva la bozza. Dalla stessa scheda potrai scaricare la proforma ed emettere la fattura.</p>}
        {inModifica && <p style={{ ...testoPiccolo, margin: 0 }}>Il cliente e i documenti di origine restano associati a questa bozza.</p>}
        <div style={griglia}>
          <Campo titolo={fattura ? 'Cliente committente' : 'Cliente Committente *'} id={fattura ? undefined : 'inv-cliente'}>
            {modalita.tipo === 'nuova' ? <select id="inv-cliente" value={campi.clienteId} onChange={evento => aggiornaCampo('clienteId', evento.target.value)} style={campoStyle}>
              <option value="">Seleziona cliente dall'anagrafica...</option>
              {modalita.clienti.map(cliente => <option key={cliente.id} value={cliente.id}>{cliente.nome}{cliente.piva ? ` (P.IVA: ${cliente.piva})` : ''}</option>)}
            </select> : <><strong>{fattura?.cliente?.nome ?? '—'}</strong>{fattura?.cliente?.piva && <div style={testoPiccolo}>P.IVA: {fattura.cliente.piva}</div>}{fattura?.cliente?.codiceFiscale && <div style={testoPiccolo}>C.F.: {fattura.cliente.codiceFiscale}</div>}</>}
          </Campo>
          <Campo titolo="Progetto / incarico collegato" id={fattura ? undefined : 'inv-progetto'}>
            {modalita.tipo === 'nuova' ? <select id="inv-progetto" value={campi.progettoId} onChange={evento => aggiornaCampo('progettoId', evento.target.value)} style={campoStyle}>
              <option value="">Nessuno / Fattura libera</option>
              {modalita.progetti.map(progetto => <option key={progetto.id} value={progetto.id}>{progetto.nome}{progetto.cliente?.nome ? ` (${progetto.cliente.nome})` : ''}</option>)}
            </select> : <strong>{fattura?.progetto?.nome ?? 'Nessun progetto associato'}</strong>}
          </Campo>
        </div>

        {modalita.tipo === 'nuova' && campi.progettoId && <div style={{ ...box, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <span style={testoPiccolo}>Importazione automatica</span>
          <button type="button" disabled={importazione || salvataggio} onClick={() => importa('progetto')} className="btn btn-secondary btn-sm">📥 Importa Moduli Progetto</button>
          <button type="button" disabled={importazione || salvataggio} onClick={() => importa('timesheet')} className="btn btn-secondary btn-sm">⏱️ Importa Ore Timesheet</button>
        </div>}

        {notaCredito && modalita.tipo === 'dettaglio' && <div style={{ ...griglia, ...box }}>
          <Campo titolo="Fattura di riferimento">
            {origine ? <>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => modalita.apriCollegato(origine.id)}>{origine.numero || 'Apri fattura originale'}</button>
              {origine.data && <div style={testoPiccolo}>{dataIt(origine.data)}</div>}
            </> : <strong>Non disponibile</strong>}
          </Campo>
          <Campo titolo="Motivo della nota di credito"><strong>{MOTIVI_NOTA_CREDITO[fattura.motivoNotaCredito ?? ''] ?? '—'}</strong></Campo>
          {(tipoStorno === 'parziale' || tipoStorno === 'totale') && <Campo titolo="Modalità di storno"><strong>{tipoStorno === 'parziale' ? 'Storno parziale' : 'Storno totale'}</strong></Campo>}
        </div>}

        <section>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 }}>
            <h4 style={titoloSezione}>Dettaglio prestazioni e articoli</h4>
            {!solaLettura && <button type="button" className="btn btn-secondary btn-sm" onClick={() => setRigheBozza(precedenti => [...precedenti, { ...RIGA_INIZIALE, descrizione: 'Nuova prestazione / articolo', prezzoUnitarioCent: 50000 }])}>+ Aggiungi Riga</button>}
          </div>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', minWidth: 600, borderCollapse: 'collapse', fontSize: 13 }} aria-label="Righe del documento">
              <thead><tr>{['Descrizione', 'Quantità', 'Unità', 'Prezzo unitario', 'IVA', solaLettura ? 'Totale riga' : 'Azioni'].map(colonna => <th key={colonna} style={cella} scope="col">{colonna}</th>)}</tr></thead>
              <tbody>{righe.map((riga, indice) => <tr key={riga.id ?? indice}>
                <td style={{ ...cella, width: '35%', overflowWrap: 'anywhere' }}>{solaLettura ? <>
                  <strong>{riga.descrizione}</strong>
                  {riga.moduloProgetto && <div style={testoPiccolo}>Modulo: {riga.moduloProgetto.nome}</div>}
                  {riga.articolo && <div style={testoPiccolo}>Articolo: {riga.articolo.nome}</div>}
                  {!!riga.scontoPercentuale && <div style={testoPiccolo}>Sconto: {percentuale(riga.scontoPercentuale)}</div>}
                </> : <input type="text" aria-label={`Descrizione prestazione, riga ${indice + 1}`} value={riga.descrizione} onChange={evento => aggiornaRiga(indice, { descrizione: evento.target.value })} style={campoStyle} />}</td>
                <td style={{ ...cella, width: '12%' }}>{solaLettura ? riga.quantita?.toLocaleString('it-IT', { maximumFractionDigits: 9 }) ?? '—' : <input type="number" aria-label={`Quantità, riga ${indice + 1}`} step="any" value={riga.quantita ?? 1} onChange={evento => aggiornaRiga(indice, { quantita: parseFloat(evento.target.value) || 1 })} style={campoStyle} />}</td>
                <td style={{ ...cella, width: '12%' }}>{solaLettura ? riga.unitaMisura || '—' : <input type="text" aria-label={`Unità di misura, riga ${indice + 1}`} value={riga.unitaMisura} onChange={evento => aggiornaRiga(indice, { unitaMisura: evento.target.value })} style={campoStyle} />}</td>
                <td style={{ ...cella, width: '16%' }}>{solaLettura ? euro(riga.prezzoUnitarioCent) : <input type="number" step="0.01" aria-label={`Prezzo unitario in euro, riga ${indice + 1}`} value={(riga.prezzoUnitarioCent / 100).toFixed(2)} onChange={evento => aggiornaRiga(indice, { prezzoUnitarioCent: Math.round(parseFloat(evento.target.value) * 100) || 0 })} style={campoStyle} />}</td>
                <td style={cella}>{solaLettura ? <>{riga.aliquotaIva === undefined ? '—' : percentuale(riga.aliquotaIva)}{riga.naturaEsenzione && <div style={testoPiccolo}>{riga.naturaEsenzione}</div>}</> : <select aria-label={`Aliquota IVA, riga ${indice + 1}`} value={riga.aliquotaIva ?? 22} onChange={evento => aggiornaRiga(indice, { aliquotaIva: Number(evento.target.value) })} style={campoStyle}>
                  {[...new Set([22, 10, 5, 4, 0, riga.aliquotaIva ?? 22])].map(aliquota => <option key={aliquota} value={aliquota}>{aliquota === 0 ? 'Esente (0%)' : percentuale(aliquota)}</option>)}
                </select>}</td>
                <td style={cella}>{solaLettura ? (riga.totaleRigaCentesimi === undefined ? '—' : euro(riga.totaleRigaCentesimi)) : <button type="button" aria-label={`Rimuovi riga ${indice + 1}`} className="btn-close" disabled={righe.length < 2} onClick={() => setRigheBozza(precedenti => precedenti.filter((_, posizione) => posizione !== indice))}>✕</button>}</td>
              </tr>)}{righe.length === 0 && <tr><td colSpan={6} style={cella}>Nessuna riga salvata.</td></tr>}</tbody>
            </table>
          </div>
        </section>

        <section style={box}>
          <h4 style={titoloSezione}>{notaCredito ? 'Dati fiscali' : 'Dati fiscali e pagamento'}</h4>
          <div style={griglia}>
            {fattura && <Campo titolo="Canale del documento"><strong>{fattura.canale === 'sdi' ? 'SdI' : 'Standard'}</strong></Campo>}
            <Scelta id="inv-cassa" titolo="Cassa previdenziale" valore={valori.tipoCassa} opzioni={CASSA} aggiorna={solaLettura ? undefined : valore => setCampi(precedenti => ({ ...precedenti, tipoCassa: valore, aliquotaCassa: valore === 'nessuna' ? 0 : 4 }))} />
            {solaLettura ? <Campo titolo="Ritenuta d'acconto"><strong>{percentuale(valori.aliquotaRitenuta)}</strong></Campo> : <Campo titolo="Ritenuta d'acconto" id="inv-ritenuta"><select id="inv-ritenuta" value={campi.aliquotaRitenuta} onChange={evento => aggiornaCampo('aliquotaRitenuta', Number(evento.target.value))} style={campoStyle}>
              <option value={20}>Ritenuta 20% (Professionisti)</option><option value={0}>Nessuna ritenuta</option><option value={23}>Ritenuta 23% (Agenti)</option>
            </select></Campo>}
            <Scelta id="inv-esigibilita" titolo="Esigibilità IVA" valore={valori.esigibilitaIva} opzioni={ESIGIBILITA} aggiorna={solaLettura ? undefined : valore => aggiornaCampo('esigibilitaIva', valore)} />
            {!notaCredito && <>
              <Scelta id="inv-cond-pagamento" titolo="Condizione di pagamento" valore={valori.condizionePagamento} opzioni={solaLettura ? CONDIZIONI_SALVATE : CONDIZIONI} aggiorna={solaLettura ? undefined : valore => aggiornaCampo('condizionePagamento', valore)} />
              <Scelta id="inv-metodo-pagamento" titolo="Metodo di pagamento" valore={valori.metodoPagamento} opzioni={METODI} aggiorna={solaLettura ? undefined : valore => aggiornaCampo('metodoPagamento', valore)} />
              <Campo titolo="Conto di accredito" id={solaLettura ? undefined : 'inv-conto'}>
                {!solaLettura && modalita.contiBancari ? <select id="inv-conto" value={campi.contoAccreditoId} onChange={evento => aggiornaCampo('contoAccreditoId', evento.target.value)} style={campoStyle}>
                  <option value="">Conto predefinito studio</option>
                  {modalita.contiBancari.map(conto => <option key={conto.id} value={conto.id}>{conto.nomeConto}{conto.iban || conto.banca ? ` (${conto.iban || conto.banca})` : ''}</option>)}
                </select> : <strong>{fattura?.contoAccredito?.nomeConto ?? 'Non indicato'}{fattura?.contoAccredito?.iban ? ` · ${fattura.contoAccredito.iban}` : ''}</strong>}
              </Campo>
            </>}
          </div>
        </section>

        <div style={{ ...griglia, ...box, gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))' }} aria-label="Totali del documento">
          <Campo titolo="Imponibile"><strong>{euro(totali.totaleImponibileCentesimi)}</strong></Campo>
          {totali.totaleCassaCentesimi > 0 && <Campo titolo={`Cassa (${percentuale(valori.aliquotaCassa)})`}><strong>{euro(totali.totaleCassaCentesimi)}</strong></Campo>}
          <Campo titolo="IVA"><strong>{euro(totali.totaleIvaCentesimi)}</strong></Campo>
          {totali.totaleRitenutaCentesimi > 0 && <Campo titolo={`Ritenuta (${percentuale(valori.aliquotaRitenuta)})`}><strong>− {euro(totali.totaleRitenutaCentesimi)}</strong></Campo>}
          {totali.totaleBolloCentesimi > 0 && <Campo titolo="Bollo virtuale"><strong>{euro(totali.totaleBolloCentesimi)}</strong></Campo>}
          <Campo titolo={notaCredito ? 'Totale nota di credito' : 'Totale fattura'}><strong>{euro(totali.totaleDocumentoCentesimi)}</strong></Campo>
          <Campo titolo={notaCredito ? 'Netto a credito' : fattura ? 'Netto fattura' : 'Netto a pagare'}><strong style={{ fontSize: 18 }}>{euro(totali.nettoAPagareCentesimi)}</strong></Campo>
        </div>

        <Campo titolo="Note" id={solaLettura ? undefined : 'inv-note'}>
          {solaLettura ? <div style={{ whiteSpace: 'pre-wrap' }}>{fattura?.note || 'Nessuna nota'}</div> : <textarea id="inv-note" value={campi.note} rows={2} onChange={evento => aggiornaCampo('note', evento.target.value)} style={campoStyle} />}
        </Campo>
        {!solaLettura ? <Campo titolo="Note a piè di pagina" id="inv-note-piede"><textarea id="inv-note-piede" maxLength={1000} value={campi.notePiePagina} rows={2} onChange={evento => aggiornaCampo('notePiePagina', evento.target.value)} style={campoStyle} /></Campo>
          : fattura?.notePiePagina && <Campo titolo="Note a piè di pagina"><div style={{ whiteSpace: 'pre-wrap' }}>{fattura.notePiePagina}</div></Campo>}

        {!notaCredito && !!fattura?.scadenzeIncasso.length && <section style={box}>
          <h4 style={titoloSezione}>Scadenze e incassi</h4>
          <div style={{ overflowX: 'auto' }}><table aria-label="Scadenze e incassi" style={{ width: '100%', minWidth: 425, borderCollapse: 'collapse', fontSize: 13 }}>
            <thead><tr>{['Rata', 'Scadenza', 'Importo rata', 'Stato', 'Residuo'].map(colonna => <th key={colonna} style={cella} scope="col">{colonna}</th>)}</tr></thead>
            <tbody>{fattura.scadenzeIncasso.map(rata => <tr key={rata.id}>
              <td style={cella}>{rata.numeroRata}</td><td style={cella}>{dataIt(rata.dataScadenza)}</td><td style={cella}>{euro(rata.importoCentesimi)}</td>
              <td style={cella}>{STATI_RATE[rata.stato]}</td><td style={cella}>{euro(rata.stato === 'stornata' || rata.stato === 'incassato' ? 0 : residuoRataCentesimi(rata))}</td>
            </tr>)}</tbody>
          </table></div>
        </section>}
        {modalita.tipo === 'dettaglio' && !!fattura?.noteCredito.length && <section>
          <h4 style={titoloSezione}>Note di credito collegate</h4>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>{fattura.noteCredito.map(nota => <button key={nota.id} type="button" className="btn btn-secondary btn-sm" onClick={() => modalita.apriCollegato(nota.id)}>{nota.numero || (nota.stato === 'bozza' ? 'Apri bozza di nota di credito' : 'Apri nota di credito')}</button>)}</div>
        </section>}
      </>}

      {erroreAzione && <div role="alert" style={{ color: 'var(--pill-red-fg)' }}>{erroreAzione}</div>}
      <footer style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
        <button type="button" className="btn btn-secondary" disabled={salvataggio || importazione} onClick={chiudi}>{solaLettura ? 'Chiudi scheda' : 'Annulla'}</button>
        {solaLettura && fattura && !bozza && <button type="button" className="btn btn-primary" onClick={() => downloadFatturaPdfServerApi(fattura.id, fattura.numero ?? undefined, fattura.tipoDocumento)}>Scarica PDF</button>}
        {solaLettura && fattura?.tipoDocumento === 'fattura' && fattura.stato !== 'annullata' &&
          <button type="button" className="btn btn-secondary" title="Avviso di parcella senza numero fiscale" onClick={() => downloadProformaPdfApi(fattura.id)}>Scarica proforma</button>}
        {solaLettura && fattura && !notaCredito && (fattura.stato === 'emessa' || fattura.stato === 'incassata') && fattura.statoSdi !== 'scartata' && modalita.tipo === 'dettaglio' && modalita.preparaNota &&
          <button type="button" className="btn btn-secondary" onClick={() => modalita.preparaNota?.(fattura.id)}>Prepara nota di credito</button>}
        {solaLettura && bozza && operazioni?.eliminabile && <button type="button" className="btn btn-secondary" disabled={salvataggio} onClick={() => gestisciBozza('elimina')}>Elimina bozza</button>}
        {solaLettura && bozza && operazioni?.modificabile && <>
          <button type="button" className="btn btn-secondary" disabled={salvataggio} onClick={apriModifica}>Modifica bozza</button>
          <button type="button" className="btn btn-primary" disabled={salvataggio} onClick={() => gestisciBozza('emetti')}>{notaCredito ? 'Emetti nota di credito' : 'Emetti fattura'}</button>
        </>}
        {!solaLettura && <>
          <button type="button" className="btn btn-secondary" disabled={salvataggio || importazione} onClick={() => salva(false)}>{inModifica ? 'Salva modifiche' : '💾 Salva Bozza'}</button>
          {!inModifica && !iniziale && <button type="button" className="btn btn-primary" disabled={salvataggio || importazione} onClick={() => salva(true)}>🚀 Emetti Definitivamente</button>}
        </>}
      </footer>
    </div>}
  </Modal>;
}
