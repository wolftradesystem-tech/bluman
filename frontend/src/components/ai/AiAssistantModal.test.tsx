import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { runAiTaskApi } from '../../api/ai';
import { AiAssistantModal } from './AiAssistantModal';

vi.mock('../../api/ai', () => ({ runAiTaskApi: vi.fn() }));

it('precompila il prompt, invia le modifiche e conserva la bozza quando si torna dall’anteprima', async () => {
  vi.mocked(runAiTaskApi).mockResolvedValue({
    status: 'PREVIEW_REQUIRED', provider: 'claude', confirmation: 'a'.repeat(64),
    prompts: { system: 'Istruzioni', user: 'Richiesta pseudonimizzata' },
  });
  render(<AiAssistantModal onClose={vi.fn()} projectId="prj-1" projectTitle="Pratica demo" initialTask="STRUCTURE_ANALYSIS" />);
  const user = userEvent.setup();
  const suggestions = screen.getByRole('combobox', { name: 'Prompt suggerito' });
  await user.selectOptions(suggestions, 'confronto-paesi');
  const instructions = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Richiesta per l’IA' });
  expect(instructions.value).toContain('massimo di due destinazioni plausibili');
  const request = 'Confronta Italia e Malta e approfondisci le licenze.';
  const summary = 'L’attività è sviluppo software e sono presenti clienti a Malta.';
  fireEvent.change(instructions, { target: { value: request } });
  fireEvent.change(screen.getByRole('textbox', { name: /Preanalisi/ }), { target: { value: summary } });
  await user.click(screen.getByRole('button', { name: 'Genera bozza' }));
  expect(runAiTaskApi).toHaveBeenNthCalledWith(1, {
    projectId: 'prj-1', taskType: 'STRUCTURE_ANALYSIS', richiestaOperatore: request,
    preanalisiOperatore: summary, cloudConfirmation: undefined,
  });

  await user.click(await screen.findByRole('button', { name: 'Torna alla bozza' }));
  const edited = screen.getByRole('textbox', { name: 'Richiesta per l’IA' });
  expect(edited).toHaveValue(request);
  expect(screen.getByRole('textbox', { name: /Preanalisi/ })).toHaveValue(summary);
  fireEvent.change(edited, { target: { value: `${request} Includi anche i contratti.` } });
  await user.click(screen.getByRole('button', { name: 'Genera bozza' }));
  expect(runAiTaskApi).toHaveBeenNthCalledWith(2, {
    projectId: 'prj-1', taskType: 'STRUCTURE_ANALYSIS', richiestaOperatore: `${request} Includi anche i contratti.`,
    preanalisiOperatore: summary, cloudConfirmation: undefined,
  });
});
