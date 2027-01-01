import { useEffect, useState } from 'react';
import type { OrcEvent } from '../../../src/config/schemas.js';
import { api, subscribeEvents } from '../api';
import { Badge } from '../components';
import { usePolling } from '../hooks';
import { mergeEvents } from '../lib/events';
import { STATUS_LABEL, money, runEnded, runTone } from '../lib/format';
import { RunFlow } from './RunFlow';

const LAST_EVENTS_MS = 2000;

// The run a confirmed change became, followed from the conversation: where it is in the pipeline, live.
export function StartedRun({ id }: { id: string }) {
  const [following, setFollowing] = useState(true);
  const { data } = usePolling(() => api.run(id), following ? 2000 : 0, [id]);
  const pipelineId = data?.run.pipeline.split('@')[0];
  const { data: pipeline } = usePolling(() => (pipelineId ? api.pipeline(pipelineId) : Promise.resolve(undefined)), 0, [pipelineId]);
  const [events, setEvents] = useState<OrcEvent[]>([]);
  useEffect(() => (following ? subscribeEvents(id, (event) => setEvents((current) => mergeEvents(current, [event]))) : undefined), [id, following]);
  // The browser allows six open streams to the panel, and a conversation may have more runs than that.
  const ended = !!data && runEnded(data.run.status);
  useEffect(() => {
    if (!ended) return;
    const timer = setTimeout(() => setFollowing(false), LAST_EVENTS_MS);
    return () => clearTimeout(timer);
  }, [ended]);

  if (!data || !pipeline) return null;
  const { run } = data;
  return (
    <div className="mt-3 space-y-2">
      <RunFlow pipeline={pipeline} run={run} events={events} />
      <p className="flex items-center gap-2 text-[12px] text-fg-muted">
        <Badge tone={runTone(run.status)}>{STATUS_LABEL[run.status]}</Badge>
        <span className="font-mono">{money(run.budget.spent_usd)}</span>
      </p>
    </div>
  );
}
