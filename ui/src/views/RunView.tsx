import { useEffect, useState } from 'react';
import type { OrcEvent } from '../../../src/config/schemas.js';
import { api, subscribeEvents } from '../api';
import { Badge, Card, ErrorNote, Link } from '../components';
import { usePolling } from '../hooks';
import { describeEvent, mergeEvents } from '../lib/events';
import { STATUS_LABEL, runTone, usd } from '../lib/format';
import { gatePath } from '../lib/route';
import { PipelineGraph } from './PipelineGraph';
import { RunActions } from './RunActions';

export function useRunEvents(id: string): OrcEvent[] {
  const [events, setEvents] = useState<OrcEvent[]>([]);
  useEffect(() => {
    setEvents([]);
    return subscribeEvents(id, (event) => setEvents((current) => mergeEvents(current, [event])));
  }, [id]);
  return events;
}

export function RunView({ id }: { id: string }) {
  const { data, error, reload } = usePolling(() => api.run(id), 2000, [id]);
  const pipelineId = data?.run.pipeline.split('@')[0];
  const { data: pipeline } = usePolling(() => (pipelineId ? api.pipeline(pipelineId) : Promise.resolve(undefined)), 0, [pipelineId]);
  const events = useRunEvents(id);
  if (error && !data) return <ErrorNote message={error} />;
  if (!data) return <p className="text-sm text-zinc-500">Carregando...</p>;
  const { run, prompt, artifacts } = data;

  return (
    <div className="space-y-4">
      <Card>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <h1 className="text-lg font-semibold">
              Run <span className="font-mono">{run.run_id}</span> <Badge tone={runTone(run.status)}>{STATUS_LABEL[run.status]}</Badge>
            </h1>
            <p className="max-w-3xl text-sm text-zinc-700">{prompt}</p>
            <p className="text-xs text-zinc-500">
              {run.pipeline} · {run.flavor} · branch <span className="font-mono">{run.branch}</span> · {run.repo}
            </p>
            <p className="text-xs text-zinc-500">
              modo <b>{run.mode}</b>
              {run.mode_reason ? ` (${run.mode_reason})` : ''}
              {run.review_depth ? ` · review ${run.review_depth.depth} (${run.review_depth.reason})` : ''}
            </p>
            {run.error && <p className="text-sm text-rose-700">Erro: {run.error}</p>}
          </div>
          <div className="text-right">
            <p className="font-mono text-lg">{usd(run.budget.spent_usd)}</p>
            <p className="text-xs text-zinc-500">de {usd(run.budget.limit_usd, 2)} · fix {run.loop.fix_iterations}/{run.loop.max}</p>
          </div>
        </div>
        <div className="mt-3">
          <RunActions run={run} onDone={() => void reload()} />
        </div>
      </Card>

      {pipeline && (
        <Card title="Pipeline (clique num gate)">
          <PipelineGraph pipeline={pipeline} run={run} />
        </Card>
      )}

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="lg:col-span-2">
          <Card title={`Timeline (${events.length} eventos)`}>
            <ol className="max-h-[28rem] space-y-1 overflow-auto font-mono text-xs">
              {events.map((e) => (
                <li key={e.seq} className="flex gap-2">
                  <span className="text-zinc-400">{e.at.slice(11, 19)}</span>
                  <span className="w-16 shrink-0 text-zinc-500">{e.gate ?? ''}</span>
                  <span className="break-all">{describeEvent(e, run.worktree)}</span>
                </li>
              ))}
            </ol>
          </Card>
        </div>
        <Card title="Gates e artefatos">
          <ul className="space-y-1 text-sm">
            {Object.entries(run.gates).map(([gate, state]) => (
              <li key={gate} className="flex justify-between gap-2">
                <Link to={gatePath(run.run_id, gate)}>{gate}</Link>
                <span className="text-zinc-500">
                  {state?.status} · {usd(state?.cost_usd)}
                </span>
              </li>
            ))}
          </ul>
          <p className="mt-3 text-xs text-zinc-500">{artifacts.join(' · ')}</p>
        </Card>
      </div>
    </div>
  );
}
