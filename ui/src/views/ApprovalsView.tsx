import { api } from '../api';
import { Card, ErrorNote, Link } from '../components';
import { usePolling } from '../hooks';
import { money, needsYou } from '../lib/format';
import { runPath } from '../lib/route';
import { RunActions } from './RunActions';

export function ApprovalsView() {
  const { data: runs, error, reload } = usePolling(api.runs, 3000, []);
  const waiting = runs?.filter(needsYou) ?? [];
  return (
    <div className="h-full overflow-y-auto">
    <div className="mx-auto max-w-3xl space-y-4 px-6 py-8">
      <h1 className="text-lg font-semibold">Aprovações</h1>
      <ErrorNote message={error} />
      {runs && waiting.length === 0 && <p className="text-sm text-fg-muted">Nada esperando por você.</p>}
      {waiting.map((r) => (
        <Card
          key={r.run_id}
          title={r.status === 'awaiting_approval' ? `Aprovar ${r.current_gate ?? ''}` : `Escalado em ${r.current_gate ?? ''}`}
          actions={<Link to={runPath(r.run_id)}>Run {r.run_id}</Link>}
        >
          <p className="mb-2 text-sm text-fg">{r.prompt}</p>
          <p className="mb-3 text-xs text-fg-muted">
            {r.pipeline} · modo {r.mode} · {money(r.budget.spent_usd)} · fix {r.loop.fix_iterations}/{r.loop.max}
          </p>
          <RunActions run={r} onDone={() => void reload()} />
        </Card>
      ))}
    </div>
    </div>
  );
}
