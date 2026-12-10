import { api } from './api';
import { Link } from './components';
import { usePath, usePolling } from './hooks';
import { needsYou } from './lib/format';
import { parseRoute } from './lib/route';
import { ApprovalsView } from './views/ApprovalsView';
import { CostsView } from './views/CostsView';
import { GateView } from './views/GateView';
import { RunView } from './views/RunView';
import { RunsView } from './views/RunsView';

function Nav() {
  const { data: runs } = usePolling(api.runs, 5000, []);
  const waiting = runs?.filter(needsYou).length ?? 0;
  return (
    <nav className="flex items-center gap-6 border-b border-zinc-200 bg-white px-6 py-3">
      <Link to="/" className="font-semibold !text-zinc-900">
        Orchestrator
      </Link>
      <Link to="/">Runs</Link>
      <Link to="/approvals">
        Aprovações{waiting ? <span className="ml-1 rounded-full bg-amber-500 px-2 text-xs text-white">{waiting}</span> : null}
      </Link>
      <Link to="/costs">Custos</Link>
    </nav>
  );
}

export function App() {
  const route = parseRoute(usePath());
  return (
    <div className="min-h-screen">
      <Nav />
      <main className="mx-auto max-w-7xl p-6">
        {route.view === 'runs' && <RunsView />}
        {route.view === 'run' && <RunView id={route.id} />}
        {route.view === 'gate' && <GateView id={route.id} gate={route.gate} />}
        {route.view === 'approvals' && <ApprovalsView />}
        {route.view === 'costs' && <CostsView />}
        {route.view === 'not_found' && <p className="text-sm text-zinc-500">Página não encontrada.</p>}
      </main>
    </div>
  );
}
