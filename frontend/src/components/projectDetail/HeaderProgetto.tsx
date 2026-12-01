import { Badge } from '../ui/Badge';
import { ProgressBar } from '../ui/ProgressBar';
import { LinkTelegramProgetto } from './LinkTelegramProgetto';
import { fmt } from '../../utils';
import { SPIEGAZIONE_VALORE_DA_MODULI } from '../../utils/valoreProgetto';
import type { Progetto } from '../../types';
import styles from '../../pages/ProjectDetail.module.css';

// Header
export function HeaderProgetto({
  project,
  color,
  puoRicalcolare,
  ricalcolando,
  onBack,
  onRinomina,
  onApriCliente,
  onModificaValore,
  valoreModificabile = true,
  scontoEuro = 0,
  onApriAccessi,
  onRicalcola,
  onArchivia,
  onElimina,
  onApriAi,
}: {
  project: Progetto;
  color: string;
  puoRicalcolare: boolean;
  ricalcolando: boolean;
  onBack: () => void;
  onRinomina: () => void;
  onApriCliente: () => void;
  onModificaValore: () => void;
  /** Falso quando il valore è la somma dei moduli: il clic apre lo sconto, e il title lo spiega. */
  valoreModificabile?: boolean;
  /** Sconto concordato sul progetto, in euro (0 o assente = nessuno). */
  scontoEuro?: number;
  onApriAccessi: () => void;
  onRicalcola: () => void;
  onArchivia: () => void;
  onElimina: () => void;
  onApriAi?: () => void;
}) {
  return (
    <div className={styles.header}>
      <button className={styles.backBtn} onClick={onBack} aria-label="Torna ai progetti">←</button>
      <div className={styles.headerInfo}>
        <h1 className={styles.title} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span>{project.n}</span>
          <span
            style={{ fontSize: 13, color: 'var(--muted)', cursor: 'pointer' }}
            title="Modifica Titolo Progetto (Admin)"
            onClick={onRinomina}
          >
            ✏️
          </span>
        </h1>
        <div className={styles.meta}>
          <span
            onClick={onApriCliente}
            style={{ cursor: 'pointer', color: 'var(--indigo-l)', textDecoration: 'underline', fontWeight: 600 }}
            title="Vai all'Anagrafica Specifica Cliente"
          >
            {project.ct === 'individual' ? '👤' : '🏢'} {project.cl}
          </span>
          <span title={project.due ? 'Data di avvio → scadenza del progetto' : 'Data di avvio (nessuna scadenza indicata)'}>📅 {project.start}{project.due ? ` → ${project.due}` : ''}</span>
          <span
            style={{ cursor: 'pointer' }}
            title={valoreModificabile ? 'Valore dell’incarico: clicca per scriverlo' : SPIEGAZIONE_VALORE_DA_MODULI}
            onClick={onModificaValore}
          >
            💶 {fmt(project.val)}{scontoEuro > 0 ? ` (sconto ${fmt(scontoEuro)})` : ''} ✏️
          </span>
          <Badge stato={project.st} />
          <button
            onClick={onApriAccessi}
            style={{ background: 'var(--surface-1)', border: '1px solid var(--card2)', color: 'var(--indigo-l)', padding: '4px 10px', borderRadius: 8, fontSize: 11, fontWeight: 600, cursor: 'pointer', marginLeft: 8 }}
          >
            👥 Accessi Progetto
          </button>
          {/* §16 — Ricalcolo dell'avanzamento. Le letture mostrano già i valori calcolati in
              memoria: questo pulsante li PERSISTE, scrivendo solo le righe divergenti (stati e
              segnali di rischio; le percentuali derivano e non hanno colonna). Serve quando lo
              stato a database si è disallineato da quello che il motore calcola. */}
          {puoRicalcolare && (
            <button
              disabled={ricalcolando}
              onClick={onRicalcola}
              title="Persiste a database gli stati calcolati dal motore §16, solo dove divergono"
              style={{ background: 'var(--pill-green-bg)', border: '1px solid var(--pill-green-bd)', color: 'var(--pill-green-fg)', padding: '4px 10px', borderRadius: 8, fontSize: 11, fontWeight: 600, cursor: ricalcolando ? 'wait' : 'pointer', marginLeft: 8, opacity: ricalcolando ? 0.6 : 1 }}
            >
              {ricalcolando ? '⏳ Ricalcolo…' : '🔄 Ricalcola avanzamento'}
            </button>
          )}
          <button
            onClick={onArchivia}
            style={{ background: 'var(--card2)', border: '1px solid var(--muted)', color: 'var(--text)', padding: '4px 10px', borderRadius: 8, fontSize: 11, fontWeight: 600, cursor: 'pointer', marginLeft: 8 }}
          >
            {project.st === 'archived' ? '↩️ Ripristina' : '📁 Archivia'}
          </button>
          {/* Il link con cui il cliente aggancia la propria chat Telegram a questa pratica. Sta
              nella testata perché è un'azione sulla pratica, non un contenuto di una scheda: serve
              quando il messaggio di quel cliente non riesce a entrare da solo nel fascicolo. */}
          <LinkTelegramProgetto progettoId={String(project.id)} />
          {onApriAi && (
            <button
              type="button"
              onClick={onApriAi}
              style={{
                background: 'var(--pill-indigo-bg)',
                border: '1px solid var(--indigo)',
                color: 'var(--indigo-l)',
                padding: '4px 10px',
                borderRadius: 8,
                fontSize: 11,
                fontWeight: 700,
                cursor: 'pointer',
                marginLeft: 8,
              }}
            >
              ✦ Genera con AI
            </button>
          )}
          <button
            onClick={onElimina}
            style={{ background: 'var(--pill-red-bg)', border: '1px solid var(--pill-red-bd)', color: 'var(--pill-red-fg)', padding: '4px 10px', borderRadius: 8, fontSize: 11, fontWeight: 600, cursor: 'pointer', marginLeft: 8 }}
          >
            🗑 Elimina
          </button>
        </div>
      </div>
      <div className={styles.headerProgress}>
        <div style={{ fontSize: 11, color: 'var(--muted)', marginBottom: 4, textAlign: 'right' }}>
          Avanzamento globale <span style={{ color, fontWeight: 700 }}>{project.pct}%</span>
        </div>
        <ProgressBar value={project.pct} color={color} height={6} />
      </div>
    </div>
  );
}
