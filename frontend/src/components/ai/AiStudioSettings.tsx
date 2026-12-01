import { useEffect, useState } from 'react';
import {
  fetchAiPoliciesApi, fetchAiPromptsApi, updateAiPolicyApi,
  type AiPromptTemplate, type AiProviderType, type AiRoutingPolicy, type AiSensitivityLevel, type AiTaskType,
} from '../../api/ai';
import { aiProviders, aiTaskLabel, aiTasks } from './aiPresentation';
import styles from './AiStudio.module.css';

const providers: AiProviderType[] = ['local', 'claude'];
const sensitivities: AiSensitivityLevel[] = ['L0', 'L1', 'L2', 'L3'];
const promptStatus = { ACTIVE: 'Attivo', ARCHIVED: 'Archiviato', DRAFT: 'Bozza' };
type PolicyInput = Pick<AiRoutingPolicy, 'taskType' | 'allowedProviders' | 'maxSensitivity' | 'requireApproval'>;

export function AiStudioSettings({ showPrompts = true }: { showPrompts?: boolean }) {
  const [data, setData] = useState<{ policies: AiRoutingPolicy[]; prompts: AiPromptTemplate[] }>();
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  const [saving, setSaving] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let alive = true;
    Promise.all([fetchAiPoliciesApi(), showPrompts ? fetchAiPromptsApi() : Promise.resolve([])]).then(([policies, prompts]) => {
      if (alive) setData({ policies, prompts });
    }).catch((err: unknown) => {
      if (alive) setError(err instanceof Error ? err.message : 'Impossibile leggere le impostazioni AI.');
    });
    return () => { alive = false; };
  }, [reload, showPrompts]);

  async function update(next: PolicyInput) {
    if (!data || saving) return;
    setSaved('');
    setError('');
    if (!next.allowedProviders.length) {
      setError('Mantieni almeno un provider per questa policy.');
      return;
    }
    setSaving(true);
    try {
      const { taskType, allowedProviders, maxSensitivity, requireApproval } = next;
      const updated = await updateAiPolicyApi({ taskType, allowedProviders, maxSensitivity, requireApproval });
      setData((current) => current && {
        ...current,
        policies: current.policies.some((policy) => policy.taskType === updated.taskType)
          ? current.policies.map((policy) => policy.taskType === updated.taskType ? updated : policy)
          : [...current.policies, updated],
      });
      setSaved(`Policy salvata · ${aiTaskLabel(taskType)}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Impossibile aggiornare la policy.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className={styles.settings}>
      {error && <div className={styles.callout} role="alert">{error} {!data && <button className={styles.secondaryButton} onClick={() => { setError(''); setReload(reload + 1); }}>Riprova</button>}</div>}
      {saved && <p className={styles.success} role="status">{saved}</p>}
      {!data && !error && <p className={styles.loading} role="status">Caricamento impostazioni…</p>}
      {data && (
        <>
          <section className={styles.settingsPanel}>
            <div className={styles.sectionHeader}><div><h2>Policy dei modelli</h2><p>Provider consentiti e sensibilità massima per ogni tipo di bozza.</p></div></div>
            <div className={styles.policyGrid}>
              {data.policies.map((policy) => (
                <article key={policy.id} className={styles.policyCard}>
                  <h3>{aiTaskLabel(policy.taskType)}</h3>
                  <p className={styles.muted}>{policy.requireApproval ? 'Approvazione richiesta' : 'Approvazione automatica'}</p>
                  <fieldset disabled={saving}>
                    <legend>Provider consentiti</legend>
                    {providers.map((provider) => (
                      <label key={provider}>
                        <input type="checkbox" checked={policy.allowedProviders.includes(provider)} onChange={(e) => {
                          const allowedProviders = e.target.checked
                            ? [...policy.allowedProviders, provider]
                            : policy.allowedProviders.filter((value) => value !== provider);
                          void update({ ...policy, allowedProviders });
                        }} />
                        {aiProviders[provider]}
                      </label>
                    ))}
                  </fieldset>
                  <label className={styles.field}>Sensibilità massima
                    <select value={policy.maxSensitivity} disabled={saving} onChange={(e) => void update({ ...policy, maxSensitivity: e.target.value as AiSensitivityLevel })}>
                      {sensitivities.map((level) => <option key={level}>{level}</option>)}
                    </select>
                  </label>
                </article>
              ))}
              {(Object.keys(aiTasks) as AiTaskType[]).filter((taskType) => !data.policies.some((policy) => policy.taskType === taskType)).map((taskType) => (
                <article key={taskType} className={styles.policyCard}>
                  <h3>{aiTaskLabel(taskType)}</h3>
                  <label className={styles.field}>Provider iniziale
                    <select value="" disabled={saving} onChange={(event) => void update({
                      taskType, allowedProviders: [event.target.value as AiProviderType], maxSensitivity: 'L2', requireApproval: true,
                    })}>
                      <option value="" disabled>Da configurare</option>
                      {providers.map((provider) => <option key={provider} value={provider}>{aiProviders[provider]}</option>)}
                    </select>
                  </label>
                </article>
              ))}
            </div>
          </section>
          {showPrompts && <section className={styles.settingsPanel}>
            <div className={styles.sectionHeader}><div><h2>Prompt versionati</h2><p>Consulta le istruzioni usate per generare le bozze.</p></div></div>
            {!data.prompts.length && <p className={styles.muted}>Nessun prompt disponibile.</p>}
            {data.prompts.map((prompt) => (
              <details className={styles.prompt} key={prompt.id}>
                <summary>
                  <strong>{aiTaskLabel(prompt.taskType)}</strong>
                  <span>v{prompt.version} · {promptStatus[prompt.status]} · {prompt.tenantId ? 'Studio' : 'Sistema'}</span>
                </summary>
                <p><strong>Istruzioni di sistema</strong></p>
                <pre>{prompt.systemPrompt}</pre>
                <p><strong>Modello della richiesta</strong></p>
                <pre>{prompt.userPromptTemplate}</pre>
              </details>
            ))}
          </section>}
        </>
      )}
    </div>
  );
}
