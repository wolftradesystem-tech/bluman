// Client API per il modulo AI Layer (`/ai/*`)

import { API_BASE, apiFetch, getAuthHeaders, leggiErroreApi } from './http';

export type AiTaskType = 'ENGAGEMENT_LETTER' | 'STRUCTURE_ANALYSIS';
export type AiRunStatus = 'QUEUED' | 'RUNNING' | 'AWAITING_APPROVAL' | 'APPROVED' | 'REJECTED' | 'FAILED' | 'BLOCKED';
export type AiSensitivityLevel = 'L0' | 'L1' | 'L2' | 'L3';
export type AiProviderType = 'claude' | 'local';

export interface AiApproval {
  id: string;
  aiRunId: string;
  decision: 'APPROVED' | 'REJECTED' | 'EDITED';
  decidedById: string;
  finalText?: string | null;
  comment?: string | null;
  decidedAt: string;
}

export interface AiRun {
  id: string;
  tenantId: string;
  projectId?: string | null;
  taskType: string;
  promptTemplateId: string | null;
  provider: AiProviderType | 'none';
  modelName: string;
  sensitivity: AiSensitivityLevel;
  pseudonymized: boolean;
  inputHash: string;
  output?: string | null;
  status: AiRunStatus;
  blockedReason?: string | null;
  tokensIn?: number | null;
  tokensOut?: number | null;
  estimatedCostEur?: number | null;
  requestedById: string;
  createdAt: string;
  finishedAt?: string | null;
  approval?: AiApproval | null;
  canApprove?: boolean;
  progetto?: { nome: string } | null;
  promptTemplate?: {
    version: number;
    taskType: string;
    maxSensitivity: string;
  } | null;
}

export interface AiRunTaskResponse {
  aiRunId: string;
  status: AiRunStatus;
  output?: string | null;
  blockedReason?: string | null;
  tokensIn?: number | null;
  tokensOut?: number | null;
  estimatedCostEur?: number | null;
}

export interface AiCloudPreview {
  status: 'PREVIEW_REQUIRED';
  provider: 'claude';
  prompts: { system: string; user: string };
  confirmation: string;
}

export interface AiRoutingPolicy {
  id: string;
  tenantId: string;
  taskType: string;
  allowedProviders: AiProviderType[];
  maxSensitivity: AiSensitivityLevel;
  requireApproval: boolean;
}

export interface AiPromptTemplate {
  id: string;
  tenantId?: string | null;
  taskType: string;
  version: number;
  status: 'DRAFT' | 'ACTIVE' | 'ARCHIVED';
  systemPrompt: string;
  userPromptTemplate: string;
  maxSensitivity: AiSensitivityLevel;
  createdAt: string;
}

export interface AiProject {
  id: string;
  nome: string;
  cliente: { nome: string };
  _count: { moduli: number };
}

export interface AiAvailability {
  local: { enabled: boolean; available: boolean; model: string; message?: string };
  claude: { configured: boolean };
  rizzoPii: { configured: boolean; available: boolean };
}

export interface AiClaudeSettings {
  model: string | null;
  defaultModel: string;
  configured: boolean;
  encryptionReady: boolean;
}

export async function fetchAiClaudeSettingsApi(): Promise<AiClaudeSettings> {
  const res = await apiFetch(`${API_BASE}/tenant/ai-settings`, { headers: getAuthHeaders() });
  if (!res.ok) throw new Error(await leggiErroreApi(res, 'Impossibile leggere la configurazione Claude.'));
  return (await res.json()).claude;
}

export async function updateAiClaudeSettingsApi(payload: { model?: string | null; apiKey?: string | null }): Promise<AiClaudeSettings> {
  const res = await apiFetch(`${API_BASE}/tenant/ai-settings`, {
    method: 'PATCH',
    headers: getAuthHeaders(),
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(await leggiErroreApi(res, 'Impossibile salvare la configurazione Claude.'));
  return (await res.json()).claude;
}

export async function fetchAiProjectsApi(): Promise<AiProject[]> {
  const res = await apiFetch(`${API_BASE}/ai/projects`, { headers: getAuthHeaders() });
  if (!res.ok) throw new Error(await leggiErroreApi(res, 'Impossibile caricare le pratiche.'));
  return (await res.json()).projects;
}

export async function fetchAiAvailabilityApi(): Promise<AiAvailability> {
  const res = await apiFetch(`${API_BASE}/ai/status`, { headers: getAuthHeaders() });
  if (!res.ok) throw new Error(await leggiErroreApi(res, 'Impossibile leggere lo stato dei modelli.'));
  return res.json();
}

export async function runAiTaskApi(payload: {
  taskType: AiTaskType;
  projectId: string;
  noteOperatore?: string;
  richiestaOperatore?: string;
  preanalisiOperatore?: string;
  cloudConfirmation?: string;
}): Promise<AiRunTaskResponse | AiCloudPreview> {
  const res = await apiFetch(`${API_BASE}/ai/tasks`, {
    method: 'POST',
    headers: getAuthHeaders(),
    body: JSON.stringify(payload),
  }, 620_000);
  if (!res.ok) throw new Error(await leggiErroreApi(res, 'Impossibile avviare il task AI'));
  return await res.json();
}

export async function fetchAiRunApi(runId: string): Promise<AiRun> {
  const res = await apiFetch(`${API_BASE}/ai/runs/${encodeURIComponent(runId)}`, {
    headers: getAuthHeaders(),
  });
  if (!res.ok) throw new Error(await leggiErroreApi(res, 'Errore recupero dettaglio esecuzione AI'));
  const data = await res.json();
  return data.run;
}

export async function fetchAiRunsApi(filters?: {
  projectId?: string;
  taskType?: string;
  status?: string;
}): Promise<AiRun[]> {
  const params = new URLSearchParams();
  if (filters?.projectId) params.set('projectId', filters.projectId);
  if (filters?.taskType) params.set('taskType', filters.taskType);
  if (filters?.status) params.set('status', filters.status);
  const qs = params.toString() ? `?${params.toString()}` : '';
  const res = await apiFetch(`${API_BASE}/ai/runs${qs}`, {
    headers: getAuthHeaders(),
  });
  if (!res.ok) throw new Error(await leggiErroreApi(res, 'Errore recupero storico esecuzioni AI'));
  const data = await res.json();
  return data.runs || [];
}

export async function decideAiApprovalApi(
  runId: string,
  payload: {
    decision: 'APPROVED' | 'REJECTED' | 'EDITED';
    finalText?: string | null;
    comment?: string | null;
  }
): Promise<{ success: boolean; aiRunId: string; decision: AiApproval['decision']; finalText?: string | null }> {
  const res = await apiFetch(`${API_BASE}/ai/runs/${encodeURIComponent(runId)}/approval`, {
    method: 'POST',
    headers: getAuthHeaders(),
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(await leggiErroreApi(res, 'Errore registrazione decisione AI'));
  return await res.json();
}

export async function fetchAiPoliciesApi(): Promise<AiRoutingPolicy[]> {
  const res = await apiFetch(`${API_BASE}/ai/policies`, {
    headers: getAuthHeaders(),
  });
  if (!res.ok) throw new Error(await leggiErroreApi(res, 'Errore recupero policy AI'));
  const data = await res.json();
  return data.policies || [];
}

export async function updateAiPolicyApi(payload: {
  taskType: string;
  allowedProviders: AiProviderType[];
  maxSensitivity: AiSensitivityLevel;
  requireApproval: boolean;
}): Promise<AiRoutingPolicy> {
  const res = await apiFetch(`${API_BASE}/ai/policies`, {
    method: 'PUT',
    headers: getAuthHeaders(),
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(await leggiErroreApi(res, 'Errore aggiornamento policy AI'));
  const data = await res.json();
  return data.policy;
}

export async function fetchAiPromptsApi(taskType?: string): Promise<AiPromptTemplate[]> {
  const qs = taskType ? `?taskType=${encodeURIComponent(taskType)}` : '';
  const res = await apiFetch(`${API_BASE}/ai/prompts${qs}`, {
    headers: getAuthHeaders(),
  });
  if (!res.ok) throw new Error(await leggiErroreApi(res, 'Errore recupero prompt AI'));
  const data = await res.json();
  return data.prompts || [];
}
