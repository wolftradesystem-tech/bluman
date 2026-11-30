import { useState, useEffect } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import {
  fetchTutteFattureStudioApi,
  ripresentaSdiApi,
  downloadFatturaPdfServerApi,
  downloadProformaPdfApi,
  downloadFatturaXmlApi,
  inviaFatturaEmailApi,
  fetchClienti,
  fetchProgetti,
  fetchContiBancariApi,
} from '../api/client';
import { fmt } from '../utils';
import { EsportaFascicoloCommercialistaModal } from '../components/contabilita/EsportaFascicoloCommercialistaModal';
import { RegistraIncassoModal } from '../components/contabilita/RegistraIncassoModal';
import { NotaCreditoModal } from '../components/contabilita/NotaCreditoModal';
import { SchedaFatturaModal, type BozzaProformaIniziale } from '../components/contabilita/SchedaFatturaModal';
import { useDatiClienteMancanti } from '../components/contabilita/DatiClienteMancanti';
import { Paginatore } from '../components/ui/Paginatore';
import { FiltroPeriodo } from '../components/ui/FiltroPeriodo';
import { usePeriodo } from '../context/PeriodoContext';
import { isRispostaPaginata, type MetaPaginazione } from '../api/paginazione';
import { useToast } from '../components/ui/ToastProvider';

const META_INIZIALE: MetaPaginazione = { page: 1, limit: 50, totale: 0, pagine: 0 };
interface RiepilogoFatture {
  totaleEmessoCentesimi: number;
  totaleIncassatoCentesimi: number;
  totaleSospesoCentesimi: number;
  totaleNoteCreditoCentesimi: number;
}
const RIEPILOGO_INIZIALE: RiepilogoFatture = { totaleEmessoCentesimi: 0, totaleIncassatoCentesimi: 0, totaleSospesoCentesimi: 0, totaleNoteCreditoCentesimi: 0 };

export function InvoicesPage() {
  const toast = useToast();
  const datiCliente = useDatiClienteMancanti();
  const navigate = useNavigate();
  const location = useLocation();
  const preparaProforma = (location.state as { preparaProforma?: BozzaProformaIniziale } | null)?.preparaProforma;
  const [parametri, setParametri] = useSearchParams();
  const documentoId = parametri.get('documento');
  const queryDocumento = (id?: string) => {
    const query = new URLSearchParams(parametri);
    if (id) query.set('documento', id);
    else query.delete('documento');
    return query;
  };
  const [invoices, setInvoices] = useState<any[]>([]);
  const [clienti, setClienti] = useState<any[]>([]);
  const [progetti, setProgetti] = useState<any[]>([]);
  const [contiBancari, setContiBancari] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [errore, setErrore] = useState('');
  const [meta, setMeta] = useState<MetaPaginazione>(META_INIZIALE);
  const [riepilogo, setRiepilogo] = useState<RiepilogoFatture>(RIEPILOGO_INIZIALE);
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(50);
  const [filterStato, setFilterStato] = useState('tutte');
  const [searchTerm, setSearchTerm] = useState('');
  const [searchDebounced, setSearchDebounced] = useState('');
  // Filtro periodo sulla data di emissione (lato server: circoscrive anche i totali del riepilogo).
  // Inizializzato dal periodo globale (barra in alto), con override locale.
  const { dataDa: gDataDa, dataA: gDataA } = usePeriodo();
  const [dataDa, setDataDa] = useState(gDataDa);
  const [dataA, setDataA] = useState(gDataA);
  useEffect(() => { setPage(1); setDataDa(gDataDa); setDataA(gDataA); }, [gDataDa, gDataA]);
  const [showExportFascicoloZipModal, setShowExportFascicoloZipModal] = useState(false);

  // Modali
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showIncassoModal, setShowIncassoModal] = useState(false);
  const [origineNotaId, setOrigineNotaId] = useState<string | null>(null);
  const [selectedInvoice, setSelectedInvoice] = useState<any>(null);
  const [submitting, setSubmitting] = useState(false);

  // Form Incasso Rata State
  const [selectedScadenza, setSelectedScadenza] = useState<any>(null);

  const loadData = async () => {
    setLoading(true);
    setErrore('');
    try {
      const [invData, clData, prData, cbData] = await Promise.all([
        fetchTutteFattureStudioApi({
          page,
          limit,
          search: searchDebounced,
          sortBy: 'numeroProgressivoSerie',
          sortOrder: 'desc',
          stato: filterStato === 'tutte' ? undefined : filterStato,
          dataDa: dataDa || undefined,
          dataA: dataA || undefined,
        }),
        fetchClienti(),
        fetchProgetti(),
        fetchContiBancariApi(),
      ]);
      if (!isRispostaPaginata<any>(invData)) throw new Error('Risposta fatture non valida');
      setInvoices(invData.data);
      setMeta(invData.meta);
      if (invData.meta.pagine > 0 && page > invData.meta.pagine) setPage(invData.meta.pagine);
      setRiepilogo((invData.riepilogo as RiepilogoFatture | undefined) || RIEPILOGO_INIZIALE);
      setClienti(clData || []);
      setProgetti(prData || []);
      setContiBancari(cbData || []);
    } catch (err) {
      setErrore(err instanceof Error ? err.message : 'Errore caricamento registro fatture');
      setInvoices([]);
      console.warn('Errore caricamento registro fatture:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const timeout = window.setTimeout(() => {
      setPage(1);
      setSearchDebounced(searchTerm.trim());
    }, 300);
    return () => window.clearTimeout(timeout);
  }, [searchTerm]);

  useEffect(() => {
    loadData();
  }, [page, limit, searchDebounced, filterStato, dataDa, dataA]);

  const handleRipresentaSdi = async (inv: any) => {
    if (submitting) return;
    setSubmitting(true);
    try {
      await ripresentaSdiApi(inv.id);
      await loadData();
      toast.successo('Fattura riaperta: scarica di nuovo l\'XML e ritrasmettila a SdI.');
    } catch (err: any) {
      toast.errore(`Errore ripresentazione: ${err.message}`);
    } finally {
      setSubmitting(false);
    }
  };

  // Metriche
  const totalEmessoCent = riepilogo.totaleEmessoCentesimi;
  const totalIncassatoCent = riepilogo.totaleIncassatoCentesimi;
  const totalSospesoCent = riepilogo.totaleSospesoCentesimi;
  const totalNcCent = riepilogo.totaleNoteCreditoCentesimi;

  const filteredInvoices = invoices;

  return (
    <div style={{ padding: '2rem' }}>
      <div style={{ marginBottom: '1.5rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h2 style={{ margin: 0 }}>Registro Fatture & SDI Elettronica</h2>
          <p style={{ color: 'var(--muted)', margin: '4px 0 0 0', fontSize: 14 }}>
            Emissione fatture conformi SDI FatturaPA 1.2, note di credito TD04, scadenze rate ed archivio PDF
          </p>
        </div>

        <div style={{ display: 'flex', gap: 10 }}>
          <button
            onClick={() => navigate('/fornitori')}
            className="btn btn-secondary"
          >
            🏢 Fatture Passive & Fornitori ↗
          </button>
          <button
            onClick={() => navigate('/liquidazione-iva')}
            className="btn btn-secondary"
          >
            📑 Liquidazione IVA ↗
          </button>
          <button
            onClick={() => {
              if (invoices.length === 0) {
                toast.attenzione('Nessuna fattura presente nel registro da esportare.');
                return;
              }
              const headers = ['Tipo Documento', 'Numero', 'Data', 'Cliente', 'Imponibile (€)', 'IVA (€)', 'Ritenuta (€)', 'Totale Doc (€)', 'Netto a Pagare (€)', 'Stato'];
              const rows = invoices.map((inv) => {
                const isNote = inv.tipoDocumento === 'nota_credito';
                return [
                  isNote ? 'Nota di Credito (TD04)' : 'Fattura Elettronica (TD01)',
                  inv.numero || `FT-${inv.numeroProgressivoSerie}`,
                  inv.data ? new Date(inv.data).toLocaleDateString('it-IT') : new Date().toLocaleDateString('it-IT'),
                  `"${(inv.cliente?.nome || 'Cliente').replace(/"/g, '""')}"`,
                  `${isNote ? '-' : ''}${((inv.totaleImponibileCentesimi || 0) / 100).toFixed(2)}`,
                  `${isNote ? '-' : ''}${((inv.totaleIvaCentesimi || 0) / 100).toFixed(2)}`,
                  `${isNote ? '-' : ''}${((inv.totaleRitenutaCentesimi || 0) / 100).toFixed(2)}`,
                  `${isNote ? '-' : ''}${((inv.totaleDocumentoCentesimi || 0) / 100).toFixed(2)}`,
                  `${isNote ? '-' : ''}${((inv.nettoAPagareCentesimi || 0) / 100).toFixed(2)}`,
                  inv.stato.toUpperCase(),
                ];
              });
              const csvContent = '\uFEFF' + [headers.join(';'), ...rows.map((r) => r.join(';'))].join('\r\n');
              const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
              const url = URL.createObjectURL(blob);
              const link = document.createElement('a');
              link.setAttribute('href', url);
              link.setAttribute('download', `Registro_Fatture_Commercialista_${new Date().toISOString().slice(0, 10)}.csv`);
              document.body.appendChild(link);
              link.click();
              document.body.removeChild(link);
              URL.revokeObjectURL(url);
            }}
            className="btn btn-secondary"
          >
            📊 Export Commercialista (CSV / Excel)
          </button>

          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setShowExportFascicoloZipModal(true)}
          >
            📦 Esporta Fascicolo Commercialista (ZIP)
          </button>

          <button
            onClick={() => setShowCreateModal(true)}
            className="btn btn-primary"
          >
            + Nuova Fattura / Bozza
          </button>
        </div>
      </div>

      {/* KPI STRIP */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 16, marginBottom: '2rem' }}>
        <div style={{ background: 'var(--pill-blue-bg)', padding: 20, borderRadius: 12, border: '1px solid var(--pill-blue-bd)' }}>
          <div style={{ fontSize: 13, color: 'var(--pill-blue-fg)', textTransform: 'uppercase', fontWeight: 600 }}>Totale Fatturato Emesso</div>
          <div style={{ fontSize: 24, fontWeight: 700, color: 'var(--pill-blue-fg)', marginTop: 8 }}>💶 {fmt(totalEmessoCent / 100)}</div>
        </div>
        <div style={{ background: 'var(--pill-green-bg)', padding: 20, borderRadius: 12, border: '1px solid var(--pill-green-bd)' }}>
          <div style={{ fontSize: 13, color: 'var(--pill-green-fg)', textTransform: 'uppercase', fontWeight: 600 }}>Incassato Saldate</div>
          <div style={{ fontSize: 24, fontWeight: 700, color: 'var(--pill-green-fg)', marginTop: 8 }}>✓ {fmt(totalIncassatoCent / 100)}</div>
        </div>
        <div style={{ background: 'var(--pill-amber-bg)', padding: 20, borderRadius: 12, border: '1px solid var(--pill-amber-bd)' }}>
          <div style={{ fontSize: 13, color: 'var(--pill-amber-fg)', textTransform: 'uppercase', fontWeight: 600 }}>In Sospeso / Da Incassare</div>
          <div style={{ fontSize: 24, fontWeight: 700, color: 'var(--pill-amber-fg)', marginTop: 8 }}>⏳ {fmt(totalSospesoCent / 100)}</div>
        </div>
        <div style={{ background: 'var(--pill-red-bg)', padding: 20, borderRadius: 12, border: '1px solid var(--pill-red-bd)' }}>
          <div style={{ fontSize: 13, color: 'var(--pill-red-fg)', textTransform: 'uppercase', fontWeight: 600 }}>Note di Credito Emesse</div>
          <div style={{ fontSize: 24, fontWeight: 700, color: 'var(--pill-red-fg)', marginTop: 8 }}>📉 {fmt(totalNcCent / 100)}</div>
        </div>
      </div>

      {/* FILTRI & TABELLA FATTURE */}
      <div style={{ background: 'var(--card)', borderRadius: 12, padding: '1.5rem', border: '1px solid var(--border)' }}>
        <div style={{ display: 'flex', gap: 16, marginBottom: '1.5rem', flexWrap: 'wrap' }}>
          <input
            type="text"
            placeholder="Cerca per numero fattura, cliente o incarico..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            style={{ padding: '8px 12px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', flex: 1, minWidth: 200 }}
          />
          <select
            value={filterStato}
            onChange={(e) => { setFilterStato(e.target.value); setPage(1); }}
            style={{ padding: '8px 12px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', width: 180 }}
          >
            <option value="tutte">Tutti gli stati</option>
            <option value="bozza">Bozze (In compilazione)</option>
            <option value="emessa">Emesse (Da Incassare)</option>
            <option value="incassata">Incassate (Saldate)</option>
            <option value="annullata">Annullate (Stornate)</option>
          </select>
          <FiltroPeriodo
            dataDa={dataDa}
            dataA={dataA}
            onDataDa={v => { setPage(1); setDataDa(v); }}
            onDataA={v => { setPage(1); setDataA(v); }}
          />
        </div>

        {errore && <div style={{ padding: 12, marginBottom: 12, borderRadius: 8, background: 'var(--pill-red-bg)', color: 'var(--pill-red-fg)' }}>{errore}</div>}
        {loading ? (
          <div style={{ padding: '2rem', textAlign: 'center', color: 'var(--muted)' }}>Caricamento registro fatture dal database...</div>
        ) : (
          <div style={{ overflowX: 'auto', WebkitOverflowScrolling: 'touch' }}><table style={{ width: '100%', minWidth: 640, borderCollapse: 'collapse', textAlign: 'left' }}>
            <thead>
              <tr style={{ borderBottom: '2px solid var(--border)', color: 'var(--muted)', fontSize: 13, textTransform: 'uppercase' }}>
                <th style={{ padding: '12px 8px' }}>Documento</th>
                <th style={{ padding: '12px 8px' }}>Data</th>
                <th style={{ padding: '12px 8px' }}>Cliente / Progetto</th>
                <th style={{ padding: '12px 8px' }}>Imponibile</th>
                <th style={{ padding: '12px 8px' }}>Totale Doc</th>
                <th style={{ padding: '12px 8px' }}>Netto</th>
                <th style={{ padding: '12px 8px' }}>Stato Fiscale</th>
                <th style={{ padding: '12px 8px', textAlign: 'right' }}>Azioni Documento</th>
              </tr>
            </thead>
            <tbody>
              {filteredInvoices.length === 0 ? (
                <tr>
                  <td colSpan={8} style={{ padding: '2rem', textAlign: 'center', color: 'var(--muted)' }}>
                    Nessun documento trovato nel registro.
                  </td>
                </tr>
              ) : (
                filteredInvoices.map((inv) => {
                  const isNote = inv.tipoDocumento === 'nota_credito';
                  const isBozza = inv.stato === 'bozza';
                  const isEmessa = inv.stato === 'emessa';
                  const isIncassata = inv.stato === 'incassata';
                  const numeroDocumento = inv.numero || (isBozza ? 'Bozza senza numero' : 'Senza numero');

                  const badgeColor = isBozza
                    ? { bg: 'var(--pill-slate-bg)', text: 'var(--pill-slate-fg)', label: 'BOZZA' }
                    : isEmessa && isNote
                    ? { bg: 'var(--pill-blue-bg)', text: 'var(--pill-blue-fg)', label: 'EMESSA' }
                    : isEmessa
                    ? { bg: 'var(--pill-amber-bg)', text: 'var(--pill-amber-fg)', label: 'DA INCASSARE' }
                    : isIncassata
                    ? { bg: 'var(--pill-green-bg)', text: 'var(--pill-green-fg)', label: 'SALDATA' }
                    : { bg: 'var(--pill-red-bg)', text: 'var(--pill-red-fg)', label: 'ANNULLATA' };

                  return (
                    <tr key={inv.id} style={{ borderBottom: '1px solid var(--border)' }}>
                      <td style={{ padding: '14px 8px', fontWeight: 600 }}>
                        <div style={{ display: 'inline-block', padding: '2px 6px', borderRadius: 4, background: isNote ? 'var(--pill-red-bg)' : 'var(--pill-blue-bg)', color: isNote ? 'var(--pill-red-fg)' : 'var(--pill-blue-fg)', fontSize: 11, marginRight: 8 }}>
                          {isNote ? 'NC' : 'FT'}
                        </div>
                        <Link to={{ search: queryDocumento(inv.id).toString() }} title="Apri dettaglio" style={{ color: 'var(--primary)', textDecoration: 'underline' }}>
                          {numeroDocumento}
                        </Link>
                      </td>
                      <td style={{ padding: '14px 8px', color: 'var(--muted)', fontSize: 13 }}>
                        {inv.data ? new Date(inv.data).toLocaleDateString('it-IT') : new Date().toLocaleDateString('it-IT')}
                      </td>
                      <td style={{ padding: '14px 8px' }}>
                        <div style={{ fontWeight: 600 }}>{inv.cliente?.nome || inv.progetto?.cliente?.nome || 'Cliente Studio'}</div>
                        {inv.progetto?.nome && <div style={{ fontSize: 12, color: 'var(--primary)' }}>📁 {inv.progetto.nome}</div>}
                      </td>
                      <td style={{ padding: '14px 8px', fontSize: 13, color: 'var(--muted)' }}>
                        {fmt((inv.totaleImponibileCentesimi || 0) / 100)}
                      </td>
                      <td style={{ padding: '14px 8px', fontWeight: 600 }}>
                        {fmt((inv.totaleDocumentoCentesimi || 0) / 100)}
                      </td>
                      <td style={{ padding: '14px 8px', fontWeight: 700, color: isNote ? 'var(--pill-red-fg)' : 'var(--green)' }}>
                        {isNote ? '-' : ''} {fmt((inv.nettoAPagareCentesimi || inv.totaleDocumentoCentesimi || 0) / 100)}
                      </td>
                      <td style={{ padding: '14px 8px' }}>
                        <span style={{ padding: '3px 8px', borderRadius: 6, fontSize: 11, fontWeight: 700, background: badgeColor.bg, color: badgeColor.text }}>
                          {badgeColor.label}
                        </span>
                      </td>
                      <td style={{ padding: '14px 8px', textAlign: 'right' }}>
                        <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                          {!isBozza && <>
                          {/* Scarica PDF */}
                          <button
                            onClick={() => downloadFatturaPdfServerApi(inv.id, inv.numero, inv.tipoDocumento)}
                            className="btn btn-secondary btn-sm"
                            title="Scarica PDF"
                          >
                            📄 PDF
                          </button>

                          {/* Scarica XML SDI */}
                          <button
                            onClick={() => downloadFatturaXmlApi(inv.id, inv.numero)}
                            className="btn btn-secondary btn-sm"
                            title="Scarica tracciato XML FatturaPA 1.2 conforme"
                          >
                            📦 XML SDI
                          </button>

                          {/* Invia Email */}
                          <button
                            onClick={() => {
                              const dest = prompt('Inserisci email destinatario:', inv.cliente?.email || '');
                              if (dest) inviaFatturaEmailApi(inv.id, dest);
                            }}
                            className="btn btn-secondary btn-sm"
                            title="Invia PDF per Email"
                          >
                            ✉️ Email
                          </button>
                          </>}

                          {inv.tipoDocumento === 'fattura' && inv.stato !== 'annullata' && (
                            <button
                              onClick={() => downloadProformaPdfApi(inv.id)}
                              className="btn btn-secondary btn-sm"
                              title="Scarica proforma PDF con i dati salvati della fattura"
                            >
                              📝 Proforma
                            </button>
                          )}

                          {isBozza && (
                            <Link to={{ search: queryDocumento(inv.id).toString() }} className="btn btn-secondary btn-sm">Gestisci bozza</Link>
                          )}

                          {isEmessa && (
                            <>
                              {!isNote && inv.scadenzeIncasso?.some((rata: { stato: string }) => rata.stato !== 'incassato' && rata.stato !== 'stornata') && (
                                <button
                                  onClick={() => {
                                    const scadAperta = inv.scadenzeIncasso.find((rata: { stato: string }) => rata.stato !== 'incassato' && rata.stato !== 'stornata');
                                    setSelectedInvoice(inv);
                                    setSelectedScadenza(scadAperta);
                                    setShowIncassoModal(true);
                                  }}
                                  className="btn btn-success btn-sm"
                                  title="Registra incasso rata"
                                >
                                  📥 Incasso
                                </button>
                              )}
                              {inv.statoSdi === 'scartata' && (
                                <button
                                  onClick={() => handleRipresentaSdi(inv)}
                                  disabled={submitting}
                                  style={{ padding: '4px 8px', borderRadius: 6, border: '1px solid var(--amber)', background: 'var(--pill-amber-bg)', color: 'var(--pill-amber-fg)', cursor: 'pointer', fontSize: 12 }}
                                  title={inv.esitoSdiDettagli ? `Scarto SdI: ${inv.esitoSdiDettagli} — verifica l'esito prima di ripresentare.` : 'Verifica lo scarto prima di ripresentare a SdI.'}
                                >
                                  ↻ Ripresenta SdI
                                </button>
                              )}
                            </>
                          )}
                          {!isNote && (isEmessa || isIncassata) && inv.statoSdi !== 'scartata' && (
                            <button
                              onClick={() => setOrigineNotaId(inv.id)}
                              className="btn btn-danger btn-sm"
                              title="Prepara nota di credito TD04"
                            >
                              🔄 NC
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table></div>
        )}
        <Paginatore
          meta={meta}
          onPageChange={setPage}
          onLimitChange={(nuovoLimite) => { setLimit(nuovoLimite); setPage(1); }}
        />
      </div>

      {origineNotaId ? (
        <NotaCreditoModal origineId={origineNotaId} onClose={() => setOrigineNotaId(null)} onSalvata={id => {
          setOrigineNotaId(null);
          setParametri(queryDocumento(id), { replace: true });
          void loadData();
          toast.successo('Bozza di nota di credito salvata.');
        }} />
      ) : documentoId ? (
        <SchedaFatturaModal key={documentoId} onClose={() => setParametri(queryDocumento(), { replace: true })} modalita={{
          tipo: 'dettaglio', id: documentoId, apriCollegato: id => setParametri(queryDocumento(id)),
          preparaNota: setOrigineNotaId, aggiornaRegistro: loadData, intercettaErrore: datiCliente.intercetta, contiBancari,
        }} />
      ) : (showCreateModal || preparaProforma) && (
        <SchedaFatturaModal onClose={() => {
          setShowCreateModal(false);
          if (preparaProforma) navigate({ pathname: location.pathname, search: location.search }, { replace: true, state: null });
        }} modalita={{
          tipo: 'nuova', clienti, progetti, contiBancari, aggiornaRegistro: loadData, intercettaErrore: datiCliente.intercetta,
          iniziale: preparaProforma,
          apriSalvata: preparaProforma ? id => navigate({ pathname: location.pathname, search: queryDocumento(id).toString() }, { replace: true, state: null }) : undefined,
        }} />
      )}

      {/* MODAL REGISTRAZIONE INCASSO RATA: lo stesso dello Scadenzario, con data e conto obbligatorio */}
      {showIncassoModal && selectedScadenza && (
        <RegistraIncassoModal
          rata={{ ...selectedScadenza, fattura: selectedInvoice }}
          onClose={() => setShowIncassoModal(false)}
          onRegistrato={loadData}
        />
      )}

      {/* MODAL EXPORT FASCICOLO COMMERCIALISTA ZIP */}
      <EsportaFascicoloCommercialistaModal
        isOpen={showExportFascicoloZipModal}
        onClose={() => setShowExportFascicoloZipModal(false)}
      />
      {datiCliente.modale}
    </div>
  );
}
