import type { CheckResult } from '../../src/cli/doctor.js';
import type { PipelineId, Proposal, RepoQuestion } from '../../src/cli/intent.js';
import type { GateId, OrcEvent, RepoEntry, ReviewTarget, Run } from '../../src/config/schemas.js';
import type { Pipeline } from '../../src/maestro/pipeline.js';
import type { LessonView } from '../../src/server/app.js';
import type { ActionDecision, ConversationSummary, ConversationView } from '../../src/server/conversations.js';
import type { CostSummary } from '../../src/server/costs.js';
import type { FolderList } from '../../src/server/folders.js';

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
export interface DoctorReport {
  repo: string | null;
  checked_at: string;
  checks: CheckResult[];
  panel: { started_at: string; version: string; port: number };
}
export interface NewRun {
  prompt?: string;
  // The repository the developer picked in the question card; otherwise the request itself shows it.
  chosen?: string;
  pipeline: PipelineId;
  target?: ReviewTarget;
  base?: string;
  mode?: 'quick' | 'standard' | 'full';
  acceptance?: string[];
  budget?: number;
  issue?: number;
  // The change of a conversation this run comes from: message and change by position.
  from?: { conversation: string; message: number; change: number };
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
  repos: () => request<RepoEntry[]>('/api/repos'),
  folders: (path?: string) => request<FolderList>(`/api/folders${path ? `?${new URLSearchParams({ path }).toString()}` : ''}`),
  addRepo: (body: { path: string } | { url: string }) => request<RepoEntry>('/api/repos', { method: 'POST', body: JSON.stringify(body) }),
  adopt: (repo: string, mode: 'team' | 'machine') =>
    request<{ mode: string; file: string; branch: string | null; note: string | null }>('/api/project/adopt', { method: 'POST', body: JSON.stringify({ repo, mode }) }),
  doctor: (fresh = false, repo?: string) => {
    const query = new URLSearchParams({ ...(fresh ? { fresh: '1' } : {}), ...(repo ? { repo } : {}) }).toString();
    return request<DoctorReport>(`/api/doctor${query ? `?${query}` : ''}`);
  },
  costs: () => request<CostSummary>('/api/costs'),
  lessons: () => request<LessonView[]>('/api/lessons'),
  approveLesson: (id: string, body: { globs: string[]; keywords: string[] }) =>
    request<LessonView>(`/api/lessons/${encodeURIComponent(id)}/approve`, { method: 'POST', body: JSON.stringify(body) }),
  shareLesson: (id: string) =>
    request<{ branch: string; base: string; pushed: boolean; pr_url: string | null; note: string | null }>(`/api/lessons/${encodeURIComponent(id)}/share`, { method: 'POST', body: '{}' }),
  retireLesson: (id: string, reason: string) =>
    request<LessonView>(`/api/lessons/${encodeURIComponent(id)}/retire`, { method: 'POST', body: JSON.stringify({ reason }) }),
  intent: (body: { prompt: string; chosen?: string; pipeline?: PipelineId }) =>
    request<Proposal | RepoQuestion>('/api/intent', { method: 'POST', body: JSON.stringify(body) }),
  conversations: () => request<ConversationSummary[]>('/api/conversations'),
  conversation: (id: string) => request<ConversationView>(`/api/conversations/${id}`),
  ask: (text: string) => request<ConversationView>('/api/conversations', { method: 'POST', body: JSON.stringify({ text }) }),
  say: (id: string, text: string) => request<ConversationView>(`/api/conversations/${id}/messages`, { method: 'POST', body: JSON.stringify({ text }) }),
  decide: (id: string, action: string, decision: ActionDecision) =>
    request<ConversationView>(`/api/conversations/${id}/actions/${encodeURIComponent(action)}`, { method: 'POST', body: JSON.stringify({ decision }) }),
  stopAnswer: (id: string) => request<ConversationView>(`/api/conversations/${id}/abort`, { method: 'POST', body: '{}' }),
  create: (body: NewRun) => request<RunView>('/api/runs', { method: 'POST', body: JSON.stringify(body) }),
  act: (id: string, action: 'approve' | 'reject' | 'guide' | 'draft' | 'resume' | 'abort', body: object = {}) =>
    request<RunView>(`/api/runs/${id}/${action}`, { method: 'POST', body: JSON.stringify(body) }),
};

// EventSource reconnects by itself and sends Last-Event-ID, so no event is lost or repeated.
export function subscribeEvents(id: string, onEvent: (event: OrcEvent) => void): () => void {
  const handler = (message: MessageEvent<string>) => onEvent(JSON.parse(message.data) as OrcEvent);
  const types: OrcEvent['type'][] = [
    'run.created', 'mode.decided', 'model.escalated', 'gate.started', 'tool.called', 'tool.result', 'cost.updated',
    'artifact.written', 'approval.requested', 'approval.resolved', 'escalation.raised', 'gate.completed',
    'delivery.completed', 'lesson.proposed', 'lesson.loaded', 'context.assembled',
  ];
  const connect = () => {
    const stream = new EventSource(`/api/runs/${id}/events?token=${encodeURIComponent(token)}`);
    for (const type of types) stream.addEventListener(type, handler);
    return stream;
  };
  let source = connect();
  // The browser keeps left pages alive with their stream open; six of them use up its connections to the
  // server and every later request waits forever.
  const onHide = () => source.close();
  const onShow = (e: PageTransitionEvent) => {
    if (e.persisted) source = connect();
  };
  window.addEventListener('pagehide', onHide);
  window.addEventListener('pageshow', onShow);
  return () => {
    window.removeEventListener('pagehide', onHide);
    window.removeEventListener('pageshow', onShow);
    source.close();
  };
}
