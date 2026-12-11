import type { OrcEvent } from '../../../src/config/schemas.js';
import { describeEvent } from './events.js';

export interface GateBlock {
  kind: 'gate';
  key: string;
  gate: string;
  attempt: number;
  startedAt: string;
  endedAt?: string;
  status?: string;
  result?: string;
  // Cost of this execution only (cost.updated carries the gate's running total).
  costUsd: number;
  tools: { seq: number; at: string; text: string; tool: string }[];
  // context.assembled lines of this execution (one per Claude session), shown as links to the Contexto tab.
  contexts: { seq: number; text: string }[];
  notes: { seq: number; text: string; tone: 'neutral' | 'good' | 'bad' | 'waiting' }[];
}

export interface RunNote {
  kind: 'run';
  key: string;
  at: string;
  text: string;
}

export type ActivityItem = GateBlock | RunNote;

const NOTE_TONE: Partial<Record<OrcEvent['type'], GateBlock['notes'][number]['tone']>> = {
  'approval.requested': 'waiting',
  'escalation.raised': 'bad',
  'delivery.completed': 'good',
};

// The run as the feed shows it: one block per gate execution, in order, with its tool calls and notes.
export function activity(events: OrcEvent[], root?: string): ActivityItem[] {
  const items: ActivityItem[] = [];
  const costSoFar = new Map<string, number>();
  let open: GateBlock | undefined;
  for (const e of events) {
    if (e.type === 'gate.started' && e.gate) {
      open = {
        kind: 'gate',
        key: `g${e.seq}`,
        gate: e.gate,
        attempt: Number(e.data.attempt ?? 1),
        startedAt: e.at,
        costUsd: 0,
        tools: [],
        contexts: [],
        notes: [],
      };
      items.push(open);
      continue;
    }
    const block = open && e.gate === open.gate ? open : undefined;
    if (!block) {
      if (e.type === 'run.created' || e.type === 'mode.decided') items.push({ kind: 'run', key: `r${e.seq}`, at: e.at, text: describeEvent(e, root) });
      continue;
    }
    switch (e.type) {
      case 'gate.completed':
        block.endedAt = e.at;
        block.status = String(e.data.status ?? '');
        if (e.data.result) block.result = String(e.data.result);
        open = undefined;
        break;
      case 'tool.called':
        block.tools.push({ seq: e.seq, at: e.at, tool: String(e.data.tool ?? ''), text: describeEvent(e, root) });
        break;
      case 'cost.updated': {
        const total = Number(e.data.gate_cost_usd ?? 0);
        block.costUsd += Math.max(0, total - (costSoFar.get(block.gate) ?? 0));
        costSoFar.set(block.gate, total);
        break;
      }
      case 'context.assembled':
        block.contexts.push({ seq: e.seq, text: describeEvent(e, root) });
        break;
      case 'tool.result':
      case 'lesson.loaded':
        break;
      default:
        block.notes.push({ seq: e.seq, text: describeEvent(e, root), tone: NOTE_TONE[e.type] ?? 'neutral' });
    }
  }
  return items;
}

export function duration(fromIso: string, toIso: string): string {
  const seconds = Math.max(0, Math.round((Date.parse(toIso) - Date.parse(fromIso)) / 1000));
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return m ? `${m}m ${String(s).padStart(2, '0')}s` : `${s}s`;
}
