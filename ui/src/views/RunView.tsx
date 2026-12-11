import { useEffect, useState } from 'react';
import type { OrcEvent } from '../../../src/config/schemas.js';
import { api, subscribeEvents, type RunView as RunState } from '../api';
import { Badge, Empty, ErrorNote, Link, Tabs } from '../components';
import { usePolling } from '../hooks';
import { activity, duration, type GateBlock } from '../lib/activity';
import { mergeEvents } from '../lib/events';
import { RESULT_LABEL, STATUS_LABEL, money, runTone, shortModel } from '../lib/format';
import { gatePath } from '../lib/route';
import { ChecksPanel, PlanPanel, ReviewPanel } from './ArtifactPanels';
import { ContextPanel } from './ContextPanel';
import { DiffPanel } from './DiffPanel';
import { GraphPanel } from './GraphPanel';
import { RunFlow } from './RunFlow';
import { RunActions } from './RunActions';

export function useRunEvents(id: string): OrcEvent[] {
  const [events, setEvents] = useState<OrcEvent[]>([]);
  useEffect(() => {
    setEvents([]);
    return subscribeEvents(id, (event) => setEvents((current) => mergeEvents(current, [event])));
  }, [id]);
  return events;
}

const time = (iso: string) => iso.slice(11, 19);
const TOOLS_SHOWN = 6;

function GateEntry({ block, run, onContext }: { block: GateBlock; run: RunState; onContext: (seq: number) => void }) {
  const [open, setOpen] = useState(false);
  const state = run.gates[block.gate as keyof typeof run.gates];
  const running = !block.endedAt;
  const failed = block.status === 'failed';
  const result = block.result ? (RESULT_LABEL[block.result] ?? block.result) : undefined;
  const tools = open ? block.tools : block.tools.slice(0, TOOLS_SHOWN);
  return (
    <div className="flex gap-3">
      <div className="w-16 shrink-0 pt-px font-mono text-[12px] text-fg-subtle">{time(block.startedAt)}</div>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <Link to={gatePath(run.run_id, block.gate)} className="font-semibold text-fg hover:text-accent">
            {block.gate}
            {block.attempt > 1 ? ` ${block.attempt}` : ''}
          </Link>
          <span className="text-[12px] text-fg-subtle">
            {[state?.model && shortModel(state.model), block.costUsd > 0 && money(block.costUsd), block.endedAt && duration(block.startedAt, block.endedAt)]
              .filter(Boolean)
              .join(' · ')}
          </span>
          <span className={`text-[12px] ${running ? 'text-accent' : failed || block.result === 'fail' ? 'text-bad' : 'text-good'}`}>
            {running ? 'rodando...' : failed ? 'falhou' : result}
          </span>
        </div>
        {block.contexts.map((c) => (
          <button key={c.seq} onClick={() => onContext(c.seq)} className="block text-left text-[12px] text-fg-muted hover:text-accent">
            {c.text}
          </button>
        ))}
        {block.notes.map((n) => (
          <p key={n.seq} className={`text-[12px] ${{ neutral: 'text-fg-muted', good: 'text-good', bad: 'text-bad', waiting: 'text-warn' }[n.tone]}`}>
            {n.text}
          </p>
        ))}
        {block.tools.length > 0 && (
          <div className="mt-1.5 overflow-hidden rounded-lg border border-line bg-surface font-mono text-[12px]">
            {tools.map((t) => (
              <div key={t.seq} className="truncate border-b border-line/60 px-2.5 py-1 last:border-b-0" title={t.text}>
                <span className="text-fg">{t.tool}</span> <span className="text-fg-muted">{t.text.slice(t.tool.length + 1)}</span>
              </div>
            ))}
            {block.tools.length > TOOLS_SHOWN && (
              <button onClick={() => setOpen(!open)} className="w-full px-2.5 py-1 text-left font-sans text-fg-subtle hover:text-fg">
                {open ? 'mostrar menos' : `mais ${block.tools.length - TOOLS_SHOWN} chamadas`}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

type Tab = 'diff' | 'graph' | 'checks' | 'plan' | 'review' | 'context';

export function RunView({ id }: { id: string }) {
  const { data, error, reload } = usePolling(() => api.run(id), 2000, [id]);
  const pipelineId = data?.run.pipeline.split('@')[0];
  const { data: pipeline } = usePolling(() => (pipelineId ? api.pipeline(pipelineId) : Promise.resolve(undefined)), 0, [pipelineId]);
  const events = useRunEvents(id);
  const [tab, setTab] = useState<Tab>(() => (localStorage.getItem('orc.tab') as Tab | null) ?? 'diff');
  const choose = (t: Tab) => {
    localStorage.setItem('orc.tab', t);
    setTab(t);
  };
  const [contextSeq, setContextSeq] = useState<number>();
  const openContext = (seq: number) => {
    setContextSeq(seq);
    choose('context');
  };

  if (error && !data) return <div className="p-6"><ErrorNote message={error} /></div>;
  if (!data) return <Empty>Carregando...</Empty>;
  const { run, prompt, artifacts, gate_caps } = data;
  const items = activity(events, run.worktree);
  const ended = Object.values(run.gates).reduce((max, g) => (g?.ended_at && g.ended_at > max ? g.ended_at : max), run.created_at);
  const title = run.task ?? prompt?.split('\n')[0] ?? `Run ${run.run_id}`;

  return (
    <div className="flex h-full flex-col xl:flex-row">
      <section className="flex min-h-0 min-w-0 flex-1 flex-col border-line xl:border-r">
        <header className="flex min-h-13 items-center gap-x-3 border-b border-line bg-surface px-5 py-2">
          <h1 className="min-w-0 flex-1 truncate text-sm font-semibold" title={prompt ?? ''}>{title}</h1>
          <Badge tone={runTone(run.status)}>{STATUS_LABEL[run.status]}</Badge>
          <span className="shrink-0 font-mono text-[12px] text-fg-muted">
            {money(run.budget.spent_usd)} <span className="text-fg-subtle">de {money(run.budget.limit_usd, 2)}</span> · {duration(run.created_at, ended)}
          </span>
        </header>

        {pipeline && (
          <div className="border-b border-line bg-surface px-5 py-3">
            <RunFlow pipeline={pipeline} run={run} events={events} onOpen={() => choose('graph')} />
          </div>
        )}

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {prompt && <p className="rounded-xl border border-line bg-surface px-4 py-3 whitespace-pre-wrap text-fg-muted">{prompt}</p>}
          {items.map((item) =>
            item.kind === 'gate' ? (
              <GateEntry key={item.key} block={item} run={run} onContext={openContext} />
            ) : (
              <div key={item.key} className="flex gap-3 text-[12px] text-fg-subtle">
                <span className="w-16 shrink-0 font-mono">{time(item.at)}</span>
                <span>{item.text}</span>
              </div>
            ),
          )}
          {run.error && <ErrorNote message={`Erro: ${run.error}`} />}
        </div>

        <footer className="border-t border-line bg-surface px-5 py-3">
          <RunActions run={run} onDone={() => void reload()} />
        </footer>
      </section>

      <section className="flex min-h-[32rem] w-full shrink-0 flex-col bg-surface xl:w-[46%] xl:max-w-[760px] xl:min-w-[520px]">
        <Tabs<Tab>
          value={tab}
          onChange={choose}
          tabs={[
            { id: 'diff', label: 'Mudanças' },
            { id: 'graph', label: 'Grafo' },
            { id: 'checks', label: 'Checks' },
            { id: 'plan', label: 'Plano' },
            { id: 'review', label: 'Review' },
            { id: 'context', label: 'Contexto' },
          ]}
        />
        <div className="min-h-0 flex-1">
          {tab === 'diff' && <DiffPanel id={id} artifacts={artifacts} />}
          {tab === 'graph' && (pipeline ? <GraphPanel pipeline={pipeline} run={run} events={events} caps={gate_caps} /> : <Empty>Carregando o pipeline...</Empty>)}
          {tab === 'checks' && <ChecksPanel id={id} artifacts={artifacts} />}
          {tab === 'plan' && <PlanPanel id={id} artifacts={artifacts} />}
          {tab === 'review' && <ReviewPanel id={id} artifacts={artifacts} />}
          {tab === 'context' && <ContextPanel events={events} selected={contextSeq} onSelect={setContextSeq} />}
        </div>
      </section>
    </div>
  );
}
