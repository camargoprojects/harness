import { useState } from 'react';
import type { PipelineId, Proposal } from '../../../src/cli/intent.js';
import type { ConversationAnswer } from '../../../src/config/schemas.js';
import { api, type NewRun } from '../api';
import { Button, ErrorNote, Link } from '../components';
import { navigate } from '../hooks';
import { titledSummary } from '../lib/cockpit';
import { isRepoQuestion, runRequest } from '../lib/intent';
import { runPath } from '../lib/route';
import { Markdown } from './Markdown';
import { ProposalCard } from './ProposalCard';
import { StartedRun } from './StartedRun';

// A change the answer leads to. Opening it only reads git; the run starts when the developer confirms.
export function ChangeCard({ change, from }: { change: ConversationAnswer['changes'][number]; from: NonNullable<NewRun['from']> }) {
  const [proposal, setProposal] = useState<Proposal>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const attempt = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(undefined);
    try {
      await work();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const prepare = (pipeline: PipelineId) =>
    attempt(async () => {
      const answer = await api.intent({ prompt: change.request, chosen: change.repo, pipeline });
      if (isRepoQuestion(answer)) throw new Error(answer.summary);
      setProposal({ ...answer, summary: titledSummary(answer, change) });
    });
  const run = (mode: NewRun['mode']) =>
    attempt(async () => {
      if (!proposal) return;
      const created = await api.create({ ...runRequest(change.request, proposal, change.repo, mode), from });
      navigate(runPath(created.run_id));
    });

  return (
    <div className="space-y-3">
      <section aria-label="Mudança sugerida" className="rounded-xl border border-line bg-surface px-4 py-3">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <div className="font-semibold text-fg">{change.title}</div>
            <div className="text-[12px] text-fg-subtle">
              {change.kind === 'review-only' ? 'Revisão de código' : 'Mudança no código'} em <span className="font-mono">{change.repo}</span>
            </div>
          </div>
          {change.run_id ? (
            <Link to={runPath(change.run_id)} className="inline-flex h-8 shrink-0 items-center rounded-lg border border-line-strong px-3 text-[13px] font-medium text-fg hover:bg-raised">
              Ver o run {change.run_id}
            </Link>
          ) : (
            !proposal && (
              <Button kind="primary" disabled={busy} onClick={() => void prepare(change.kind)}>
                {change.kind === 'review-only' ? 'Revisar' : 'Fazer esta mudança'}
              </Button>
            )
          )}
        </div>
        {change.run_id && <StartedRun key={change.run_id} id={change.run_id} />}
        <details className="mt-2 text-[13px] text-fg-muted">
          <summary className="cursor-pointer hover:text-fg">Ver o pedido completo</summary>
          <Markdown className="mt-2">{change.request}</Markdown>
        </details>
      </section>
      {proposal && !change.run_id && (
        <ProposalCard
          proposal={proposal}
          how="sugerido na conversa, confira antes de rodar"
          busy={busy}
          onPick={(p) => void prepare(p)}
          onRun={(m) => void run(m)}
          onCancel={() => setProposal(undefined)}
        />
      )}
      <ErrorNote message={error} />
    </div>
  );
}
