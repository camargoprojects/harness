import type { OrcEvent } from '../../../src/config/schemas.js';
import type { ContextReport } from '../../../src/gates/llm.js';
import { contextLine } from './context.js';

const str = (value: unknown) => (typeof value === 'string' ? value : value === undefined ? '' : JSON.stringify(value));

// One line per event, in pt-BR, for the run timeline. Paths under `root` (the run's worktree) are shown relative.
export function describeEvent(event: OrcEvent, root?: string): string {
  const line = describe(event);
  return root ? line.split(`${root}/`).join('') : line;
}

function describe(event: OrcEvent): string {
  const d = event.data;
  switch (event.type) {
    case 'run.created':
      return 'run criado';
    case 'mode.decided':
      return `modo ${str(d.mode)} (${str(d.source)}): ${str(d.reason)}`;
    case 'model.escalated':
      return `modelo escalado para ${str(d.model)}`;
    case 'gate.started':
      return `início${d.attempt ? ` (tentativa ${str(d.attempt)})` : ''}`;
    case 'gate.completed':
      return `fim: ${str(d.status)}${d.result ? ` / ${str(d.result)}` : ''}`;
    case 'tool.called':
      return `${str(d.tool)} ${str(d.command ?? d.file_path ?? d.path ?? d.pattern)}`.trim();
    case 'tool.result':
      return `resultado de ${str(d.tool)}`;
    case 'cost.updated':
      return `custo do gate US$ ${Number(d.gate_cost_usd ?? 0).toFixed(3)}, run US$ ${Number(d.run_cost_usd ?? 0).toFixed(3)}`;
    case 'artifact.written':
      return `artefato ${str(d.name)}`;
    case 'approval.requested':
      return 'aprovação pedida';
    case 'approval.resolved':
      return `decisão: ${str(d.decision)}${d.note ? ` (${str(d.note)})` : ''}`;
    case 'escalation.raised':
      return `escalado: ${str(d.reason)}`;
    case 'delivery.completed':
      return `entregue${d.pr_url ? `: ${str(d.pr_url)}` : d.path ? `: ${str(d.path).split('/').at(-1)}` : ''}`;
    case 'lesson.proposed':
      return `lição proposta: ${str(d.title)}`;
    case 'lesson.loaded':
      return `lições carregadas: ${(d.lessons as string[] | undefined)?.join(', ') ?? ''}`;
    case 'context.assembled':
      return contextLine(d as unknown as ContextReport);
  }
}

// Events arrive by SSE, possibly again after a reconnect: keep them unique and in order.
export function mergeEvents(current: OrcEvent[], incoming: OrcEvent[]): OrcEvent[] {
  const bySeq = new Map(current.map((e) => [e.seq, e]));
  for (const e of incoming) bySeq.set(e.seq, e);
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

export const toolCalls = (events: OrcEvent[], gate: string) => events.filter((e) => e.type === 'tool.called' && e.gate === gate);

export const lessonsLoaded = (events: OrcEvent[], gate: string) =>
  events.filter((e) => e.type === 'lesson.loaded' && e.gate === gate).flatMap((e) => (e.data.lessons as string[] | undefined) ?? []);

const GATE_ARTIFACTS: Record<string, RegExp> = {
  intake: /^request\.json$/,
  plan: /^plan(-original)?\.(json|md)$/,
  execute: /^execute-progress\.json$/,
  verify: /^verify(-\d+)?\.json$/,
  review: /^review(-\d+)?\.json$/,
  deliver: /^(delivery\.json|review-report\.md|plan\.md)$/,
};

export const artifactsForGate = (gate: string, names: string[]) => names.filter((n) => GATE_ARTIFACTS[gate]?.test(n));
