import { useState, type FormEvent } from 'react';
import type { PipelineId, Proposal, RepoQuestion } from '../../../src/cli/intent.js';
import { api, type NewRun } from '../api';
import { Button, ErrorNote, Link, inputClass } from '../components';
import { navigate, usePolling } from '../hooks';
import { checkSummary } from '../lib/environment';
import { INTENT_OPTIONS, isRepoQuestion, otherRepo, proposalCard, repoLine, repoQuestionView, runRequest, type IntentAnswer } from '../lib/intent';
import { runPath } from '../lib/route';

const EXAMPLES = ['preciso de uma revisão de código', 'adiciona paginação em /users', 'como eu faria para trocar o ORM?'];

function Arrow() {
  return (
    <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="text-fg-subtle">
      <path d="M5 12h14M13 6l6 6-6 6" />
    </svg>
  );
}

function ProposalCard({ proposal, busy, onPick, onRun, onEdit }: {
  proposal: Proposal;
  busy: boolean;
  onPick: (pipeline: PipelineId) => void;
  onRun: (mode: NewRun['mode']) => void;
  onEdit: () => void;
}) {
  const card = proposalCard(proposal);
  const where = repoLine(proposal);
  const [mode, setMode] = useState('');
  return (
    <section aria-label="Entendi" className="space-y-4 rounded-xl border border-line-strong bg-panel p-5">
      <div className="flex items-center gap-2.5">
        <span className={`inline-flex size-5 items-center justify-center rounded-full ${proposal.ready ? 'bg-good/15 text-good' : 'bg-warn/15 text-warn'}`}>
          <svg aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3">
            {proposal.ready ? <path d="M5 12l5 5L20 7" /> : <path d="M12 7v6M12 17h.01" />}
          </svg>
        </span>
        <span className="text-[15px] font-semibold">{card.headline}</span>
        <span className="ml-auto text-[12px] text-fg-subtle">{proposal.reason}</span>
      </div>

      {where && (
        <p className="text-[13px] text-fg-muted">
          Em <span className="font-medium text-fg">{where.repo}</span>{' '}
          <span title={proposal.repo} className="font-mono text-[12px] text-fg-subtle">
            {where.path}
          </span>{' '}
          · {where.how}
        </p>
      )}

      <div role="group" aria-label="Tipo de trabalho" className="flex flex-wrap gap-2">
        {INTENT_OPTIONS.map((option) => (
          <button
            key={option.id}
            type="button"
            aria-pressed={proposal.pipeline === option.id}
            disabled={busy}
            onClick={() => proposal.pipeline !== option.id && onPick(option.id)}
            className={`h-8 rounded-lg border px-3 text-[13px] transition ${
              proposal.pipeline === option.id ? 'border-accent bg-accent-soft font-semibold text-accent' : 'border-line-strong text-fg-muted hover:bg-raised'
            }`}
          >
            {option.label}
          </button>
        ))}
      </div>

      <p className={`text-[14px] ${proposal.ready ? 'text-fg' : 'text-warn'}`}>
        {proposal.summary.split('`').map((part, i) => (i % 2 ? <span key={i} className="font-mono text-accent">{part}</span> : part))}
      </p>

      {card.facts.length > 0 && (
        <div className="grid grid-cols-3 gap-3">
          {card.facts.map((fact) => (
            <div key={fact.label} className="rounded-lg border border-line bg-surface px-3.5 py-2.5">
              <div className="text-[12px] text-fg-subtle">{fact.label}</div>
              <div className={/^\d+$/.test(fact.value) ? 'font-mono text-[16px]' : 'pt-0.5 text-[14px]'}>{fact.value}</div>
            </div>
          ))}
        </div>
      )}

      {proposal.ready && (
        <div className="flex flex-wrap items-center gap-2 text-[12px]">
          {card.steps.map((step, i) => (
            <span key={step} className="flex items-center gap-2">
              {i > 0 && <Arrow />}
              <span className="rounded-full border border-line bg-surface px-3 py-1 text-fg-muted">{step}</span>
            </span>
          ))}
          <span className="ml-auto text-fg-subtle">{card.footnote}</span>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2 border-t border-line pt-4">
        <Button kind="primary" disabled={busy || !proposal.ready} onClick={() => onRun((mode || undefined) as NewRun['mode'])}>
          {card.runLabel}
        </Button>
        <Button onClick={onEdit}>Ajustar pedido</Button>
        {proposal.pipeline === 'feature' && (
          <details className="ml-auto text-[12px] text-fg-muted">
            <summary className="cursor-pointer">Avançado</summary>
            <label className="mt-2 flex items-center gap-2">
              Modo
              <select className={`${inputClass} w-auto`} value={mode} onChange={(e) => setMode(e.target.value)}>
                <option value="">automático</option>
                <option value="quick">quick</option>
                <option value="standard">standard</option>
                <option value="full">full (aprova o plano)</option>
              </select>
            </label>
          </details>
        )}
      </div>
    </section>
  );
}

// Asked when nothing in the request shows the repository: one button per option and "Outro", nothing preselected.
function RepoQuestionCard({ question, busy, onChoose, onRegister }: {
  question: RepoQuestion;
  busy: boolean;
  onChoose: (id: string) => void;
  onRegister: (body: { path: string } | { url: string }) => Promise<void>;
}) {
  const view = repoQuestionView(question);
  const [other, setOther] = useState(!view.options.length);
  const [text, setText] = useState('');
  const [error, setError] = useState<string>();
  const typed = otherRepo(text);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if ('error' in typed) return setError(typed.error);
    setError(undefined);
    onRegister(typed.body).catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
  };
  return (
    <section aria-label="Repositório" className="space-y-4 rounded-xl border border-line-strong bg-panel p-5">
      <div className="flex items-center gap-2.5">
        <span className="inline-flex size-5 items-center justify-center rounded-full bg-warn/15 text-warn">
          <svg aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3">
            <path d="M12 7v6M12 17h.01" />
          </svg>
        </span>
        <span className="text-[15px] font-semibold">{view.title}</span>
      </div>
      {view.empty && <p className="text-[14px] text-fg-muted">{view.empty}</p>}
      <div role="group" aria-label="Repositórios" className="flex flex-wrap gap-2">
        {view.options.map((option) => (
          <button
            key={option.id}
            type="button"
            title={option.path}
            disabled={busy}
            onClick={() => onChoose(option.id)}
            className="max-w-[260px] rounded-lg border border-line-strong px-3 py-2 text-left transition hover:border-accent hover:bg-raised"
          >
            <span className="block truncate font-medium text-fg">{option.label}</span>
            <span className="block truncate font-mono text-[11px] text-fg-subtle">{option.detail}</span>
          </button>
        ))}
        <button
          type="button"
          aria-expanded={other}
          disabled={busy}
          onClick={() => setOther((open) => !open)}
          className={`rounded-lg border px-3 py-2 text-left transition ${other ? 'border-accent bg-accent-soft text-accent' : 'border-line-strong text-fg-muted hover:bg-raised'}`}
        >
          <span className="block font-medium">Outro</span>
          <span className="block text-[11px] text-fg-subtle">uma pasta ou um link do GitHub</span>
        </button>
      </div>
      {other && (
        <form onSubmit={submit} className="flex items-center gap-2">
          <label className="flex-1">
            <span className="sr-only">Pasta ou link do repositório</span>
            <input
              className={`${inputClass} font-mono text-[13px]`}
              placeholder="/Users/voce/projetos/repositorio ou https://github.com/dono/repositorio"
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          </label>
          <Button kind="primary" type="submit" disabled={busy || !text.trim()}>
            {'action' in typed ? typed.action : 'Usar'}
          </Button>
        </form>
      )}
      <ErrorNote message={error} />
    </section>
  );
}

function NewRequest() {
  const [prompt, setPrompt] = useState('');
  const [answer, setAnswer] = useState<IntentAnswer>();
  // The repository picked in the question card; a new text asks again.
  const [chosen, setChosen] = useState<string>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  const attempt = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(undefined);
    try {
      await work();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  const edit = (text: string) => (setPrompt(text), setAnswer(undefined), setChosen(undefined));
  const ask = async (pick: string | undefined, pipeline?: PipelineId) => {
    setAnswer(await api.intent({ prompt: prompt.trim(), ...(pick ? { chosen: pick } : {}), ...(pipeline ? { pipeline } : {}) }));
    setChosen(pick);
  };
  // Nothing runs here: the server only reads git and answers what it would do, or asks for the repository.
  const understand = (pipeline?: PipelineId) => attempt(() => ask(chosen, pipeline));
  const choose = (id: string) => attempt(() => ask(id));
  // Errors stay in the question card, next to the folder or link typed.
  const register = async (body: { path: string } | { url: string }) => {
    setBusy(true);
    try {
      await ask((await api.addRepo(body)).id);
    } finally {
      setBusy(false);
    }
  };
  const run = (mode: NewRun['mode']) =>
    attempt(async () => {
      if (!answer || isRepoQuestion(answer)) return;
      const created = await api.create(runRequest(prompt, answer, chosen, mode));
      navigate(runPath(created.run_id));
    });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (prompt.trim()) void understand();
  };

  return (
    <div className="space-y-5">
      <form onSubmit={submit} className="space-y-3">
        <label className="block">
          <span className="sr-only">Pedido</span>
          <textarea
            className={`${inputClass} rounded-xl px-4 py-3 text-[15px]`}
            rows={3}
            placeholder="Ex.: preciso de uma revisão de código no diaconia-node"
            value={prompt}
            onChange={(e) => edit(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) submit(e);
            }}
          />
        </label>
        <div className="flex flex-wrap items-center gap-2 text-[12px] text-fg-subtle">
          <span>Exemplos:</span>
          {EXAMPLES.map((example) => (
            <button
              key={example}
              type="button"
              onClick={() => edit(example)}
              className="h-7 rounded-lg border border-line-strong px-2.5 text-fg-muted hover:bg-raised"
            >
              {example}
            </button>
          ))}
          {!answer && (
            <span className="ml-auto">
              <Button kind="primary" type="submit" disabled={busy || !prompt.trim()}>
                Continuar
              </Button>
            </span>
          )}
        </div>
      </form>
      {answer &&
        (isRepoQuestion(answer) ? (
          <RepoQuestionCard question={answer} busy={busy} onChoose={(id) => void choose(id)} onRegister={register} />
        ) : (
          <ProposalCard proposal={answer} busy={busy} onPick={(p) => void understand(p)} onRun={(m) => void run(m)} onEdit={() => setAnswer(undefined)} />
        ))}
      <ErrorNote message={error} />
    </div>
  );
}

function BlockingNotice() {
  const { data } = usePolling(() => api.doctor(), 0, []);
  const blocking = data ? checkSummary(data.checks).blocking : [];
  if (!blocking.length) return null;
  const first = blocking[0]!;
  return (
    <div className="mb-6 flex items-start gap-3 rounded-xl border border-warn/30 bg-warn-soft/50 px-4 py-3">
      <span className="mt-1.5 size-2 shrink-0 rounded-full bg-warn" />
      <div className="min-w-0 flex-1">
        <div className="font-medium text-warn">Runs que mudam código não vão ficar verdes</div>
        <div className="text-fg-muted">
          Falta o <span className="font-mono text-fg">{first.name}</span>: {first.blocks}.
          {first.fix && (
            <>
              {' '}Instale com <code className="rounded border border-line bg-surface px-1.5 font-mono whitespace-nowrap text-fg">{first.fix}</code>
            </>
          )}
          {blocking.length > 1 && ` E mais ${blocking.length - 1}.`}
        </div>
      </div>
      <Link to="/environment" className="shrink-0 rounded-lg border border-line-strong px-2.5 py-1 whitespace-nowrap text-fg hover:bg-raised">
        Ver ambiente
      </Link>
    </div>
  );
}

export function RunsView() {
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-3xl px-6 py-12">
        <BlockingNotice />
        <h1 className="text-[22px] font-semibold">O que você precisa?</h1>
        <p className="mt-1 mb-4 text-fg-muted">
          Escreva como falaria com alguém do time, dizendo o repositório (ou o harness pergunta). Ele entende o tipo de trabalho e mostra o que vai
          fazer antes de gastar cota.
        </p>
        <NewRequest />
      </div>
    </div>
  );
}
