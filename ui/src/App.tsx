import type { ReactNode } from 'react';
import { api, type RunListItem } from './api';
import { Dot, Link } from './components';
import { setTheme, usePath, usePolling, useTheme } from './hooks';
import { STATUS_LABEL, money, needsYou, runTone } from './lib/format';
import { parseRoute, runPath, type Route } from './lib/route';
import { ApprovalsView } from './views/ApprovalsView';
import { CostsView } from './views/CostsView';
import { GateView } from './views/GateView';
import { MemoryView } from './views/MemoryView';
import { RunView } from './views/RunView';
import { RunsView } from './views/RunsView';

const runTitle = (r: RunListItem) => r.task ?? r.prompt?.split('\n')[0] ?? r.pipeline.split('@')[0] ?? r.run_id;

function NavItem({ to, active, children }: { to: string; active: boolean; children: ReactNode }) {
  return (
    <Link
      to={to}
      className={`flex items-center justify-between rounded-lg px-2.5 py-1.5 text-[13px] ${active ? 'bg-surface text-fg' : 'text-fg-muted hover:bg-surface hover:text-fg'}`}
    >
      {children}
    </Link>
  );
}

function Sidebar({ route }: { route: Route }) {
  const { data: runs } = usePolling(api.runs, 3000, []);
  const { data: costs } = usePolling(api.costs, 15000, []);
  const { data: lessons } = usePolling(api.lessons, 15000, []);
  const candidates = lessons?.filter((l) => l.meta.status === 'candidate').length ?? 0;
  const theme = useTheme();
  const waiting = runs?.filter(needsYou).length ?? 0;
  const selected = route.view === 'run' || route.view === 'gate' ? route.id : undefined;
  return (
    <aside className="flex w-64 shrink-0 flex-col border-r border-line bg-panel">
      <div className="flex h-13 items-center gap-2.5 border-b border-line px-4">
        <span className="flex size-6 items-center justify-center rounded-md bg-accent-strong text-xs font-bold text-white">o</span>
        <span className="text-sm font-semibold">orchestrator</span>
      </div>
      <div className="space-y-1 p-3">
        <Link to="/" className="mb-2 flex h-8 items-center justify-center rounded-lg bg-fg text-[13px] font-medium text-canvas hover:opacity-90">
          Novo pedido
        </Link>
        <NavItem to="/approvals" active={route.view === 'approvals'}>
          Aprovações
          {waiting > 0 && <span className="rounded-full bg-warn px-1.5 text-[11px] font-semibold text-canvas">{waiting}</span>}
        </NavItem>
        <NavItem to="/costs" active={route.view === 'costs'}>
          Custos
        </NavItem>
        <NavItem to="/memory" active={route.view === 'memory'}>
          Memória
          {candidates > 0 && (
            <span title="lições esperando aprovação" className="rounded-full bg-accent-strong px-1.5 text-[11px] font-semibold text-white">
              {candidates}
            </span>
          )}
        </NavItem>
      </div>
      <div className="px-4 pt-2 pb-1.5 text-[11px] font-semibold tracking-wider text-fg-subtle uppercase">Runs</div>
      <nav className="flex-1 space-y-0.5 overflow-y-auto px-2 pb-2">
        {runs?.length === 0 && <p className="px-2 text-[12px] text-fg-subtle">Nenhum run ainda.</p>}
        {runs?.map((r) => (
          <Link
            key={r.run_id}
            to={runPath(r.run_id)}
            title={r.prompt ?? ''}
            className={`block rounded-lg border px-2.5 py-2 ${r.run_id === selected ? 'border-line bg-surface' : 'border-transparent hover:bg-surface/60'}`}
          >
            <div className="flex items-center gap-2">
              <Dot tone={runTone(r.status)} pulse={r.active} />
              <span className={`min-w-0 flex-1 truncate ${r.run_id === selected ? 'font-semibold text-fg' : 'text-fg'}`}>{runTitle(r)}</span>
              <span className="font-mono text-[11px] text-fg-muted">{money(r.budget.spent_usd)}</span>
            </div>
            <div className="mt-0.5 pl-4 text-[12px] text-fg-subtle">
              {r.run_id} · {STATUS_LABEL[r.status]}
              {r.loop.fix_iterations > 0 ? ` · fix ${r.loop.fix_iterations}/${r.loop.max}` : ''}
            </div>
          </Link>
        ))}
      </nav>
      <div className="flex items-center gap-2 border-t border-line px-4 py-3 text-[12px] text-fg-muted">
        {costs && (
          <span>
            Mês: <b className="font-semibold text-fg">{money(costs.month_usd, 2)}</b> em {costs.runs_this_month} runs
          </span>
        )}
        <button
          onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
          className="ml-auto rounded-md border border-line px-2 py-0.5 text-[11px] hover:text-fg"
          title="Trocar tema"
        >
          {theme === 'dark' ? 'claro' : 'escuro'}
        </button>
      </div>
    </aside>
  );
}

export function App() {
  const route = parseRoute(usePath());
  return (
    <div className="flex h-full">
      <Sidebar route={route} />
      <main className="min-w-0 flex-1 overflow-hidden">
        {route.view === 'runs' && <RunsView />}
        {route.view === 'run' && <RunView key={route.id} id={route.id} />}
        {route.view === 'gate' && <GateView id={route.id} gate={route.gate} />}
        {route.view === 'approvals' && <ApprovalsView />}
        {route.view === 'costs' && <CostsView />}
        {route.view === 'memory' && <MemoryView />}
        {route.view === 'not_found' && <p className="p-6 text-fg-subtle">Página não encontrada.</p>}
      </main>
    </div>
  );
}
