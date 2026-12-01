import { escapeHtmlTesto } from '../../../../src/util/htmlSanitizer';
import type { AiRun, AiRunStatus, AiTaskType } from '../../api/ai';

export const aiTasks = {
  ENGAGEMENT_LETTER: {
    label: 'Lettera d’incarico',
    description: 'Prepara il mandato professionale con servizi e compensi registrati nella pratica.',
    icon: 'letter',
  },
  STRUCTURE_ANALYSIS: {
    label: 'Analisi societaria',
    description: 'Esplora opzioni, rischi e aspetti da verificare in un documento di lavoro.',
    icon: 'analysis',
  },
} as const;

export const aiStatuses: Record<AiRunStatus, { label: string; tone: string }> = {
  QUEUED: { label: 'In coda', tone: 'info' },
  RUNNING: { label: 'In elaborazione', tone: 'info' },
  AWAITING_APPROVAL: { label: 'Da revisionare', tone: 'review' },
  APPROVED: { label: 'Approvata', tone: 'positive' },
  REJECTED: { label: 'Respinta', tone: 'neutral' },
  FAILED: { label: 'Non riuscita', tone: 'negative' },
  BLOCKED: { label: 'Bloccata', tone: 'negative' },
};

export const aiProviders = { local: 'Ollama', claude: 'Claude', none: '—' } as const;
const dateFormatter = new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export function aiTaskLabel(taskType: string) {
  return Object.hasOwn(aiTasks, taskType) ? aiTasks[taskType as AiTaskType].label : taskType;
}

export function aiRunDate(value: string) {
  return dateFormatter.format(new Date(value));
}

export function aiDocumentUrl(run: AiRun) {
  return `/documents?${new URLSearchParams({ projId: run.projectId ?? '', aiRunId: run.id })}`;
}

export function formatAiDraftHtml(text: string): string {
  const format = (value: string) => escapeHtmlTesto(value)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|\s)\*([^*]+)\*(?=\s|$)/g, '$1<em>$2</em>');

  return text.trim().split(/^```[^\S\n]*\s*\n([\s\S]*?)^```[^\S\n]*$/gm)
    .map((part, index) => {
      if (index % 2) return `<pre>${escapeHtmlTesto(part.trimEnd())}</pre>`;
      return part.trim().split(/\n{2,}/).filter(Boolean).map((block) => {
        const lines = block.split(/\r?\n/);
        if (lines.every((line) => /^[-*] /.test(line))) {
          return `<ul>${lines.map((line) => `<li>${format(line.slice(2))}</li>`).join('')}</ul>`;
        }
        return lines.map((line) => {
          const heading = /^(#{1,6})\s+(.+)$/.exec(line);
          if (heading) {
            const tag = `h${Math.min(heading[1].length + 1, 6)}`;
            return `<${tag}>${format(heading[2])}</${tag}>`;
          }
          if (line.trim() === '---') return '<hr>';
          return `<p>${format(line)}</p>`;
        }).join('');
      }).join('');
    }).join('');
}
