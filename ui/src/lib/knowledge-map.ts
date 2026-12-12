import type { KnowledgeEdge } from '../../../src/config/schemas.js';
import type { CatalogBase, KnowledgeCatalog } from '../../../src/knowledge/knowledge.js';

// Mirrors MAX_KNOWLEDGE_TOKENS in src/knowledge/knowledge.ts; the panel may import only types from src/.
export const MAX_KNOWLEDGE_TOKENS = 3000;

type Gate = KnowledgeEdge['gate'];
export const MAP_GATES: Gate[] = ['plan', 'execute', 'review'];

export const RUN_X = 20;
export const GATE_X = 250;
export const GATE_Y: Record<Gate, number> = { plan: 150, execute: 330, review: 490 };
export const BASE_X = 600;
export const BASE_HEIGHT = 60;
export const BASE_GAP = 20;
export const BASE_TOP = 60;
export const TRAY_Y = 650;
export const TRAY_X = 20;
export const TRAY_STEP = 200;

export type BaseOrigin = 'default' | 'changed' | 'added' | 'off';

export interface StageLoad {
  gate: Gate;
  tokens: number;
  cap: number;
  over: boolean;
}

export interface MapNode {
  id: string;
  x: number;
  y: number;
}

export interface MapLayout {
  run: MapNode;
  gates: MapNode[];
  bases: MapNode[];
  tray: MapNode[];
}

const sameLink = (a: KnowledgeEdge, b: KnowledgeEdge) => a.base === b.base && a.gate === b.gate;
const keyOf = (e: KnowledgeEdge) => `${e.base}\u0000${e.gate}`;

export function defaultEdges(catalog: KnowledgeCatalog): KnowledgeEdge[] {
  return catalog.bases
    .filter((b) => b.default)
    .flatMap((b) => b.gates.map((gate) => ({ base: b.id, gate })));
}

export function toggleEdge(edges: KnowledgeEdge[], edge: KnowledgeEdge): KnowledgeEdge[] {
  if (edges.some((e) => sameLink(e, edge))) return edges.filter((e) => !sameLink(e, edge));
  return [...edges, { base: edge.base, gate: edge.gate }];
}

export function trayBases(catalog: KnowledgeCatalog, edges: KnowledgeEdge[]): CatalogBase[] {
  return catalog.bases.filter((b) => !edges.some((e) => e.base === b.id));
}

export function baseOrigin(catalog: KnowledgeCatalog, edges: KnowledgeEdge[], baseId: string): BaseOrigin {
  const linked = new Set(edges.filter((e) => e.base === baseId).map((e) => e.gate));
  if (linked.size === 0) return 'off';
  const base = catalog.bases.find((b) => b.id === baseId);
  if (!base || !base.default) return 'added';
  const same = linked.size === base.gates.length && base.gates.every((g) => linked.has(g));
  return same ? 'default' : 'changed';
}

export function stageLoad(catalog: KnowledgeCatalog, edges: KnowledgeEdge[]): StageLoad[] {
  return MAP_GATES.map((gate) => {
    const linked = new Set(edges.filter((e) => e.gate === gate).map((e) => e.base));
    const tokens = catalog.bases.filter((b) => linked.has(b.id)).reduce((sum, b) => sum + b.tokens, 0);
    return { gate, tokens, cap: MAX_KNOWLEDGE_TOKENS, over: tokens > MAX_KNOWLEDGE_TOKENS };
  });
}

export function requestKnowledge(catalog: KnowledgeCatalog, edges: KnowledgeEdge[]): KnowledgeEdge[] | undefined {
  const current = new Set(edges.map(keyOf));
  const defaults = new Set(defaultEdges(catalog).map(keyOf));
  if (current.size === defaults.size && [...current].every((k) => defaults.has(k))) return undefined;
  const unique = [...new Map(edges.map((e) => [keyOf(e), { base: e.base, gate: e.gate }])).values()];
  return unique.sort((a, b) => (a.base < b.base ? -1 : a.base > b.base ? 1 : MAP_GATES.indexOf(a.gate) - MAP_GATES.indexOf(b.gate)));
}

export function mapLayout(catalog: KnowledgeCatalog, edges: KnowledgeEdge[]): MapLayout {
  const gates = MAP_GATES.map((g) => ({ id: g, x: GATE_X, y: GATE_Y[g] }));
  const averageGate = (base: CatalogBase) => {
    const linked = [...new Set(edges.filter((e) => e.base === base.id).map((e) => e.gate))];
    return linked.reduce((sum, g) => sum + MAP_GATES.indexOf(g), 0) / linked.length;
  };
  const linkedBases = catalog.bases
    .filter((b) => edges.some((e) => e.base === b.id))
    .map((b) => ({ base: b, average: averageGate(b) }))
    .sort((a, b) => a.average - b.average || (a.base.id < b.base.id ? -1 : a.base.id > b.base.id ? 1 : 0));
  return {
    run: { id: 'run', x: RUN_X, y: GATE_Y.execute },
    gates,
    bases: linkedBases.map(({ base }, i) => ({ id: base.id, x: BASE_X, y: BASE_TOP + i * (BASE_HEIGHT + BASE_GAP) })),
    tray: trayBases(catalog, edges).map((b, i) => ({ id: b.id, x: TRAY_X + i * TRAY_STEP, y: TRAY_Y })),
  };
}
