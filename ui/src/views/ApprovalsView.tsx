import { api } from '../api';
import { Card, ErrorNote, Link } from '../components';
import { usePolling } from '../hooks';
import { needsYou, usd } from '../lib/format';
import { runPath } from '../lib/route';
import { RunActions } from './RunActions';

export function ApprovalsView() {
  const { data: runs, error, reload } = usePolling(api.runs, 3000, []);
  const waiting = runs?.filter(needsYou) ?? [];
  return (
    <div className="space-y-4">
      <ErrorNote message={error} />
      {runs && waiting.length === 0 && <p className="text-sm text-zinc-500">Nada esperando por você.</p>}
      {waiting.map((r) => (
        <Card
          key={r.run_id}
          title={r.status === 'awaiting_approval' ? `Aprovar ${r.current_gate ?? ''}` : `Escalado em ${r.current_gate ?? ''}`}
          actions={<Link to={runPath(r.run_id)}>Run {r.run_id}</Link>}
        >
          <p className="mb-2 text-sm text-zinc-700">{r.prompt}</p>
          <p className="mb-3 text-xs text-zinc-500">
            {r.pipeline} · modo {r.mode} · {usd(r.budget.spent_usd)} · fix {r.loop.fix_iterations}/{r.loop.max}
          </p>
          <RunActions run={r} onDone={() => void reload()} />
        </Card>
      ))}
    </div>
  );
}
