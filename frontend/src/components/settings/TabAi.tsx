import { useEffect, useState } from 'react';
import { fetchAiClaudeSettingsApi, updateAiClaudeSettingsApi, type AiClaudeSettings } from '../../api/ai';
import { AiStudioSettings } from '../ai/AiStudioSettings';
import styles from '../ai/AiStudio.module.css';

export function TabAi({ canManagePolicies }: { canManagePolicies: boolean }) {
  const [settings, setSettings] = useState<AiClaudeSettings>();
  const [model, setModel] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [remove, setRemove] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    fetchAiClaudeSettingsApi().then((data) => {
      if (!active) return;
      setSettings(data);
      setModel(data.model ?? '');
    }).catch((err: unknown) => {
      if (active) setError(err instanceof Error ? err.message : 'Impossibile leggere la configurazione Claude.');
    });
    return () => { active = false; };
  }, [attempt]);

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!settings || saving) return;
    setSaving(true);
    setSaved(false);
    setError('');
    const nextModel = model.trim() || null;
    try {
      const data = await updateAiClaudeSettingsApi({
        model: nextModel === settings.model ? undefined : nextModel,
        apiKey: remove ? null : apiKey.trim() || undefined,
      });
      setSettings(data);
      setModel(data.model ?? '');
      setApiKey('');
      setRemove(false);
      setSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Impossibile salvare la configurazione Claude.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className={styles.settings}>
      <section className={styles.settingsPanel} aria-labelledby="claude-settings-title">
        <div className={styles.sectionHeader}>
          <div>
            <h2 id="claude-settings-title">Claude (Anthropic)</h2>
            <p>{settings?.configured ? 'Chiave API salvata per questo studio.' : 'Usa una chiave API del tuo account Anthropic per attivare Claude.'}</p>
          </div>
        </div>
        {error && <p className={styles.callout} role="alert">{error}</p>}
        {saved && <p className={styles.success} role="status">Configurazione Claude salvata.</p>}
        {!settings && (error
          ? <button type="button" className={styles.secondaryButton} onClick={() => { setError(''); setAttempt(attempt + 1); }}>Riprova</button>
          : <p role="status">Caricamento configurazione…</p>)}
        {settings && (
          <form className={styles.settings} onSubmit={(event) => void save(event)}>
            <div className={styles.policyGrid}>
              <label className={styles.field}>Modello Claude
                <input value={model} onChange={(event) => setModel(event.target.value)} placeholder={settings.defaultModel} maxLength={128} disabled={saving} />
              </label>
              <label className={styles.field}>Chiave API Anthropic
                <input type="password" value={apiKey} onChange={(event) => setApiKey(event.target.value)} autoComplete="new-password" minLength={12} maxLength={512} disabled={saving || remove || !settings.encryptionReady} />
              </label>
            </div>
            {!settings.encryptionReady && <p className={styles.callout}>Per salvare una chiave serve la configurazione della cifratura sul server.</p>}
            {settings.configured && (
              <label>
                <input type="checkbox" checked={remove} onChange={(event) => { setRemove(event.target.checked); setApiKey(''); }} disabled={saving} /> Rimuovi la chiave salvata
              </label>
            )}
            <button type="submit" className={styles.primaryButton} disabled={saving || ((model.trim() || null) === settings.model && !apiKey.trim() && !remove)}>
              {saving ? 'Salvataggio…' : 'Salva configurazione Claude'}
            </button>
          </form>
        )}
      </section>
      {canManagePolicies && <AiStudioSettings showPrompts={false} />}
    </div>
  );
}
