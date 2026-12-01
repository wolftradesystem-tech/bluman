import { useCallback, useEffect, useState } from 'react';
import {
  fetchAiAvailabilityApi, fetchAiProjectsApi, fetchAiRunsApi,
  type AiAvailability, type AiProject, type AiRun, type AiRunStatus, type AiTaskType,
} from '../api/ai';
import { AiAssistantModal } from '../components/ai/AiAssistantModal';
import { AiRunReview, AiStatus } from '../components/ai/AiRunReview';
import { AiStudioSettings } from '../components/ai/AiStudioSettings';
import { aiProviders, aiRunDate, aiStatuses, aiTaskLabel, aiTasks } from '../components/ai/aiPresentation';
import { Modal } from '../components/ui/Modal';
import styles from '../components/ai/AiStudio.module.css';

interface Data {
  projects: AiProject[];
  runs: AiRun[];
  availability?: AiAvailability;
  projectsError?: string;
  historyError?: string;
}

function message(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

export function AiConsolePage({ canWrite, canManage }: { canWrite: boolean; canManage: boolean }) {
  const [data, setData] = useState<Data>({ projects: [], runs: [] });
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<'drafts' | 'settings'>('drafts');
  const [projectId, setProjectId] = useState('');
  const [statusFilter, setStatusFilter] = useState<AiRunStatus | ''>('');
  const [task, setTask] = useState<AiTaskType>();
  const [openedRun, setOpenedRun] = useState<AiRun>();

  const refresh = useCallback(async () => {
    setLoading(true);
    const [projects, history, availability] = await Promise.allSettled([
      fetchAiProjectsApi(), fetchAiRunsApi(), fetchAiAvailabilityApi(),
    ]);
    setData({
      projects: projects.status === 'fulfilled' ? projects.value : [],
      runs: history.status === 'fulfilled' ? history.value : [],
      availability: availability.status === 'fulfilled' ? availability.value : undefined,
      projectsError: projects.status === 'rejected' ? message(projects.reason, 'Impossibile caricare le pratiche.') : undefined,
      historyError: history.status === 'rejected' ? message(history.reason, 'Impossibile caricare le bozze.') : undefined,
    });
    setLoading(false);
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  const project = data.projects.find(({ id }) => id === projectId)
    ?? (data.projects.length === 1 ? data.projects[0] : undefined);
  const available = data.availability;
  const cloudReady = available?.claude.configured && available.rizzoPii.available;
  const modelsReady = available?.local.available || cloudReady;
  const modelLabel = available?.local.available
    ? `Ollama disponibile · ${available.local.model}`
    : cloudReady
      ? 'Claude disponibile con Rizzo‑PII'
      : available?.claude.configured
        ? available.rizzoPii.configured ? 'Rizzo‑PII non raggiungibile' : 'Claude richiede Rizzo‑PII'
      : available?.local.enabled
        ? 'Modello locale non disponibile'
        : available ? 'Modelli da configurare' : 'Stato dei modelli non disponibile';
  const runs = statusFilter ? data.runs.filter((run) => run.status === statusFilter) : data.runs;
  const waiting = data.runs.filter((run) => run.status === 'AWAITING_APPROVAL').length;

  return (
    <div className={styles.workspace}>
      <header className={styles.hero}>
        <div className={styles.heroArt} aria-hidden="true">
          <div className={styles.orbit} />
          <div className={styles.paperBack} />
          <div className={styles.paper}><i /><i /><i /><i /></div>
          <div className={styles.artSpark}>✦</div>
        </div>
        <div className={styles.heroCopy}>
          <span className={styles.modelStatus} data-ready={Boolean(modelsReady)}><i />{loading && !available ? 'Verifica disponibilità modelli…' : modelLabel}</span>
          <h1>AI Studio</h1>
          <p>Prepara lettere d’incarico e analisi societarie a partire dalle tue pratiche. Rivedi le bozze e portale in Document Studio.</p>
        </div>
      </header>

      <nav className={styles.toolbar} aria-label="Sezioni AI Studio">
        <div className={styles.tabs}>
          <button type="button" aria-pressed={tab === 'drafts'} onClick={() => setTab('drafts')}>Bozze</button>
          {canManage && <button type="button" aria-pressed={tab === 'settings'} onClick={() => setTab('settings')}>Policy e prompt</button>}
        </div>
        {tab === 'drafts' && (
          <button type="button" className={styles.refresh} onClick={() => void refresh()} disabled={loading}>
            <span aria-hidden="true">↻</span> Aggiorna
          </button>
        )}
      </nav>

      {tab === 'settings' ? <AiStudioSettings /> : (
        <>
          {canWrite && (
            <section className={styles.createSection} aria-labelledby="ai-create-title">
              <div className={styles.sectionHeader}>
                <div><h2 id="ai-create-title">Crea una bozza</h2><p>Seleziona una pratica e scegli cosa preparare.</p></div>
                <label className={styles.field}>
                  Pratica di lavoro
                  <select value={project?.id ?? ''} onChange={(event) => setProjectId(event.target.value)} disabled={loading || !data.projects.length}>
                    <option value="" disabled>{loading ? 'Caricamento…' : data.projects.length ? 'Seleziona una pratica' : 'Nessuna pratica disponibile'}</option>
                    {data.projects.map((option) => <option key={option.id} value={option.id}>{option.nome} · {option.cliente.nome}</option>)}
                  </select>
                </label>
              </div>
              {data.projectsError && <p className={styles.callout} role="alert">{data.projectsError}</p>}
              <div className={styles.taskGrid}>
                {(Object.keys(aiTasks) as AiTaskType[]).map((key) => {
                  const item = aiTasks[key];
                  const missingServices = key === 'ENGAGEMENT_LETTER' && project?._count.moduli === 0;
                  return (
                    <button className={styles.taskCard} key={key} type="button" onClick={() => setTask(key)} disabled={!project || missingServices || loading}>
                      <span className={styles.taskIcon} data-kind={item.icon} aria-hidden="true"><i /><i /><i /></span>
                      <span className={styles.cardText}>
                        <strong>{item.label}</strong>
                        <span>{missingServices ? 'Aggiungi i servizi alla pratica per preparare la lettera.' : item.description}</span>
                      </span>
                      <span className={styles.cardArrow} aria-hidden="true">↗</span>
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          <section className={styles.history} aria-labelledby="ai-history-title">
            <div className={styles.sectionHeader}>
              <div>
                <h2 id="ai-history-title">Storico delle bozze</h2>
                <p>{waiting > 0 ? `${waiting} ${waiting === 1 ? 'bozza da revisionare' : 'bozze da revisionare'}` : 'Consulta le ultime 50 richieste.'}</p>
              </div>
              <select aria-label="Filtra per stato" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value as AiRunStatus | '')}>
                <option value="">Tutti gli stati</option>
                {Object.entries(aiStatuses).map(([key, value]) => <option key={key} value={key}>{value.label}</option>)}
              </select>
            </div>
            {data.historyError && <p className={styles.callout} role="alert">{data.historyError}</p>}
            {runs.length > 0 ? (
              <div className={styles.tableWrapper}>
                <table className={styles.table}>
                  <thead><tr><th>Bozza</th><th>Stato</th><th>Provider</th><th>Creata</th><th><span className={styles.srOnly}>Azioni</span></th></tr></thead>
                  <tbody>
                    {runs.map((run) => (
                      <tr key={run.id}>
                        <td><strong>{aiTaskLabel(run.taskType)}</strong>{run.progetto?.nome && <span>{run.progetto.nome}</span>}</td>
                        <td><AiStatus status={run.status} /></td>
                        <td>{aiProviders[run.provider]}</td>
                        <td><time dateTime={run.createdAt}>{aiRunDate(run.createdAt)}</time></td>
                        <td><button type="button" className={styles.rowAction} onClick={() => setOpenedRun(run)} aria-label={`Apri ${aiTaskLabel(run.taskType)}`}>Apri <span aria-hidden="true">↗</span></button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : !data.historyError && (
              <div className={styles.empty} role={loading ? 'status' : undefined}>
                <span className={styles.taskIcon} data-kind="letter" aria-hidden="true"><i /><i /><i /></span>
                <strong>{loading ? 'Caricamento storico…' : statusFilter ? 'Nessuna bozza con questo stato' : 'Nessuna bozza generata'}</strong>
                {!loading && !statusFilter && canWrite && <p>Le tue bozze compariranno qui, pronte per essere rilette.</p>}
              </div>
            )}
          </section>
        </>
      )}

      {task && project && (
        <AiAssistantModal
          projectId={project.id} projectTitle={project.nome} clientName={project.cliente.nome}
          initialTask={task} canGenerateLetter={project._count.moduli > 0}
          onClose={() => { setTask(undefined); void refresh(); }}
        />
      )}
      {openedRun && (
        <Modal onClose={() => { setOpenedRun(undefined); void refresh(); }} labelledBy="ai-review-title" dirty={false} closeOnBackdrop={false} overlayBackground="rgba(14, 25, 48, .65)">
          {(close) => (
            <section className={styles.dialog}>
              <header className={styles.dialogHeader}>
                <span className={styles.dialogIcon} aria-hidden="true">✦</span>
                <div><h2 id="ai-review-title">Dettaglio bozza</h2><p>{aiRunDate(openedRun.createdAt)}</p></div>
                <button type="button" className={styles.close} onClick={close} aria-label="Chiudi dettaglio bozza">×</button>
              </header>
              <AiRunReview runId={openedRun.id} canWrite={canWrite} />
            </section>
          )}
        </Modal>
      )}
    </div>
  );
}

