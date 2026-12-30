import { useEffect, useState, type ReactNode } from 'react';
import type { OrcEvent } from '../../../src/config/schemas.js';
import type { Pipeline } from '../../../src/maestro/pipeline.js';
import { api, type RunDetail, type RunView as RunState } from '../api';
import { Empty, ErrorNote, Tabs } from '../components';
import type { ActivityItem } from '../lib/activity';
import { checksMarkdown, fileLabel, planMarkdown, reviewMarkdown, type DocId, type ProcessId, type RunDocs } from '../lib/answer';
import { ChecksPanel, PlanPanel, ReviewPanel } from './ArtifactPanels';
import { ContextPanel } from './ContextPanel';
import { DiffPanel } from './DiffPanel';
import { FileView } from './FileView';
import { GraphPanel } from './GraphPanel';
import { RunSteps } from './RunSteps';

const TITLE: Partial<Record<DocId, string>> = { diff: 'Mudanças', review: 'Review', checks: 'Checks', plan: 'Plano', report: 'Relatório' };
const PROCESS: { id: ProcessId; label: string }[] = [
  { id: 'steps', label: 'Andamento' },
  { id: 'graph', label: 'Grafo' },
  { id: 'context', label: 'Contexto' },
];
const REPORT = 'review-report.md';

interface Export {
  name: string;
  text: () => Promise<string>;
}

// The document as a text file, for copy and download; null for the live views.
function exportOf(doc: DocId, id: string, docs: RunDocs): Export | null {
  const file = (name: string): Export => ({ name: `run-${id}-${name}`, text: () => api.artifact(id, name) });
  const made = (name: string, text: string): Export => ({ name: `run-${id}-${name}`, text: () => Promise.resolve(text) });
  if (doc.startsWith('file:')) return file(doc.slice(5));
  if (doc === 'report') return file(REPORT);
  if (doc === 'diff') return { name: `run-${id}.diff`, text: () => api.diff(id).then((d) => d.diff) };
  if (doc === 'plan' && docs.plan) return made('plano.md', planMarkdown(docs.plan));
  if (doc === 'review' && docs.review) return made('review.md', reviewMarkdown(docs.review));
  if (doc === 'checks' && docs.verify) return made('checks.md', checksMarkdown(docs.verify));
  return null;
}

export function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

function Tool({ children, onClick, title }: { children: ReactNode; onClick: () => void; title?: string }) {
  return (
    <button onClick={onClick} title={title} aria-label={title} className="inline-flex h-7 min-w-7 items-center justify-center rounded-lg border border-line-strong px-2 text-[12px] font-medium text-fg hover:bg-raised">
      {children}
    </button>
  );
}

export function DocPanel(props: {
  doc: DocId;
  run: RunState;
  docs: RunDocs;
  // The conversation shows the answer, with the plan's summary in it.
  answered: boolean;
  artifacts: string[];
  pipeline: Pipeline | undefined;
  events: OrcEvent[];
  items: ActivityItem[];
  caps: RunDetail['gate_caps'];
  contextSeq: number | undefined;
  onContext: (seq: number) => void;
  onSelectContext: (seq: number) => void;
  onOpen: (doc: DocId) => void;
  wide: boolean;
  onWide: (wide: boolean) => void;
  onClose: () => void;
}) {
  const { doc, run, docs, artifacts, pipeline, events, items, wide, onWide } = props;
  const id = run.run_id;
  const process = PROCESS.find((p) => p.id === doc);
  const source = exportOf(doc, id, docs);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    setCopied(false);
    setError(undefined);
  }, [doc]);
  useEffect(() => {
    if (!wide) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onWide(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [wide, onWide]);
  const use = (action: (text: string) => Promise<void> | void) => {
    setError(undefined);
    source?.text().then(action).catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  };
  // Reading documents keep a comfortable line; the diff, the graph and the live views use the whole width.
  const page = (children: ReactNode) => (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-[760px] px-6 py-6 text-[14px]">{children}</div>
    </div>
  );

  return (
    <>
      <div className="flex min-h-12 shrink-0 items-center gap-2 border-b border-line pr-3">
        <div className="min-w-0 flex-1">
          {process ? (
            <div className="-mb-px">
              <Tabs<ProcessId> value={process.id} onChange={props.onOpen} tabs={PROCESS} />
            </div>
          ) : (
            <h2 className="truncate pl-6 text-[14px] font-semibold">{TITLE[doc] ?? fileLabel(doc.slice(5))}</h2>
          )}
        </div>
        {source && (
          <>
            <Tool onClick={() => use((text) => navigator.clipboard.writeText(text).then(() => setCopied(true)))}>{copied ? 'Copiado' : 'Copiar'}</Tool>
            <Tool onClick={() => use((text) => download(source.name, text))}>Baixar</Tool>
          </>
        )}
        <span className="hidden xl:inline-flex">
          <Tool title={wide ? 'Voltar à conversa (Esc)' : 'Tela cheia'} onClick={() => onWide(!wide)}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" aria-hidden>
              {wide ? <path d="M10 4v6H4M14 20v-6h6" /> : <path d="M14 4h6v6M10 20H4v-6" />}
            </svg>
          </Tool>
        </span>
        <Tool title="Fechar" onClick={props.onClose}>
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" aria-hidden>
            <path d="M5 5l14 14M19 5L5 19" />
          </svg>
        </Tool>
      </div>
      {error && <div className="p-3"><ErrorNote message={error} /></div>}
      <div className="min-h-0 flex-1">
        {doc === 'diff' && <DiffPanel id={id} artifacts={artifacts} />}
        {doc === 'graph' && (pipeline ? <GraphPanel pipeline={pipeline} run={run} events={events} caps={props.caps} /> : <Empty>Carregando o pipeline...</Empty>)}
        {doc === 'context' && <ContextPanel events={events} selected={props.contextSeq} onSelect={props.onSelectContext} />}
        {doc === 'steps' && (
          <div className="h-full overflow-y-auto px-6 py-5">
            <RunSteps items={items} run={run} onContext={props.onContext} />
          </div>
        )}
        {doc === 'plan' && page(<PlanPanel id={id} artifacts={artifacts} beside={props.answered && !wide} />)}
        {doc === 'review' && page(<ReviewPanel id={id} artifacts={artifacts} />)}
        {doc === 'checks' && page(<ChecksPanel id={id} artifacts={artifacts} />)}
        {doc === 'report' && page(<FileView id={id} name={REPORT} />)}
        {doc.startsWith('file:') && page(<FileView id={id} name={doc.slice(5)} />)}
      </div>
    </>
  );
}
