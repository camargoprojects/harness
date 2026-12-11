import { useState, type FormEvent } from 'react';
import type { PipelineId, Proposal } from '../../../src/cli/intent.js';
import { api, type NewRun } from '../api';
import { Button, ErrorNote, inputClass } from '../components';
import { navigate, usePolling } from '../hooks';
import { INTENT_OPTIONS, proposalCard } from '../lib/intent';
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

function NewRequest({ ready }: { ready: boolean }) {
  const [prompt, setPrompt] = useState('');
  const [proposal, setProposal] = useState<Proposal>();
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
  // Nothing runs here: the server only reads git and answers what it would do.
  const understand = (pipeline?: PipelineId) =>
    attempt(async () => setProposal(await api.intent({ prompt: prompt.trim(), ...(pipeline ? { pipeline } : {}) })));
  const run = (mode: NewRun['mode']) =>
    attempt(async () => {
      if (!proposal) return;
      const created = await api.create({
        prompt: prompt.trim(),
        pipeline: proposal.pipeline,
        ...(proposal.target ? { target: proposal.target } : {}),
        ...(mode ? { mode } : {}),
      });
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
            placeholder="Ex.: preciso de uma revisão de código"
            value={prompt}
            onChange={(e) => (setPrompt(e.target.value), setProposal(undefined))}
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
              onClick={() => (setPrompt(example), setProposal(undefined))}
              className="h-7 rounded-lg border border-line-strong px-2.5 text-fg-muted hover:bg-raised"
            >
              {example}
            </button>
          ))}
          {!proposal && (
            <span className="ml-auto">
              <Button kind="primary" type="submit" disabled={busy || !ready || !prompt.trim()}>
                Continuar
              </Button>
            </span>
          )}
        </div>
      </form>
      {proposal && <ProposalCard proposal={proposal} busy={busy} onPick={(p) => void understand(p)} onRun={(m) => void run(m)} onEdit={() => setProposal(undefined)} />}
      <ErrorNote message={error} />
    </div>
  );
}

export function RunsView() {
  const { data: info } = usePolling(api.info, 0, []);
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-3xl px-6 py-12">
        <h1 className="text-[22px] font-semibold">O que você precisa?</h1>
        <p className="mt-1 text-fg-muted">
          Escreva como falaria com alguém do time. O harness entende o tipo de trabalho e mostra o que vai fazer antes de gastar cota.
        </p>
        <p className="mt-2 mb-6 text-[12px] text-fg-subtle">
          {info?.repo ? (
            <>
              Repositório: <span className="font-mono text-fg-muted">{info.repo}</span>
            </>
          ) : info ? (
            <span className="text-warn">Nenhum repositório aberto no painel.</span>
          ) : null}
        </p>
        <NewRequest ready={!!info?.repo} />
      </div>
    </div>
  );
}
