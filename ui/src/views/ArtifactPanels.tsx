import { useState, type ReactNode } from 'react';
import type { PlanOutput, Review, Verify } from '../../../src/config/schemas.js';
import { Chip, Dot, Empty, ErrorNote } from '../components';
import { useArtifacts } from '../hooks';
import { shortModel } from '../lib/format';
import { iterationFiles, tagFindings } from '../lib/review';
import { FindingNote } from './DiffPanel';
import { Inline, Markdown } from './Markdown';

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-2.5">
      <h3 className="text-[15px] font-semibold text-fg">{title}</h3>
      {children}
    </section>
  );
}

function Iterations({ count, value, onChange, label }: { count: number; value: number; onChange: (i: number) => void; label: string }) {
  if (count < 2) return null;
  return (
    <div className="flex flex-wrap gap-1">
      {Array.from({ length: count }, (_, i) => (
        <button
          key={i}
          onClick={() => onChange(i)}
          className={`rounded-md px-2 py-0.5 text-[12px] ${i === value ? 'bg-accent-soft text-accent' : 'text-fg-muted hover:bg-raised'}`}
        >
          {label} {i + 1}
        </button>
      ))}
    </div>
  );
}

export function ChecksPanel({ id, artifacts }: { id: string; artifacts: string[] }) {
  const names = iterationFiles(artifacts, 'verify');
  const { data, error } = useArtifacts<Verify>(id, names, artifacts.length);
  const [chosen, setChosen] = useState<number>();
  if (error) return <ErrorNote message={error} />;
  if (names.length === 0) return <Empty>O verify ainda não rodou.</Empty>;
  if (!data) return <Empty>Carregando...</Empty>;
  const index = chosen ?? data.length - 1;
  const verify = data[index]!;
  return (
    <div className="space-y-5">
      <Iterations count={data.length} value={index} onChange={setChosen} label="execução" />
      <p className={verify.all_green ? 'text-good' : 'text-bad'}>{verify.all_green ? 'Tudo verde.' : 'Há checks vermelhos ou testes alterados.'}</p>
      <div className="divide-y divide-line rounded-xl border border-line bg-panel">
        {verify.checks.map((c) => (
          <div key={c.id} className="px-3 py-2.5">
            <div className="flex items-center gap-2">
              <Dot tone={c.status === 'pass' ? 'good' : 'bad'} />
              <span className="font-semibold">{c.id}</span>
              <span className="ml-auto font-mono text-[11px] text-fg-subtle">{c.duration_ms} ms</span>
            </div>
            <p className="mt-1 font-mono text-[12px] break-all text-fg-muted">{c.command}</p>
            {c.failures.map((f, i) => (
              <p key={i} className="mt-1 font-mono text-[12px] text-bad">
                {f.file ? `${f.file}${f.line ? `:${f.line}` : ''} ` : ''}
                {f.message}
              </p>
            ))}
          </div>
        ))}
      </div>
      {verify.tests_modified.length > 0 && (
        <Section title="Testes existentes alterados">
          {verify.tests_modified.map((t) => (
            <p key={t} className="font-mono text-[12px] text-bad">{t}</p>
          ))}
        </Section>
      )}
    </div>
  );
}

// The conversation beside the panel may already show the summary (`beside`): it is not repeated there.
export function PlanPanel({ id, artifacts, beside }: { id: string; artifacts: string[]; beside: boolean }) {
  const hasJson = artifacts.includes('plan.json');
  const { data, error } = useArtifacts<PlanOutput>(id, hasJson ? ['plan.json'] : [], artifacts.length);
  if (error) return <ErrorNote message={error} />;
  if (!hasJson) return <Empty>O plano ainda não foi escrito.</Empty>;
  const plan = data?.[0];
  if (!plan) return <Empty>Carregando...</Empty>;
  return (
    <div className="space-y-7">
      {artifacts.includes('plan-original.json') && <p className="text-warn">Este plano foi refeito durante o run (o original está em plan-original.json).</p>}
      <Markdown className={beside ? 'xl:hidden' : ''}>{plan.summary}</Markdown>
      <Section title="Critérios de aceite">
        <div className="divide-y divide-line">
          {plan.acceptance_criteria.map((c) => (
            <div key={c.id} className="flex gap-3 py-2 leading-relaxed first:pt-0">
              <span className="w-11 shrink-0 pt-0.5 font-mono text-[12px] text-fg-subtle">{c.id}</span>
              <span className="min-w-0 break-words"><Inline>{c.text}</Inline></span>
            </div>
          ))}
        </div>
      </Section>
      <Section title={`Subtarefas (${plan.subtasks.length})`}>
        {plan.subtasks.map((s) => (
          <div key={s.id} className="space-y-3 rounded-xl border border-line bg-panel px-4 py-3.5">
            <p>
              <span className="mr-2 font-mono text-[12px] text-fg-subtle">{s.id}</span>
              <span className="font-semibold"><Inline>{s.goal}</Inline></span>
            </p>
            <div className="flex flex-wrap gap-1">
              {s.files_to_change.map((f) => (
                <Chip key={f} strong>{f}</Chip>
              ))}
            </div>
            <ol className="list-decimal space-y-1.5 pl-5 leading-relaxed break-words text-fg-muted marker:text-fg-subtle">
              {s.steps.map((step, i) => (
                <li key={i}><Inline>{step}</Inline></li>
              ))}
            </ol>
            <p className="font-mono text-[12px] break-all text-fg-muted">$ {s.verify_cmd}</p>
          </div>
        ))}
      </Section>
      {plan.risks.length > 0 && (
        <Section title="Riscos">
          <ul className="list-disc space-y-1.5 pl-5 leading-relaxed break-words text-fg-muted marker:text-fg-subtle">
            {plan.risks.map((r, i) => (
              <li key={i}><Inline>{r}</Inline></li>
            ))}
          </ul>
        </Section>
      )}
    </div>
  );
}

export function ReviewPanel({ id, artifacts }: { id: string; artifacts: string[] }) {
  const names = iterationFiles(artifacts, 'review');
  const { data, error } = useArtifacts<Review>(id, names, artifacts.length);
  const [chosen, setChosen] = useState<number>();
  if (error) return <ErrorNote message={error} />;
  if (names.length === 0) return <Empty>O review ainda não rodou.</Empty>;
  if (!data) return <Empty>Carregando...</Empty>;
  const index = chosen ?? data.length - 1;
  const review = data[index]!;
  const findings = tagFindings(data).filter((f) => f.iteration === review.iteration);
  return (
    <div className="space-y-7">
      <Iterations count={data.length} value={index} onChange={setChosen} label="review" />
      <p className="text-fg-muted">
        Revisor {shortModel(review.reviewer.model)} · rubrica {review.reviewer.rubric}. A aprovação é decidida pelo código: nenhum achado blocker ou
        major com evidência válida e todos os critérios cobertos.
      </p>
      <Section title="Critérios">
        <div className="divide-y divide-line">
          {review.criteria_coverage.map((c) => (
            <div key={c.id} className="flex gap-3 py-2 leading-relaxed first:pt-0">
              <span className="flex w-16 shrink-0 items-baseline gap-2 font-mono text-[12px] text-fg-subtle">
                <Dot tone={c.status === 'covered' ? 'good' : 'bad'} />
                {c.id}
              </span>
              <span className={`min-w-0 break-words ${c.status === 'covered' ? 'text-fg-muted' : 'text-bad'}`}>{c.evidence ? <Inline>{c.evidence}</Inline> : 'não coberto'}</span>
            </div>
          ))}
        </div>
      </Section>
      <Section title={`Achados (${findings.length})`}>
        {findings.length === 0 && <p className="text-fg-subtle">Nenhum achado.</p>}
        {findings.map((f) => (
          <div key={f.id}>
            <p className="font-mono text-[12px] text-fg-muted">{f.file}</p>
            <FindingNote finding={f} />
            <pre className="overflow-x-auto rounded-lg bg-raised px-3 py-2 font-mono text-[12px] text-fg-muted">{f.quote}</pre>
          </div>
        ))}
      </Section>
    </div>
  );
}
