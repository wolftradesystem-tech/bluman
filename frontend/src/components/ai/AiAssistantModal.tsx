import { useState } from 'react';
import { runAiTaskApi, type AiCloudPreview, type AiTaskType } from '../../api/ai';
import { Modal } from '../ui/Modal';
import { AiRunReview } from './AiRunReview';
import { aiTasks } from './aiPresentation';
import { analysisPromptSuggestions } from './analysisPromptSuggestions';
import styles from './AiStudio.module.css';

interface Props {
  onClose: () => void;
  projectId: string;
  projectTitle: string;
  clientName?: string;
  initialTask?: AiTaskType;
  canGenerateLetter?: boolean;
}

export function AiAssistantModal({
  onClose, projectId, projectTitle, clientName, initialTask, canGenerateLetter = true,
}: Props) {
  const [task, setTask] = useState<AiTaskType>(initialTask ?? (canGenerateLetter ? 'ENGAGEMENT_LETTER' : 'STRUCTURE_ANALYSIS'));
  const [notes, setNotes] = useState('');
  const [suggestion, setSuggestion] = useState('');
  const [request, setRequest] = useState('');
  const [preanalysis, setPreanalysis] = useState('');
  const [running, setRunning] = useState(false);
  const [runId, setRunId] = useState('');
  const [preview, setPreview] = useState<AiCloudPreview>();
  const [previewChanged, setPreviewChanged] = useState(false);
  const [error, setError] = useState('');
  const isAnalysis = task === 'STRUCTURE_ANALYSIS';

  async function generate(event: React.FormEvent) {
    event.preventDefault();
    if (running) return;
    setError('');
    setRunning(true);
    try {
      const result = await runAiTaskApi({
        projectId,
        taskType: task,
        ...(isAnalysis ? {
          richiestaOperatore: request.trim() || undefined,
          preanalisiOperatore: preanalysis.trim() || undefined,
        } : { noteOperatore: notes.trim() || undefined }),
        cloudConfirmation: preview?.confirmation,
      });
      if (result.status === 'PREVIEW_REQUIRED') {
        setPreviewChanged(Boolean(preview));
        setPreview(result);
      } else {
        setPreview(undefined);
        setRunId(result.aiRunId);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Impossibile generare la bozza.');
    } finally {
      setRunning(false);
    }
  }

  return (
    <Modal onClose={() => { if (!running) onClose(); }} labelledBy="ai-assistant-title" dirty={false} closeOnBackdrop={false} overlayBackground="rgba(14, 25, 48, .65)">
      {(close) => (
        <section className={styles.dialog} aria-busy={running}>
          <header className={styles.dialogHeader}>
            <span className={styles.dialogIcon} aria-hidden="true">✦</span>
            <div>
              <h2 id="ai-assistant-title">{runId ? 'Revisione bozza' : preview ? 'Anteprima per Claude' : 'Nuova bozza AI'}</h2>
              <p>{projectTitle}{clientName && ` · ${clientName}`}</p>
            </div>
            <button className={styles.close} onClick={close} type="button" aria-label="Chiudi assistente AI" disabled={running}>×</button>
          </header>
          {runId ? <AiRunReview runId={runId} canWrite /> : (
            <form className={styles.dialogBody} onSubmit={(event) => void generate(event)}>
              {preview ? (
                <div className={styles.cloudPreview}>
                  <p>Controlla i messaggi preparati da BluMan e Rizzo‑PII. Verranno inviati a Claude quando confermi.</p>
                  {previewChanged && <p className={styles.callout} role="status">L’anteprima è stata aggiornata. Controlla i messaggi e conferma di nuovo.</p>}
                  <label className={styles.field}>Istruzioni di sistema
                    <textarea readOnly value={preview.prompts.system} rows={5} />
                  </label>
                  <label className={styles.field}>Richiesta
                    <textarea readOnly value={preview.prompts.user} rows={8} />
                  </label>
                </div>
              ) : (
                <>
                  <fieldset className={styles.taskChoices} disabled={running}>
                    <legend>Tipo di bozza</legend>
                    {(Object.keys(aiTasks) as AiTaskType[]).map((value) => {
                      const disabled = value === 'ENGAGEMENT_LETTER' && !canGenerateLetter;
                      return (
                        <label className={styles.choice} key={value}>
                          <input type="radio" name="ai-task" value={value} checked={task === value} onChange={() => setTask(value)} disabled={disabled} />
                          <span><strong>{aiTasks[value].label}</strong><span>{disabled ? 'Aggiungi i servizi alla pratica.' : aiTasks[value].description}</span></span>
                        </label>
                      );
                    })}
                  </fieldset>
                  {isAnalysis ? (
                    <>
                      <label className={styles.field}>Prompt suggerito
                        <select value={suggestion} disabled={running} onChange={(e) => {
                          const { value } = e.target;
                          setSuggestion(value);
                          setRequest(analysisPromptSuggestions.find(({ id }) => id === value)?.text ?? '');
                        }}>
                          <option value="">Richiesta libera</option>
                          {analysisPromptSuggestions.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
                        </select>
                      </label>
                      <label className={styles.field}>Richiesta per l’IA
                        <textarea rows={6} maxLength={2000} value={request} onChange={(e) => setRequest(e.target.value)} disabled={running} placeholder="Indica obiettivi, Paesi e aspetti da approfondire." />
                      </label>
                      <label className={styles.field}>Preanalisi <span>(facoltativa)</span>
                        <textarea rows={3} maxLength={6000} value={preanalysis} onChange={(e) => setPreanalysis(e.target.value)} disabled={running} placeholder="Incolla una sintesi del colloquio con attività, asset e fonti già raccolte." />
                      </label>
                    </>
                  ) : (
                    <label className={styles.field}>
                      Indicazioni per la bozza <span>(facoltative)</span>
                      <textarea rows={4} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} disabled={running} placeholder="Aggiungi obiettivi, vincoli o elementi da approfondire." />
                    </label>
                  )}
                </>
              )}
              {error && <p className={styles.callout} role="alert">{error}</p>}
              <div className={styles.dialogFooter}>
                {preview ? (
                  <button type="button" className={styles.secondaryButton} disabled={running} onClick={() => {
                    setPreview(undefined);
                    setPreviewChanged(false);
                    setError('');
                  }}>Torna alla bozza</button>
                ) : (
                  <p role="status" className={styles.muted}>{running ? 'Preparazione della richiesta in corso.' : 'Potrai rileggere la bozza e modificarla prima di approvarla.'}</p>
                )}
                <button type="submit" className={styles.primaryButton} disabled={running}>
                  <span className={running ? styles.spinner : undefined} aria-hidden="true">{running ? '' : '✦'}</span>
                  {running ? 'Elaborazione in corso…' : preview ? 'Invia a Claude' : 'Genera bozza'}
                </button>
              </div>
            </form>
          )}
        </section>
      )}
    </Modal>
  );
}

