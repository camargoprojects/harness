import { useState } from 'react';
import type { LessonView } from '../../../src/server/app.js';
import { api } from '../api';
import { Button, Chip, Empty, ErrorNote, Link, inputClass } from '../components';
import { usePolling } from '../hooks';
import { lessonParts, scopeLabel, splitPatterns } from '../lib/lessons';
import { runPath } from '../lib/route';

type Status = LessonView['meta']['status'];

const TABS: { id: Status; label: string; empty: string }[] = [
  { id: 'candidate', label: 'Candidatas', empty: 'Nenhuma candidata. O retro propõe lições quando um run precisa de correção.' },
  { id: 'active', label: 'Ativas', empty: 'Nenhuma ativa ainda. Aprove uma candidata para ela começar a ser carregada.' },
  { id: 'retired', label: 'Aposentadas', empty: 'Nenhuma lição aposentada ou descartada.' },
];

const STEPS: [string, string][] = [
  ['Um run precisa de correção', 'o review ou os checks reprovam'],
  ['O retro propõe a lição', 'com a regra, o porquê e a origem'],
  ['Você aprova aqui', 'e diz quando ela vale'],
  ['Os próximos runs carregam', 'e a aba Contexto mostra onde'],
];

function Body({ lesson }: { lesson: LessonView }) {
  const { rule, why, example } = lessonParts(lesson.body);
  return (
    <div className="grid gap-3 md:grid-cols-2">
      <div>
        <div className="text-[12px] text-fg-subtle">Regra</div>
        <p className="mt-0.5 text-fg">{rule}</p>
      </div>
      <div>
        <div className="text-[12px] text-fg-subtle">Por quê</div>
        <p className="mt-0.5 text-fg-muted">{why || '-'}</p>
      </div>
      {example && (
        <div className="md:col-span-2">
          <div className="text-[12px] text-fg-subtle">Exemplo</div>
          <p className="mt-0.5 text-fg-muted">{example}</p>
        </div>
      )}
    </div>
  );
}

function Actions({ lesson, onDone }: { lesson: LessonView; onDone: () => void }) {
  const when = lesson.meta.applies_when;
  const [globs, setGlobs] = useState(when?.globs.join(', ') ?? '');
  const [keywords, setKeywords] = useState(when?.keywords.join(', ') ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const act = (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(undefined);
    work().then(onDone, (e: unknown) => setError(e instanceof Error ? e.message : String(e))).finally(() => setBusy(false));
  };
  const counters = lesson.meta.counters;

  if (lesson.meta.status === 'retired') {
    return <p className="border-t border-line pt-3 text-[12px] text-fg-muted">Motivo: {lesson.meta.retired_reason ?? '-'}</p>;
  }
  if (lesson.meta.status === 'active') {
    return (
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line pt-3 text-[12px] text-fg-muted">
        <span>
          Carrega quando:{' '}
          <span className="font-mono text-fg">
            {when && (when.globs.length || when.keywords.length) ? [...when.globs, ...when.keywords.map((k) => `“${k}”`)].join(', ') : 'toda sessão das etapas acima'}
          </span>
        </span>
        <span>
          Carregada <b className="font-mono text-fg">{counters.loaded}</b>x · útil {counters.helpful} · prejudicial {counters.harmful}
        </span>
        <span className="ml-auto flex gap-2">
          <ShareButton lesson={lesson} busy={busy} act={act} />
          <Button kind="danger" disabled={busy} onClick={() => act(() => api.retireLesson(lesson.id, 'aposentada no painel'))}>
            Aposentar
          </Button>
        </span>
        <ErrorNote message={error} />
      </div>
    );
  }
  return (
    <div className="space-y-2 border-t border-line pt-3">
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-[12px] text-fg-subtle">
          Carregar quando o arquivo casar
          <input className={`${inputClass} w-56 font-mono text-[12px]`} value={globs} placeholder="src/**, test/*.ts" onChange={(e) => setGlobs(e.target.value)} />
        </label>
        <label className="flex flex-col gap-1 text-[12px] text-fg-subtle">
          ou o pedido citar
          <input className={`${inputClass} w-52 font-mono text-[12px]`} value={keywords} placeholder="body, request" onChange={(e) => setKeywords(e.target.value)} />
        </label>
        <span className="ml-auto flex gap-2">
          <Button disabled={busy} onClick={() => act(() => api.retireLesson(lesson.id, 'descartada no painel'))}>
            Descartar
          </Button>
          <ShareButton lesson={lesson} busy={busy} act={act} />
          <Button kind="primary" disabled={busy} onClick={() => act(() => api.approveLesson(lesson.id, { globs: splitPatterns(globs), keywords: splitPatterns(keywords) }))}>
            Aprovar lição
          </Button>
        </span>
      </div>
      <p className="text-[12px] text-fg-subtle">Os dois vazios: a lição vale para toda sessão das etapas marcadas.</p>
      <ErrorNote message={error} />
    </div>
  );
}

// The lesson leaves this machine and becomes a reviewed change in its repository (branch or PR).
function ShareButton({ lesson, busy, act }: { lesson: LessonView; busy: boolean; act: (work: () => Promise<unknown>) => void }) {
  if (lesson.meta.scope === 'global' || (!lesson.meta.repo && !lesson.origin)) return null;
  return (
    <Button disabled={busy} onClick={() => act(() => api.shareLesson(lesson.id))}>
      Levar para o repositório
    </Button>
  );
}

function LessonCard({ lesson, open, onToggle, onDone }: { lesson: LessonView; open: boolean; onToggle: () => void; onDone: () => void }) {
  return (
    <article className={`space-y-3 rounded-xl border px-4.5 py-3.5 ${open ? 'border-line-strong bg-surface' : 'border-line bg-panel'}`}>
      <div className="flex flex-wrap items-center gap-2">
        <button onClick={onToggle} aria-expanded={open} className="text-left text-sm font-semibold text-fg hover:text-accent">
          {lesson.meta.title}
        </button>
        {lesson.meta.gates.map((g) => (
          <Chip key={g}>{g}</Chip>
        ))}
        <span className="max-w-56 truncate">
          <Chip title={lesson.meta.repo ?? lesson.meta.scope}>{scopeLabel(lesson.meta.scope, lesson.meta.repo)}</Chip>
        </span>
        <span className="ml-auto text-[12px] text-fg-subtle">
          {lesson.origin ? (
            <>
              origem: <Link to={runPath(lesson.origin.run_id)}>run {lesson.origin.run_id}</Link>
              {lesson.origin.title ? ` · ${lesson.origin.title}` : ''}
            </>
          ) : (
            `origem: run ${lesson.meta.evidence.runs.join(', ') || '-'}`
          )}
        </span>
      </div>
      {open && (
        <>
          <Body lesson={lesson} />
          <Actions lesson={lesson} onDone={onDone} />
        </>
      )}
    </article>
  );
}

export function MemoryView() {
  const { data, error, reload } = usePolling(api.lessons, 10000, []);
  const [tab, setTab] = useState<Status>('candidate');
  const [opened, setOpened] = useState<string | null>();
  const shown = data?.filter((l) => l.meta.status === tab) ?? [];
  // The first lesson of the tab starts open, until the person picks another one.
  const openId = opened === undefined ? shown[0]?.id : opened;

  return (
    <div className="flex h-full flex-col">
      <header className="flex min-h-13 items-center gap-3 border-b border-line bg-surface px-7">
        <h1 className="text-sm font-semibold">Memória de aprendizado</h1>
        <span className="ml-auto text-[12px] text-fg-muted">Nada entra no contexto de um run sem a sua aprovação</span>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="max-w-5xl space-y-4.5 px-7 py-6">
          <ol className="grid gap-2.5 md:grid-cols-4">
            {STEPS.map(([title, text], i) => (
              <li key={title} className="rounded-xl border border-line bg-panel px-3.5 py-3">
                <div className="font-mono text-[12px] text-accent">{i + 1}</div>
                <div className="font-semibold text-fg">{title}</div>
                <div className="text-[12px] text-fg-muted">{text}</div>
              </li>
            ))}
          </ol>
          <div role="tablist" className="flex flex-wrap items-center gap-1.5">
            {TABS.map((t) => (
              <button
                key={t.id}
                role="tab"
                aria-selected={t.id === tab}
                onClick={() => {
                  setTab(t.id);
                  setOpened(undefined);
                }}
                className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-[13px] ${t.id === tab ? 'border-line-strong bg-surface font-semibold text-fg' : 'border-transparent text-fg-muted hover:text-fg'}`}
              >
                {t.label} <span className="font-mono text-fg-subtle">{data?.filter((l) => l.meta.status === t.id).length ?? ''}</span>
              </button>
            ))}
          </div>
          <ErrorNote message={error} />
          {data && shown.length === 0 && <Empty>{TABS.find((t) => t.id === tab)!.empty}</Empty>}
          <div className="space-y-2.5">
            {shown.map((l) => (
              <LessonCard
                key={l.id}
                lesson={l}
                open={l.id === openId}
                onToggle={() => setOpened(l.id === openId ? null : l.id)}
                onDone={() => {
                  setOpened(undefined);
                  void reload();
                }}
              />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
