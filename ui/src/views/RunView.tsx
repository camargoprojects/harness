import { useEffect, useState } from 'react';
import type { OrcEvent } from '../../../src/config/schemas.js';
import { api, subscribeEvents } from '../api';
import { Badge, Empty, ErrorNote } from '../components';
import { usePolling, useRunDocs } from '../hooks';
import { activity } from '../lib/activity';
import { clock, docCards, fileLabel, otherFiles, pullRequest, runAnswer, stepsLine, workedSeconds, type DocCard, type DocId } from '../lib/answer';
import { mergeEvents } from '../lib/events';
import { STATUS_LABEL, money, runTone } from '../lib/format';
import { DocPanel } from './DocPanel';
import { Markdown } from './Markdown';
import { Request } from './Request';
import { RunActions } from './RunActions';
import { RunFlow } from './RunFlow';
import { RunSteps } from './RunSteps';

export function useRunEvents(id: string): OrcEvent[] {
  const [events, setEvents] = useState<OrcEvent[]>([]);
  useEffect(() => {
    setEvents([]);
    return subscribeEvents(id, (event) => setEvents((current) => mergeEvents(current, [event])));
  }, [id]);
  return events;
}

function CardButton({ card, open, onClick }: { card: DocCard; open: boolean; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      aria-pressed={open}
      className={`flex min-w-0 items-center gap-3 rounded-xl border bg-surface px-3 py-2.5 text-left transition hover:bg-raised ${open ? 'border-accent' : 'border-line'}`}
    >
      <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-raised text-fg-muted">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
          <path d="M14 3H6v18h12V7z" />
          <path d="M9 12h6M9 16h6" />
        </svg>
      </span>
      <span className="min-w-0">
        <span className="block font-semibold text-fg">{card.label}</span>
        <span className="block truncate text-[12px] text-fg-subtle">{card.detail}</span>
      </span>
    </button>
  );
}

function OtherFiles({ names, doc, onOpen }: { names: string[]; doc: DocId | null; onOpen: (doc: DocId) => void }) {
  if (!names.length) return null;
  return (
    <details className="text-[13px] text-fg-muted">
      <summary className="cursor-pointer hover:text-fg">{names.length === 1 ? 'Mais 1 arquivo do run' : `Mais ${names.length} arquivos do run`}</summary>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {names.map((name) => (
          <button
            key={name}
            title={name}
            onClick={() => onOpen(`file:${name}`)}
            className={`rounded-lg border bg-surface px-2.5 py-1 hover:text-fg ${doc === `file:${name}` ? 'border-accent text-fg' : 'border-line'}`}
          >
            {fileLabel(name)}
          </button>
        ))}
      </div>
    </details>
  );
}

// A run read as a conversation: the request, what the run answered, and its documents opening beside it.
export function RunView({ id }: { id: string }) {
  const { data, error, reload } = usePolling(() => api.run(id), 2000, [id]);
  const pipelineId = data?.run.pipeline.split('@')[0];
  const { data: pipeline } = usePolling(() => (pipelineId ? api.pipeline(pipelineId) : Promise.resolve(undefined)), 0, [pipelineId]);
  const events = useRunEvents(id);
  const docs = useRunDocs(id, data?.artifacts, data?.run.status, !!pipelineId && pipelineId !== 'plan-only');
  // undefined = nothing chosen yet, so the main document opens; null = closed by the developer.
  const [chosen, setChosen] = useState<DocId | null>();
  const [wide, setWide] = useState(false);
  const [contextSeq, setContextSeq] = useState<number>();

  if (error && !data) return <div className="p-6"><ErrorNote message={error} /></div>;
  if (!data) return <Empty>Carregando...</Empty>;
  const { run, prompt, artifacts, gate_caps } = data;
  const live = run.status === 'running' || run.status === 'queued';
  const items = activity(events, run.worktree);
  const cards = docs ? docCards(run, docs) : [];
  const doc = chosen === undefined ? (live ? null : (cards[0]?.id ?? null)) : chosen;
  const answer = docs ? runAnswer(run, docs) : null;
  const pr = pullRequest(docs?.delivery);
  const title = run.task ?? prompt?.split('\n')[0] ?? `Run ${run.run_id}`;
  const open = (next: DocId) => setChosen(next);
  const openContext = (seq: number) => {
    setContextSeq(seq);
    open('context');
  };
  const close = () => {
    setChosen(null);
    setWide(false);
  };

  return (
    <div className="flex h-full flex-col">
      <header className="flex min-h-13 shrink-0 items-center gap-x-3 border-b border-line bg-surface px-5 py-2">
        <h1 className="min-w-0 flex-1 truncate text-sm font-semibold" title={prompt ?? ''}>{title}</h1>
        <Badge tone={runTone(run.status)}>{STATUS_LABEL[run.status]}</Badge>
        <span className="shrink-0 font-mono text-[12px] text-fg-muted">
          {money(run.budget.spent_usd)} <span className="text-fg-subtle">de {money(run.budget.limit_usd, 2)}</span> · {clock(workedSeconds(items))}
        </span>
      </header>

      <div className="relative flex min-h-0 flex-1">
        <section className={`min-w-0 flex-1 flex-col ${wide && doc ? 'hidden' : 'flex'}`}>
          <div className="min-h-0 flex-1 overflow-y-auto">
            <div className="mx-auto flex max-w-[680px] flex-col gap-4 px-6 py-7">
              {prompt && <Request prompt={prompt} />}
              {live && pipeline && <RunFlow pipeline={pipeline} run={run} events={events} onOpen={() => open('graph')} />}
              {live ? (
                <RunSteps items={items} run={run} onContext={openContext} />
              ) : (
                items.length > 0 && (
                  <button onClick={() => open('steps')} className="group self-start text-[13px] text-fg-muted">
                    {stepsLine(items)} <span className="ml-1 text-fg-subtle group-hover:text-accent">ver andamento ›</span>
                  </button>
                )
              )}
              {answer && <Markdown className="text-[15px]">{answer}</Markdown>}
              {run.error && <ErrorNote message={`Erro: ${run.error}`} />}
              {pr && (
                <a
                  href={pr.url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex h-8 items-center self-start rounded-lg bg-accent-strong px-3 text-[13px] font-medium text-white hover:brightness-110"
                >
                  Abrir o {pr.label}
                </a>
              )}
              {cards.length > 0 && (
                <div className={`grid gap-2 ${cards.length > 1 ? 'sm:grid-cols-2' : ''}`}>
                  {cards.map((card) => (
                    <CardButton key={card.id} card={card} open={doc === card.id} onClick={() => open(card.id)} />
                  ))}
                </div>
              )}
              {!live && docs && <OtherFiles names={otherFiles(artifacts)} doc={doc} onOpen={open} />}
            </div>
          </div>
          {run.status !== 'succeeded' && run.status !== 'aborted' && (
            <footer className="shrink-0 border-t border-line bg-surface px-5 py-3">
              <RunActions run={run} prompt={prompt} onDone={() => void reload()} />
            </footer>
          )}
        </section>

        {doc && (
          // On a narrow window the document covers the conversation, so only one the developer opened shows.
          <section
            aria-label="Documento do run"
            className={`min-w-0 flex-col bg-surface ${chosen === undefined ? 'hidden xl:flex' : 'absolute inset-0 z-10 flex xl:static'} ${wide ? 'xl:flex-1' : 'xl:w-[48%] xl:max-w-[780px] xl:shrink-0 xl:border-l xl:border-line'}`}
          >
            <DocPanel
              doc={doc}
              run={run}
              docs={docs ?? {}}
              answered={!!answer}
              artifacts={artifacts}
              pipeline={pipeline}
              events={events}
              items={items}
              caps={gate_caps}
              contextSeq={contextSeq}
              onContext={openContext}
              onSelectContext={setContextSeq}
              onOpen={open}
              wide={wide}
              onWide={setWide}
              onClose={close}
            />
          </section>
        )}
      </div>
    </div>
  );
}
