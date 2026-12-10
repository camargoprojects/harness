import type { GateId, Run } from '../../../src/config/schemas.js';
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
