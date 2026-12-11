import type { GateId, OrcEvent, Run } from '../../../src/config/schemas.js';
import type { Pipeline } from '../../../src/maestro/pipeline.js';
import { gateTone, type Tone } from './format.js';

export interface GraphNode {
  id: GateId;
  x: number;
  y: number;
  status: string;
  tone: Tone;
  current: boolean;
}

export interface GraphEdge {
  id: string;
  source: GateId;
  target: GateId;
  label: string;
  // Edges that go back (fix -> verify) are drawn as loops.
  back: boolean;
}

export const COLUMN_WIDTH = 210;
export const ROW_HEIGHT = 110;

// Columns by first visit from the start gate (breadth first); gates in the same column stack in rows.
export function pipelineGraph(pipeline: Pipeline, run?: Pick<Run, 'gates' | 'current_gate'>): { nodes: GraphNode[]; edges: GraphEdge[] } {
  const column = new Map<GateId, number>([[pipeline.start, 0]]);
  const queue: GateId[] = [pipeline.start];
  while (queue.length) {
    const gate = queue.shift()!;
    for (const target of Object.values(pipeline.transitions[gate] ?? {})) {
      if (target && !column.has(target)) {
        column.set(target, column.get(gate)! + 1);
        queue.push(target);
      }
    }
  }
  for (const gate of Object.keys(pipeline.gates) as GateId[]) {
    if (!column.has(gate)) column.set(gate, Math.max(...column.values()) + 1);
  }

  const rows = new Map<number, number>();
  const nodes: GraphNode[] = [...column.entries()].map(([id, col]) => {
    const row = rows.get(col) ?? 0;
    rows.set(col, row + 1);
    const status = run?.gates[id]?.status ?? 'pending';
    const current = run?.current_gate === id;
    return { id, x: col * COLUMN_WIDTH, y: row * ROW_HEIGHT, status, current, tone: gateTone(status, current) };
  });

  const merged = new Map<string, GraphEdge>();
  for (const [source, outs] of Object.entries(pipeline.transitions) as [GateId, Record<string, GateId | undefined>][]) {
    for (const [result, target] of Object.entries(outs)) {
      if (!target) continue;
      const id = `${source}->${target}`;
      const existing = merged.get(id);
      if (existing) existing.label = `${existing.label}/${result}`;
      else merged.set(id, { id, source, target, label: result, back: column.get(target)! <= column.get(source)! });
    }
  }
  return { nodes, edges: [...merged.values()] };
}

// ---------- vertical flow (the "Grafo" tab) ----------

export const FLOW_ROW = 150;
export const FLOW_SIDE_X = 380;

export type EdgeState = 'idle' | 'done' | 'live';

export interface FlowNode extends GraphNode {
  side: boolean;
  attempts: number;
}

export interface FlowEdge extends GraphEdge {
  sourceHandle: 'bottom' | 'right-out' | 'left-out';
  targetHandle: 'top' | 'right-in' | 'left-in';
  state: EdgeState;
  // How many times the run went through this edge (from gate.started order).
  count: number;
  // Gates that pause for a person in some modes: 'human' when this run's mode pauses there.
  approval?: 'human' | 'auto';
}

// Consecutive gate.started events give the edges the run really took; a retry of the same gate is not an edge.
export function traversals(events: Pick<OrcEvent, 'type' | 'gate'>[]): Map<string, number> {
  const counts = new Map<string, number>();
  let previous: string | undefined;
  for (const e of events) {
    if (e.type !== 'gate.started' || !e.gate) continue;
    if (previous && previous !== e.gate) {
      const id = `${previous}->${e.gate}`;
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    previous = e.gate;
  }
  return counts;
}

// The main path (the first row of pipelineGraph) runs top to bottom; other gates (fix) sit to its right,
// level with the gates they connect to.
export function flowGraph(
  pipeline: Pipeline,
  run?: Pick<Run, 'gates' | 'current_gate' | 'mode' | 'status'> & { active?: boolean },
  events: Pick<OrcEvent, 'type' | 'gate'>[] = [],
): { nodes: FlowNode[]; edges: FlowEdge[] } {
  const graph = pipelineGraph(pipeline, run);
  const main = graph.nodes.filter((n) => n.y === 0).sort((a, b) => a.x - b.x);
  const index = new Map(main.map((n, i) => [n.id, i]));
  const y = new Map<GateId, number>(main.map((n, i) => [n.id, i * FLOW_ROW]));

  const nodes: FlowNode[] = main.map((n) => ({ ...n, x: 0, y: y.get(n.id)!, side: false, attempts: run?.gates[n.id]?.attempts ?? 0 }));
  for (const n of graph.nodes.filter((g) => g.y !== 0)) {
    const near = graph.edges
      .flatMap((e) => (e.source === n.id ? [e.target] : e.target === n.id ? [e.source] : []))
      .map((g) => y.get(g))
      .filter((v): v is number => v !== undefined);
    const at = near.length ? near.reduce((s, v) => s + v, 0) / near.length : main.length * FLOW_ROW;
    y.set(n.id, at);
    nodes.push({ ...n, x: FLOW_SIDE_X, y: at, side: true, attempts: run?.gates[n.id]?.attempts ?? 0 });
  }

  const taken = traversals(events);
  const started = events.filter((e) => e.type === 'gate.started' && e.gate).map((e) => e.gate!);
  const lastEdge = started.length > 1 ? `${started.at(-2)}->${started.at(-1)}` : undefined;
  const running = run?.active && run.current_gate && run.gates[run.current_gate]?.status === 'running';
  const edges: FlowEdge[] = graph.edges.map((e) => {
    const from = index.get(e.source);
    const to = index.get(e.target);
    const forward = from !== undefined && to !== undefined && to === from + 1;
    const sourceHandle = forward ? 'bottom' : from === undefined ? 'left-out' : 'right-out';
    const targetHandle = forward ? 'top' : to === undefined ? 'left-in' : 'right-in';
    const count = taken.get(e.id) ?? 0;
    const live = !!running && lastEdge === e.id && run?.current_gate === e.target;
    const modes = pipeline.gates[e.source]?.approval_modes ?? [];
    const approval = modes.length && forward ? (run && modes.includes(run.mode) ? 'human' : 'auto') : undefined;
    return {
      ...e,
      sourceHandle,
      targetHandle,
      count,
      state: live ? 'live' : count > 0 ? 'done' : 'idle',
      ...(approval ? { approval } : {}),
    };
  });
  return { nodes, edges };
}

// ---------- compact strip (top of the run page) ----------

export const MINI_COL = 98;
export const MINI_ROW = 58;

type MiniHandle = 'r' | 'l' | 'b-out' | 'b-in' | 't-out' | 't-in';

export interface MiniEdge {
  id: string;
  source: GateId;
  target: GateId;
  sourceHandle: MiniHandle;
  targetHandle: MiniHandle;
  loop: boolean;
  state: EdgeState;
  count: number;
  approval?: 'human' | 'auto';
}

// Left to right like pipelineGraph; side gates (fix) sit under the main row. States come from flowGraph.
export function miniGraph(
  pipeline: Pipeline,
  run?: Pick<Run, 'gates' | 'current_gate' | 'mode' | 'status'> & { active?: boolean },
  events: Pick<OrcEvent, 'type' | 'gate'>[] = [],
): { nodes: (GraphNode & { attempts: number })[]; edges: MiniEdge[]; done: number; total: number } {
  const graph = pipelineGraph(pipeline, run);
  const flow = new Map(flowGraph(pipeline, run, events).edges.map((e) => [e.id, e]));
  const nodes = graph.nodes.map((n) => ({
    ...n,
    x: (n.x / COLUMN_WIDTH) * MINI_COL,
    y: n.y ? MINI_ROW : 0,
    attempts: run?.gates[n.id]?.attempts ?? 0,
  }));
  const at = new Map(nodes.map((n) => [n.id, n]));
  const edges: MiniEdge[] = graph.edges.map((e) => {
    const s = at.get(e.source)!;
    const t = at.get(e.target)!;
    const next = s.y === t.y && t.x === s.x + MINI_COL;
    const [sourceHandle, targetHandle]: [MiniHandle, MiniHandle] = next
      ? ['r', 'l']
      : s.y < t.y
        ? ['b-out', 't-in']
        : s.y > t.y
          ? ['t-out', 'b-in']
          : ['b-out', 'b-in'];
    const f = flow.get(e.id);
    return {
      id: e.id,
      source: e.source,
      target: e.target,
      sourceHandle,
      targetHandle,
      loop: !next,
      state: f?.state ?? 'idle',
      count: f?.count ?? 0,
      ...(f?.approval ? { approval: f.approval } : {}),
    };
  });
  // Side gates count only once they ran: a clean run never needs fix.
  const counted = nodes.filter((n) => n.y === 0 || run?.gates[n.id]);
  const done = counted.filter((n) => ['succeeded', 'skipped'].includes(run?.gates[n.id]?.status ?? '')).length;
  return { nodes, edges, done, total: counted.length };
}
