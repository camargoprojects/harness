import { useEffect, useRef, useState } from 'react';
import { Handle, MarkerType, Position, ReactFlow, type Edge, type Node, type NodeProps, type ReactFlowInstance } from '@xyflow/react';
import type { OrcEvent } from '../../../src/config/schemas.js';
import type { Pipeline } from '../../../src/maestro/pipeline.js';
import type { RunView } from '../api';
import { navigate, useTheme } from '../hooks';
import { miniGraph, type MiniEdge } from '../lib/graph';
import { gatePath } from '../lib/route';
import { GRAPH_COLORS } from './GraphPanel';

interface PillData extends Record<string, unknown> {
  label: string;
  status: string;
  current: boolean;
  running: boolean;
  attempts: number;
}

function Pill({ data }: NodeProps<Node<PillData>>) {
  const { status, running, attempts, label } = data;
  const title = `${label}${attempts > 1 ? ` · ${attempts} execuções` : ''}${status === 'skipped' ? ' · pulado' : ''}`;
  const icon =
    status === 'succeeded' ? (
      <span className="flex size-4 items-center justify-center rounded bg-good-soft text-[10px] text-good">✓</span>
    ) : status === 'failed' ? (
      <span className="flex size-4 items-center justify-center rounded bg-bad-soft text-[10px] text-bad">✕</span>
    ) : status === 'skipped' ? (
      <span className="flex size-4 items-center justify-center rounded border border-line-strong text-[10px] text-fg-subtle">–</span>
    ) : running ? (
      <span className="flex size-4 items-center justify-center rounded bg-accent-soft text-[9px] text-accent">●</span>
    ) : (
      <span className="size-4 rounded border border-line-strong" />
    );
  const border = running ? 'border-accent' : status === 'failed' ? 'border-bad/50' : 'border-line';
  return (
    <div title={title} className={`flex h-8 w-[82px] cursor-pointer items-center gap-1 rounded-lg border bg-surface px-1.5 text-[12px] ${border} ${status === 'pending' || status === 'skipped' ? 'opacity-60' : ''}`}>
      <Handle type="target" position={Position.Left} id="l" />
      <Handle type="source" position={Position.Right} id="r" />
      <Handle type="source" position={Position.Bottom} id="b-out" style={{ left: '35%' }} />
      <Handle type="target" position={Position.Bottom} id="b-in" style={{ left: '65%' }} />
      <Handle type="source" position={Position.Top} id="t-out" style={{ left: '35%' }} />
      <Handle type="target" position={Position.Top} id="t-in" style={{ left: '65%' }} />
      {icon}
      <span className="truncate font-medium text-fg">{label}</span>
    </div>
  );
}

const nodeTypes = { pill: Pill };
// The size of a Pill (h-8, w-[82px]). Every update builds the nodes again, and without it React Flow drops what it
// measured and hides them until it measures once more, which it sometimes never does.
const PILL = { width: 82, height: 32 };
const FIT = { padding: 0.04, maxZoom: 1 };

function toEdge(e: MiniEdge, colors: (typeof GRAPH_COLORS)['dark'], animate: boolean): Edge {
  const color = e.state === 'live' ? colors.live : e.state === 'done' ? (e.loop ? colors.loop : colors.done) : colors.idle;
  return {
    id: e.id,
    source: e.source,
    target: e.target,
    sourceHandle: e.sourceHandle,
    targetHandle: e.targetHandle,
    type: e.loop ? 'smoothstep' : 'straight',
    animated: animate && e.state === 'live',
    // Loops the run never took stay out of the strip; the Grafo tab shows them.
    hidden: e.loop && e.state === 'idle',
    style: { stroke: color, strokeWidth: 1.5, ...(e.loop || e.approval === 'human' ? { strokeDasharray: '5 4' } : {}) },
    markerEnd: { type: MarkerType.ArrowClosed, color, width: 14, height: 14 },
    ...(e.loop ? { pathOptions: { borderRadius: 10, offset: 14 } } : {}),
  };
}

// The run at a glance, left to right; the full picture is in the Grafo tab, which onOpen shows where there is one.
export function RunFlow({ pipeline, run, events, onOpen }: { pipeline: Pipeline; run: RunView; events: OrcEvent[]; onOpen?: () => void }) {
  const theme = useTheme();
  const box = useRef<HTMLDivElement>(null);
  const [flow, setFlow] = useState<ReactFlowInstance<Node<PillData>>>();
  // React Flow fits once; the strip gets narrower when a document opens beside it.
  useEffect(() => {
    if (!flow || !box.current) return;
    const observer = new ResizeObserver(() => void flow.fitView(FIT));
    observer.observe(box.current);
    return () => observer.disconnect();
  }, [flow]);
  const { nodes, edges, done, total } = miniGraph(pipeline, run, events);
  const sideRan = nodes.some((n) => n.y > 0 && run.gates[n.id]);
  const rfNodes: Node<PillData>[] = nodes
    .filter((n) => n.y === 0 || run.gates[n.id])
    .map((n) => ({
      id: n.id,
      type: 'pill',
      position: { x: n.x, y: n.y },
      measured: PILL,
      data: {
        label: n.id,
        status: run.gates[n.id]?.status ?? 'pending',
        current: n.current,
        running: !!run.active && n.current,
        attempts: n.attempts,
      },
    }));
  const shown = new Set(rfNodes.map((n) => n.id));
  const pct = total ? Math.round((done / total) * 100) : 0;
  return (
    <div className="rounded-xl border border-line bg-panel">
      <div className="flex items-center gap-3 px-3 pt-2.5 text-[12px] text-fg-muted">
        <span>
          {done}/{total} gates concluídos
        </span>
        <div className="h-1 w-28 rounded-full bg-raised">
          <div className="h-1 rounded-full bg-gradient-to-r from-good to-accent" style={{ width: `${pct}%` }} />
        </div>
        {onOpen && (
          <button onClick={onOpen} className="ml-auto text-fg-muted hover:text-fg">
            ↗ Abrir grafo
          </button>
        )}
      </div>
      <div ref={box} className={`mx-3 ${sideRan ? 'h-[108px]' : 'h-[52px]'}`}>
        <ReactFlow
          nodes={rfNodes}
          edges={edges.filter((e) => shown.has(e.source) && shown.has(e.target)).map((e) => toEdge(e, GRAPH_COLORS[theme], true))}
          nodeTypes={nodeTypes}
          forceColorMode={theme}
          fitView
          fitViewOptions={FIT}
          onInit={setFlow}
          nodesDraggable={false}
          nodesConnectable={false}
          elementsSelectable={false}
          panOnDrag={false}
          zoomOnScroll={false}
          zoomOnPinch={false}
          zoomOnDoubleClick={false}
          preventScrolling={false}
          onNodeClick={(_e, node) => navigate(gatePath(run.run_id, node.id))}
          proOptions={{ hideAttribution: true }}
        />
      </div>
    </div>
  );
}
