import type { CheckResult } from '../../src/cli/doctor.js';
import type { PipelineId, Proposal } from '../../src/cli/intent.js';
import type { KnownRepo } from '../../src/cli/panel.js';
import type { GateId, KnowledgeEdge, OrcEvent, ReviewTarget, Run } from '../../src/config/schemas.js';
import type { KnowledgeCatalog } from '../../src/knowledge/knowledge.js';
import type { Pipeline } from '../../src/maestro/pipeline.js';
import type { LessonView } from '../../src/server/app.js';
import type { CostSummary } from '../../src/server/costs.js';

export type RunView = Run & { active: boolean };
export type RunListItem = RunView & { prompt: string | null };
export interface RunDetail {
  run: RunView;
  prompt: string | null;
  artifacts: string[];
  // Budget cap of one execution of each gate (config.yaml budget.gate_usd).
  gate_caps: Partial<Record<GateId, number>>;
}
export interface BranchDiff {
  diff: string;
  truncated: boolean;
}
export interface PanelInfo {
  repo: string | null;
  repos: string[];
  // Absent when an older server build answers.
  details?: KnownRepo[];
}
export interface DoctorReport {
  repo: string | null;
  checked_at: string;
  checks: CheckResult[];
  panel: { started_at: string; version: string; port: number };
}
export interface NewRun {
  prompt?: string;
  repo?: string;
  pipeline: PipelineId;
  target?: ReviewTarget;
  base?: string;
  mode?: 'quick' | 'standard' | 'full';
  acceptance?: string[];
  budget?: number;
  issue?: number;
  knowledge?: KnowledgeEdge[];
}

const token = document.querySelector<HTMLMetaElement>('meta[name="orc-token"]')?.content ?? '';

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: { 'x-orc-token': token, 'content-type': 'application/json', ...init.headers },
  });
  const text = await response.text();
  if (!response.ok) {
    let message = text;
    try {
      message = (JSON.parse(text) as { error?: string }).error ?? text;
    } catch {
      // plain-text error
    }
    throw new Error(message || `HTTP ${response.status}`);
  }
  return (text ? JSON.parse(text) : undefined) as T;
}

export const api = {
  runs: () => request<RunListItem[]>('/api/runs'),
  run: (id: string) => request<RunDetail>(`/api/runs/${id}`),
  artifact: async (id: string, name: string): Promise<string> => {
    const response = await fetch(`/api/runs/${id}/artifacts/${encodeURIComponent(name)}`, { headers: { 'x-orc-token': token } });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.text();
  },
  diff: (id: string) => request<BranchDiff>(`/api/runs/${id}/diff`),
  pipeline: (id: string) => request<Pipeline>(`/api/pipelines/${id}`),
  info: () => request<PanelInfo>('/api/info'),
  adopt: (repo: string, mode: 'team' | 'machine') =>
    request<{ mode: string; file: string; branch: string | null; note: string | null }>('/api/project/adopt', { method: 'POST', body: JSON.stringify({ repo, mode }) }),
  doctor: (fresh = false) => request<DoctorReport>(`/api/doctor${fresh ? '?fresh=1' : ''}`),
  costs: () => request<CostSummary>('/api/costs'),
  knowledge: (repo?: string) => request<KnowledgeCatalog & { repo: string }>(`/api/knowledge${repo ? `?repo=${encodeURIComponent(repo)}` : ''}`),
  lessons: () => request<LessonView[]>('/api/lessons'),
  approveLesson: (id: string, body: { globs: string[]; keywords: string[] }) =>
    request<LessonView>(`/api/lessons/${encodeURIComponent(id)}/approve`, { method: 'POST', body: JSON.stringify(body) }),
  shareLesson: (id: string) =>
    request<{ branch: string; base: string; pushed: boolean; pr_url: string | null; note: string | null }>(`/api/lessons/${encodeURIComponent(id)}/share`, { method: 'POST', body: '{}' }),
  retireLesson: (id: string, reason: string) =>
    request<LessonView>(`/api/lessons/${encodeURIComponent(id)}/retire`, { method: 'POST', body: JSON.stringify({ reason }) }),
  intent: (body: { prompt: string; repo?: string; pipeline?: PipelineId }) => request<Proposal>('/api/intent', { method: 'POST', body: JSON.stringify(body) }),
  create: (body: NewRun) => request<RunView>('/api/runs', { method: 'POST', body: JSON.stringify(body) }),
  act: (id: string, action: 'approve' | 'reject' | 'guide' | 'draft' | 'resume' | 'abort', body: object = {}) =>
    request<RunView>(`/api/runs/${id}/${action}`, { method: 'POST', body: JSON.stringify(body) }),
};

// EventSource reconnects by itself and sends Last-Event-ID, so no event is lost or repeated.
export function subscribeEvents(id: string, onEvent: (event: OrcEvent) => void): () => void {
  const source = new EventSource(`/api/runs/${id}/events?token=${encodeURIComponent(token)}`);
  const handler = (message: MessageEvent<string>) => onEvent(JSON.parse(message.data) as OrcEvent);
  const types: OrcEvent['type'][] = [
    'run.created', 'mode.decided', 'model.escalated', 'gate.started', 'tool.called', 'tool.result', 'cost.updated',
    'artifact.written', 'approval.requested', 'approval.resolved', 'escalation.raised', 'gate.completed',
    'delivery.completed', 'lesson.proposed', 'lesson.loaded', 'context.assembled',
  ];
  for (const type of types) source.addEventListener(type, handler);
  return () => source.close();
}
