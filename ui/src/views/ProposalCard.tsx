import { useState } from 'react';
import type { PipelineId, Proposal } from '../../../src/cli/intent.js';
import type { NewRun } from '../api';
import { Button, inputClass } from '../components';
import { INTENT_OPTIONS, proposalCard, repoLine } from '../lib/intent';

function Arrow() {
  return (
    <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="text-fg-subtle">
      <path d="M5 12h14M13 6l6 6-6 6" />
    </svg>
  );
}

// What a run would do, for the developer to confirm. Nothing has run yet.
export function ProposalCard({ proposal, how, busy, onPick, onRun, onCancel }: {
  proposal: Proposal;
  // How the repository came up, when it was not the request that showed it.
  how?: string;
  busy: boolean;
  onPick: (pipeline: PipelineId) => void;
  onRun: (mode: NewRun['mode']) => void;
  onCancel: () => void;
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
        <span className="ml-auto text-[12px] text-fg-subtle">{how ? '' : proposal.reason}</span>
      </div>

      {where && (
        <p className="text-[13px] text-fg-muted">
          Em <span className="font-medium text-fg">{where.repo}</span>{' '}
          <span title={proposal.repo} className="font-mono text-[12px] text-fg-subtle">
            {where.path}
          </span>{' '}
          · {how ?? where.how}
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
        <Button onClick={onCancel}>Cancelar</Button>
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
