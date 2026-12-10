import { MarkerType, Position, ReactFlow, type Edge, type Node } from '@xyflow/react';
import type { Run } from '../../../src/config/schemas.js';
import type { Pipeline } from '../../../src/maestro/pipeline.js';
import { navigate } from '../hooks';
import { TONE_CLASS } from '../lib/format';
import { pipelineGraph } from '../lib/graph';
import { gatePath } from '../lib/route';

export function PipelineGraph({ pipeline, run }: { pipeline: Pipeline; run: Run }) {
  const graph = pipelineGraph(pipeline, run);
  const nodes: Node[] = graph.nodes.map((n) => ({
    id: n.id,
    position: { x: n.x, y: n.y },
    data: { label: `${n.id}\n${n.current ? 'atual' : n.status}` },
    sourcePosition: Position.Right,
    targetPosition: Position.Left,
    className: `!w-32 whitespace-pre-line !rounded-md !border-2 !text-xs ${TONE_CLASS[n.tone]} ${n.current ? 'ring-2 ring-sky-300' : ''}`,
  }));
  const edges: Edge[] = graph.edges.map((e) => ({
    id: e.id,
    source: e.source,
    target: e.target,
    label: e.label,
    type: e.back ? 'smoothstep' : 'default',
    animated: run.current_gate === e.target && e.back,
    markerEnd: { type: MarkerType.ArrowClosed },
  }));
  return (
    <div className="h-72 rounded-md border border-zinc-200 bg-zinc-50">
      <ReactFlow
        nodes={nodes}
        edges={edges}
        fitView
        forceColorMode="light"
        nodesDraggable={false}
        nodesConnectable={false}
        onNodeClick={(_e, node) => navigate(gatePath(run.run_id, node.id))}
        proOptions={{ hideAttribution: true }}
      />
    </div>
  );
}
