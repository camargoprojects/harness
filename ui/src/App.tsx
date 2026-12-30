import { useState, type ReactNode } from 'react';
import { api, type RunListItem } from './api';
import { Dot, Link, Logo } from './components';
import { setTheme, usePath, usePolling, useTheme } from './hooks';
import { checkSummary } from './lib/environment';
import type { ConversationSummary } from '../../src/server/conversations.js';
import { conversationStatus } from './lib/cockpit';
import { STATUS_LABEL, money, runTone, splitRuns, waitingLabel } from './lib/format';
import { conversationPath, parseRoute, runPath, type Route } from './lib/route';
import { ApprovalsView } from './views/ApprovalsView';
import { ConversationView } from './views/ConversationView';
import { CostsView } from './views/CostsView';
import { EnvironmentView } from './views/EnvironmentView';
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

function SectionTitle({ children, count }: { children: ReactNode; count?: number }) {
  return (
    <div className="flex items-center gap-2 px-2 pt-3 pb-1.5 text-[11px] font-semibold tracking-wider text-fg-subtle uppercase">
      {children}
      {count !== undefined && <span className="rounded-full bg-warn px-1.5 text-[11px] font-semibold tracking-normal text-canvas">{count}</span>}
    </div>
  );
}

function RunItem({ run: r, selected, waiting = false }: { run: RunListItem; selected: boolean; waiting?: boolean }) {
  const frame = selected ? 'border-line bg-surface' : waiting ? 'border-warn/30 bg-warn-soft/40 hover:bg-warn-soft/70' : 'border-transparent hover:bg-surface/60';
  return (
    <Link to={runPath(r.run_id)} title={r.prompt ?? ''} className={`block rounded-lg border px-2.5 py-2 ${frame}`}>
      <div className="flex items-center gap-2">
        <Dot tone={runTone(r.status)} pulse={r.active} />
        <span className={`min-w-0 flex-1 truncate ${selected ? 'font-semibold text-fg' : 'text-fg'}`}>{runTitle(r)}</span>
        <span className="font-mono text-[11px] text-fg-muted">{money(r.budget.spent_usd)}</span>
      </div>
      <div className="mt-0.5 pl-4 text-[12px] text-fg-subtle">
        {r.run_id} · {waiting ? <span className="font-medium text-warn">{waitingLabel(r)}</span> : STATUS_LABEL[r.status]}
        {r.loop.fix_iterations > 0 ? ` · fix ${r.loop.fix_iterations}/${r.loop.max}` : ''}
      </div>
    </Link>
  );
}

const CONVERSATIONS_SHOWN = 6;

function ConversationItem({ conversation: c, selected }: { conversation: ConversationSummary; selected: boolean }) {
  const { tone, label } = conversationStatus(c);
  return (
    <Link
      to={conversationPath(c.id)}
      title={`${c.title} (${label})`}
      className={`flex items-center gap-2 rounded-lg border px-2.5 py-1.5 ${selected ? 'border-line bg-surface' : 'border-transparent hover:bg-surface/60'}`}
    >
      {c.status !== 'done' && <Dot tone={tone} pulse={c.active} />}
      <span className={`min-w-0 flex-1 truncate text-fg ${selected ? 'font-semibold' : ''}`}>{c.title}</span>
      <span className="font-mono text-[11px] text-fg-muted">{money(c.cost_usd)}</span>
    </Link>
  );
}

function Conversations({ selected }: { selected: string | undefined }) {
  const { data } = usePolling(api.conversations, 3000, []);
  const [all, setAll] = useState(false);
  if (!data?.length) return null;
  const shown = all ? data : data.slice(0, CONVERSATIONS_SHOWN);
  return (
    <>
      <SectionTitle>Conversas</SectionTitle>
      {shown.map((c) => (
        <ConversationItem key={c.id} conversation={c} selected={c.id === selected} />
      ))}
      {data.length > CONVERSATIONS_SHOWN && (
        <button onClick={() => setAll(!all)} className="px-2.5 py-1 text-[12px] text-fg-subtle hover:text-fg">
          {all ? 'mostrar menos' : `mais ${data.length - CONVERSATIONS_SHOWN}`}
        </button>
      )}
    </>
  );
}

function Sidebar({ route }: { route: Route }) {
  const { data: runs } = usePolling(api.runs, 3000, []);
  const { data: costs } = usePolling(api.costs, 15000, []);
  const { data: lessons } = usePolling(api.lessons, 15000, []);
  const candidates = lessons?.filter((l) => l.meta.status === 'candidate').length ?? 0;
  // The server keeps the checks for minutes, so this poll does not rerun gh or gitleaks.
  const { data: doctor } = usePolling(() => api.doctor(), 300_000, []);
  const missing = doctor ? checkSummary(doctor.checks).missing : 0;
  const theme = useTheme();
  const { waiting, rest } = splitRuns(runs ?? []);
  const selected = route.view === 'run' || route.view === 'gate' ? route.id : undefined;
  return (
    <aside className="flex w-64 shrink-0 flex-col border-r border-line bg-panel">
      <div className="flex h-13 items-center gap-2.5 border-b border-line px-4">
        <Logo size={22} />
        <span className="text-sm font-semibold">orchestrator</span>
      </div>
      <div className="space-y-1 p-3">
        <Link to="/" className="mb-2 flex h-8 items-center justify-center rounded-lg bg-fg text-[13px] font-medium text-canvas hover:opacity-90">
          Novo pedido
        </Link>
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
        <NavItem to="/environment" active={route.view === 'environment'}>
          Ambiente
          {missing > 0 && (
            <span title="ferramentas faltando nesta máquina" className="flex items-center gap-1.5 text-[11px] text-warn">
              <Dot tone="waiting" />
              {missing === 1 ? '1 pendência' : `${missing} pendências`}
            </span>
          )}
        </NavItem>
      </div>
      <nav className="flex-1 space-y-0.5 overflow-y-auto px-2 pb-2">
        {waiting.length > 0 && (
          <>
            <SectionTitle count={waiting.length}>Precisa de você</SectionTitle>
            {waiting.map((r) => (
              <RunItem key={r.run_id} run={r} selected={r.run_id === selected} waiting />
            ))}
          </>
        )}
        <Conversations selected={route.view === 'conversation' ? route.id : undefined} />
        <SectionTitle>Runs</SectionTitle>
        {runs?.length === 0 && <p className="px-2 text-[12px] text-fg-subtle">Nenhum run ainda.</p>}
        {rest.map((r) => (
          <RunItem key={r.run_id} run={r} selected={r.run_id === selected} />
        ))}
      </nav>
      <div className="flex items-center gap-2 border-t border-line px-4 py-3 text-[12px] text-fg-muted">
        {costs && (
          <span>
            Mês: <b className="font-semibold text-fg">{money(costs.month_usd, 2)}</b>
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
        {route.view === 'conversation' && <ConversationView key={route.id} id={route.id} />}
        {route.view === 'run' && <RunView key={route.id} id={route.id} />}
        {route.view === 'gate' && <GateView id={route.id} gate={route.gate} />}
        {route.view === 'approvals' && <ApprovalsView />}
        {route.view === 'costs' && <CostsView />}
        {route.view === 'memory' && <MemoryView />}
        {route.view === 'environment' && <EnvironmentView />}
        {route.view === 'not_found' && <p className="p-6 text-fg-subtle">Página não encontrada.</p>}
      </main>
    </div>
  );
}
