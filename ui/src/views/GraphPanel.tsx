import {
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import { useEffect, useRef, useState } from 'react';
import type { OrcEvent } from '../../../src/config/schemas.js';
import type { Pipeline } from '../../../src/maestro/pipeline.js';
import type { RunView } from '../api';
import { navigate, useTheme, type Theme } from '../hooks';
import { RESULT_LABEL, money, shortModel } from '../lib/format';
import { flowGraph, type FlowEdge, type FlowNode } from '../lib/graph';
import { gatePath } from '../lib/route';

// Hex, not CSS variables: React Flow writes these into SVG attributes (markers, dots).
export const GRAPH_COLORS: Record<Theme, { done: string; live: string; loop: string; idle: string; dot: string; label: string }> = {
  dark: { done: '#22c55e', live: '#f97316', loop: '#f59e0b', idle: '#57534e', dot: '#2a2522', label: '#a8a29e' },
  light: { done: '#16a34a', live: '#ea580c', loop: '#d97706', idle: '#a8a29e', dot: '#d6d3d1', label: '#57534e' },
};

const STATUS_TEXT: Record<string, string> = {
  pending: 'pendente',
  running: 'rodando',
  succeeded: 'concluído',
  failed: 'falhou',
  skipped: 'pulado',
};

interface GateData extends Record<string, unknown> {
  node: FlowNode;
  run: RunView;
  cap?: number;
  agent?: string;
  kind: 'llm' | 'deterministic';
}

function StatusIcon({ status, current }: { status: string; current: boolean }) {
  const base = 'flex size-[18px] items-center justify-center rounded-[5px] text-[11px]';
  if (status === 'succeeded') return <span className={`${base} bg-good-soft text-good`}>✓</span>;
  if (status === 'failed') return <span className={`${base} bg-bad-soft text-bad`}>✕</span>;
  if (status === 'running' || current) return <span className={`${base} bg-accent-soft text-accent`}>●</span>;
  return <span className={`${base} border border-line-strong text-fg-subtle`} />;
}

function GateCard({ data }: NodeProps<Node<GateData>>) {
  const { node, run, cap, agent, kind } = data;
  const state = run.gates[node.id];
  const status = state?.status ?? 'pending';
  const running = status === 'running' || (node.current && run.active);
  const capTotal = cap !== undefined ? cap * Math.max(1, node.attempts) : undefined;
  const pct = capTotal ? Math.min(100, Math.round(((state?.cost_usd ?? 0) / capTotal) * 100)) : 0;
  const border = running ? 'border-accent shadow-[0_0_0_3px] shadow-accent/20' : node.current ? 'border-accent/60' : 'border-line';
  return (
    <div className={`w-[260px] cursor-pointer rounded-xl border bg-surface px-3 py-2.5 ${border} ${status === 'pending' ? 'opacity-60' : ''}`}>
      <Handle type="target" position={Position.Top} id="top" />
      <Handle type="source" position={Position.Bottom} id="bottom" />
      <Handle type="target" position={Position.Right} id="right-in" style={{ top: '35%' }} />
      <Handle type="source" position={Position.Right} id="right-out" style={{ top: '65%' }} />
      <Handle type="target" position={Position.Left} id="left-in" style={{ top: '65%' }} />
      <Handle type="source" position={Position.Left} id="left-out" style={{ top: '35%' }} />
      <div className="flex items-center gap-2">
        <StatusIcon status={status} current={node.current} />
        <span className="text-[13px] font-semibold">{node.id}</span>
        <span className={`text-[11px] ${status === 'failed' ? 'text-bad' : running ? 'text-accent' : 'text-fg-subtle'}`}>
          {running ? 'rodando' : (STATUS_TEXT[status] ?? status)}
          {state?.result && status === 'succeeded' ? ` · ${RESULT_LABEL[state.result] ?? state.result}` : ''}
        </span>
        <span className="ml-auto text-[11px] text-fg-subtle">{kind === 'llm' ? 'LLM' : 'código'}</span>
      </div>
      {kind === 'llm' && (
        <div className="mt-2 flex items-center gap-2 text-[11px] text-fg-subtle">
          <div className="h-1 flex-1 rounded-full bg-raised">
            <div className="h-1 rounded-full bg-accent-strong" style={{ width: `${pct}%` }} />
          </div>
          <span className="font-mono text-fg-muted">{money(state?.cost_usd ?? 0)}</span>
          {capTotal !== undefined && <span title="teto por execução × execuções">/ {money(capTotal, 2).replace('US$ ', '')}</span>}
        </div>
      )}
      {(agent || state?.model || node.attempts > 1) && (
        <div className="mt-2 flex flex-wrap gap-1">
          {agent && <span className="rounded-md border border-line bg-raised px-1.5 font-mono text-[11px] text-fg">{agent}</span>}
          {state?.model && <span className="rounded-md border border-line bg-raised px-1.5 font-mono text-[11px] text-fg-muted">{shortModel(state.model)}</span>}
          {node.attempts > 1 && <span className="rounded-md border border-line bg-raised px-1.5 font-mono text-[11px] text-fg-muted">×{node.attempts}</span>}
        </div>
      )}
    </div>
  );
}

const nodeTypes = { gate: GateCard };

function edgeLabel(e: FlowEdge): string | undefined {
  if (e.approval) return e.approval === 'human' ? 'aprovação humana' : 'aprovação automática';
  if (e.sourceHandle === 'bottom') return undefined;
  // A loop the run did not take keeps no label: it only adds noise next to the gates.
  if (e.count === 0) return undefined;
  return `${RESULT_LABEL[e.label] ?? e.label} ×${e.count}`;
}

function toEdge(e: FlowEdge, theme: Theme, animate: boolean): Edge {
  const c = GRAPH_COLORS[theme];
  const loop = e.sourceHandle !== 'bottom';
  const color = e.state === 'live' ? c.live : e.state === 'done' ? (loop ? c.loop : c.done) : c.idle;
  const dashed = loop || e.state === 'idle' || e.approval === 'human';
  const label = edgeLabel(e);
  return {
    id: e.id,
    source: e.source,
    target: e.target,
    sourceHandle: e.sourceHandle,
    targetHandle: e.targetHandle,
    type: loop ? 'smoothstep' : 'straight',
    animated: animate && e.state === 'live',
    style: { stroke: color, strokeWidth: 2, ...(dashed ? { strokeDasharray: '6 5' } : {}) },
    markerEnd: { type: MarkerType.ArrowClosed, color, width: 16, height: 16 },
    ...(label
      ? {
          label,
          labelStyle: { fill: e.approval === 'human' ? c.live : loop && e.count ? c.loop : c.label, fontSize: 11 },
          labelBgPadding: [6, 2] as [number, number],
          labelBgBorderRadius: 999,
        }
      : {}),
    ...(loop ? { pathOptions: { borderRadius: 16, offset: 24 } } : {}),
  };
}

interface Props {
  pipeline: Pipeline;
  run: RunView;
  events: OrcEvent[];
  caps: Partial<Record<string, number>>;
}

function Graph({ pipeline, run, events, caps, live, follow }: Props & { live: boolean; follow: boolean }) {
  const theme = useTheme();
  const flow = useReactFlow();
  const { nodes, edges } = flowGraph(pipeline, run, events);
  const rfNodes: Node<GateData>[] = nodes.map((n) => {
    const def = pipeline.gates[n.id];
    return {
      id: n.id,
      type: 'gate',
      position: { x: n.x, y: n.y },
      data: { node: n, run, kind: def?.kind ?? 'deterministic', ...(def?.agent ? { agent: def.agent } : {}), ...(caps[n.id] !== undefined ? { cap: caps[n.id] } : {}) },
    };
  });
  const current = run.current_gate;
  useEffect(() => {
    if (follow && current) void flow.fitView({ nodes: [{ id: current }], duration: 400, maxZoom: 1, padding: 1.2 });
  }, [follow, current, flow]);
  return (
    <ReactFlow
      nodes={rfNodes}
      edges={edges.map((e) => toEdge(e, theme, live))}
      nodeTypes={nodeTypes}
      forceColorMode={theme}
      fitView
      fitViewOptions={{ padding: 0.15 }}
      minZoom={0.3}
      maxZoom={1.5}
      nodesDraggable={false}
      nodesConnectable={false}
      elementsSelectable={false}
      onNodeClick={(_e, node) => navigate(gatePath(run.run_id, node.id))}
      proOptions={{ hideAttribution: true }}
    >
      <Background variant={BackgroundVariant.Dots} gap={18} size={1} color={GRAPH_COLORS[theme].dot} />
      <Controls showInteractive={false} position="top-right" />
    </ReactFlow>
  );
}

function Legend() {
  const theme = useTheme();
  const c = GRAPH_COLORS[theme];
  const item = (label: string, color: string, dash?: string, animated = false) => (
    <span className="inline-flex items-center gap-1.5">
      <svg width="24" height="6" aria-hidden>
        <line x1="0" y1="3" x2="24" y2="3" stroke={color} strokeWidth="2" strokeDasharray={dash} className={animated ? 'orc-flow' : ''} />
      </svg>
      {label}
    </span>
  );
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 border-t border-line px-4 py-2.5 text-[11px] text-fg-muted">
      {item('ao vivo', c.live, '6 6', true)}
      {item('concluído', c.done)}
      {item('laço review ⇄ fix', c.loop, '4 3')}
      {item('gate humano', c.live, '2 3')}
      {item('não percorrido', c.idle, '6 5')}
    </div>
  );
}

function Toggle({ checked, onChange, children }: { checked: boolean; onChange: (v: boolean) => void; children: string }) {
  return (
    <label className="inline-flex cursor-pointer items-center gap-1.5">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="size-3.5 accent-[var(--accent-strong)]" />
      {children}
    </label>
  );
}

export function GraphPanel(props: Props) {
  const [live, setLive] = useState(true);
  const [follow, setFollow] = useState(false);
  // With "ao vivo" off the graph keeps the state it had when it was turned off.
  const frozen = useRef(props);
  if (live) frozen.current = props;
  const shown = frozen.current;
  const gates = Object.keys(props.pipeline.gates).length;
  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-line px-4 py-2 text-[12px] text-fg-muted">
        <span>
          <b className="font-semibold text-fg">Grafo do run</b> · {gates} gates · pipeline {props.pipeline.id}
        </span>
        <span className="ml-auto flex gap-4">
          <Toggle checked={live} onChange={setLive}>ao vivo</Toggle>
          <Toggle checked={follow} onChange={setFollow}>seguir gate ativo</Toggle>
        </span>
      </div>
      <div className="min-h-0 flex-1 bg-panel">
        <ReactFlowProvider>
          <Graph {...shown} live={live} follow={follow} />
        </ReactFlowProvider>
      </div>
      <Legend />
    </div>
  );
}
