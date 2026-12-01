import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { fetchAiPoliciesApi, fetchAiPromptsApi, updateAiPolicyApi } from '../../api/ai';
import { AiStudioSettings } from './AiStudioSettings';

vi.mock('../../api/ai', () => ({
  fetchAiPoliciesApi: vi.fn(),
  fetchAiPromptsApi: vi.fn(),
  updateAiPolicyApi: vi.fn(),
}));

it('crea la policy dalla scelta del provider quando lo studio non ne ha ancora una', async () => {
  vi.mocked(fetchAiPoliciesApi).mockResolvedValue([]);
  vi.mocked(fetchAiPromptsApi).mockResolvedValue([]);
  vi.mocked(updateAiPolicyApi).mockImplementation(async (policy) => ({
    id: 'policy-1', tenantId: 'studio-demo', ...policy,
  }));

  render(<AiStudioSettings />);
  const inputs = await screen.findAllByRole('combobox', { name: 'Provider iniziale' });
  expect(inputs).toHaveLength(2);
  const user = userEvent.setup();
  await user.selectOptions(inputs[0]!, 'claude');

  expect(updateAiPolicyApi).toHaveBeenCalledWith({
    taskType: 'ENGAGEMENT_LETTER',
    allowedProviders: ['claude'],
    maxSensitivity: 'L2',
    requireApproval: true,
  });
  const configured = screen.getAllByRole('article').find((article) => within(article).queryByText('Lettera d’incarico'))!;
  expect(await within(configured).findByRole('checkbox', { name: 'Claude' })).toBeChecked();
  expect(screen.getByRole('combobox', { name: 'Provider iniziale' })).toHaveValue('');
});
