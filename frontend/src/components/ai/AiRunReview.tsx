import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { sanitizzaHtmlDocumento } from '../../../../src/util/htmlSanitizer';
import { decideAiApprovalApi, fetchAiRunApi, type AiRun, type AiRunStatus } from '../../api/ai';
import { aiDocumentUrl, aiProviders, aiStatuses, aiTaskLabel, formatAiDraftHtml } from './aiPresentation';
import styles from './AiStudio.module.css';

export function AiStatus({ status }: { status: AiRunStatus }) {
  const badge = aiStatuses[status];
  return <span className={styles.badge} data-tone={badge?.tone}><i />{badge?.label ?? status}</span>;
}

export function AiRunReview({ runId, canWrite }: { runId: string; canWrite: boolean }) {
  const [run, setRun] = useState<AiRun | null>(null);
  const [edited, setEdited] = useState('');
  const [comment, setComment] = useState('');
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let alive = true;
    fetchAiRunApi(runId).then((value) => {
      if (!alive) return;
      setRun(value);
      setEdited(value.output ?? '');
    }).catch((err: unknown) => {
      if (alive) setError(err instanceof Error ? err.message : 'Impossibile leggere la bozza.');
    });
    return () => { alive = false; };
  }, [runId, reload]);

  async function decide(decision: 'APPROVED' | 'REJECTED') {
    if (!run || saving) return;
    setSaving(true);
    setError('');
    const changed = edited.trim() !== run.output?.trim();
    try {
      const result = await decideAiApprovalApi(runId, {
        decision: decision === 'APPROVED' && changed ? 'EDITED' : decision,
        finalText: decision === 'APPROVED' && changed ? edited : undefined,
        comment: comment.trim() || undefined,
      });
      setRun({
        ...run,
        status: result.decision === 'REJECTED' ? 'REJECTED' : 'APPROVED',
        output: result.finalText ?? run.output,
        canApprove: false,
      });
      setEditing(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Impossibile registrare la decisione.');
    } finally {
      setSaving(false);
    }
  }

  if (!run) return error ? (
    <div className={styles.callout} role="alert">
      {error}
      <button className={styles.secondaryButton} type="button" onClick={() => { setError(''); setReload(reload + 1); }}>Riprova</button>
    </div>
  ) : <p className={styles.loading} role="status">Caricamento bozza…</p>;

  const reviewable = run.status === 'AWAITING_APPROVAL' && run.canApprove && canWrite;
  return (
    <div className={styles.review}>
      <div className={styles.reviewTitle}>
        <div><h3>{aiTaskLabel(run.taskType)}</h3><p>{run.progetto?.nome}</p></div>
        <AiStatus status={run.status} />
      </div>
      {run.blockedReason && <div className={styles.callout} role="alert">{run.blockedReason}</div>}
      {run.provider !== 'none' && (
        <div className={styles.runMeta}>
          <span>{aiProviders[run.provider]} · {run.modelName}</span>
          {run.promptTemplate && <span>Prompt v{run.promptTemplate.version}</span>}
          {run.pseudonymized && <span>Dati pseudonimizzati</span>}
        </div>
      )}
      {run.output && (
        <>
          {reviewable && (
            <button className={styles.secondaryButton} type="button" onClick={() => setEditing(!editing)} disabled={saving}>
              {editing ? 'Anteprima' : 'Modifica testo'}
            </button>
          )}
          {reviewable && editing
            ? <textarea className={styles.editor} aria-label="Testo della bozza" value={edited} onChange={(e) => setEdited(e.target.value)} rows={12} disabled={saving} />
            : <article className={styles.draft} dangerouslySetInnerHTML={{ __html: sanitizzaHtmlDocumento(formatAiDraftHtml(reviewable ? edited : run.output)) }} />}
        </>
      )}
      {error && <p className={styles.callout} role="alert">{error}</p>}
      {run.approval?.comment && <p className={styles.muted}>Nota di revisione · {run.approval.comment}</p>}
      {reviewable && (
        <div className={styles.reviewActions}>
          <label className={styles.field}>Nota di revisione <span>(facoltativa)</span>
            <input value={comment} onChange={(e) => setComment(e.target.value)} disabled={saving} />
          </label>
          <div className={styles.actions}>
            <button type="button" className={styles.secondaryButton} disabled={saving} onClick={() => void decide('REJECTED')}>Respingi</button>
            <button type="button" className={styles.primaryButton} disabled={saving || !edited.trim()} onClick={() => void decide('APPROVED')}>
              {saving ? 'Registrazione…' : 'Approva bozza'}
            </button>
          </div>
        </div>
      )}
      {run.status === 'AWAITING_APPROVAL' && !reviewable && <p className={styles.muted}>La revisione è riservata agli approvatori autorizzati.</p>}
      {run.status === 'APPROVED' && run.projectId && run.output && canWrite && (
        <Link className={styles.primaryButton} to={aiDocumentUrl(run)}>Apri in Document Studio <span aria-hidden="true">↗</span></Link>
      )}
    </div>
  );
}
