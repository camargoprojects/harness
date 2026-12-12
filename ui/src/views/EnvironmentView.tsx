import { useState, type ReactNode } from 'react';
import type { RepoEntry } from '../../../src/config/schemas.js';
import { api } from '../api';
import { Button, ErrorNote } from '../components';
import { usePolling } from '../hooks';
import { checkSummary, checkViews, shortPath, type CheckView } from '../lib/environment';

export function CopyCommand({ command }: { command: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () =>
    void navigator.clipboard.writeText(command).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  return (
    <span className="inline-flex items-center gap-2">
      <code className="rounded-md border border-line bg-canvas px-2.5 py-1 font-mono text-[12px] whitespace-nowrap text-fg">{command}</code>
      <button type="button" onClick={copy} className="rounded-md border border-line-strong px-2 py-0.5 text-[12px] text-fg-muted hover:bg-raised hover:text-fg">
        {copied ? 'Copiado' : 'Copiar'}
      </button>
    </span>
  );
}

const clock = (iso: string) => new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

const STATE = {
  ok: { label: 'ok', text: 'text-good', dot: 'bg-good' },
  missing: { label: 'falta', text: 'text-bad', dot: 'bg-bad' },
  warn: { label: 'atenção', text: 'text-warn', dot: 'bg-warn' },
};

function CheckRow({ check, extra }: { check: CheckView; extra?: ReactNode }) {
  // A failing check the harness works around (gh, CLAUDE.md size) is a warning, not a missing piece.
  const state = check.ok ? STATE.ok : check.blocks || check.detail === 'não encontrado' ? STATE.missing : STATE.warn;
  return (
    <div className="grid grid-cols-[14px_120px_minmax(0,1fr)_minmax(0,180px)] items-start gap-4 border-t border-line px-5 py-3.5">
      <span className={`mt-1.5 size-2.5 rounded-full ${state.dot}`} />
      <span className="font-semibold">{check.name}</span>
      <div>
        <p className="text-fg-muted">{check.purpose}</p>
        {!check.ok && check.fix && (
          <div className="mt-2">
            <CopyCommand command={check.fix} />
          </div>
        )}
        {extra}
      </div>
      <div className="text-right">
        <div className={`text-[11px] font-semibold tracking-wider uppercase ${state.text}`}>{state.label}</div>
        <div className="font-mono text-[12px] text-fg-subtle">{check.detail}</div>
      </div>
    </div>
  );
}

// Adopting writes nothing on the developer's current branch: a branch for the team, or a file kept out of git.
function AdoptActions({ repo, onDone }: { repo: string; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string>();
  const [error, setError] = useState<string>();
  const adopt = (mode: 'team' | 'machine') => {
    setBusy(true);
    setError(undefined);
    api
      .adopt(repo, mode)
      .then(
        (a) => {
          setMessage(a.branch ? `Proposto na branch ${a.branch}: faça o merge para o time adotar.` : 'Criado .orchestrator/flavor.yaml, fora do git (.git/info/exclude).');
          onDone();
        },
        (e: unknown) => setError(e instanceof Error ? e.message : String(e)),
      )
      .finally(() => setBusy(false));
  };
  return (
    <div className="mt-2 space-y-2">
      {message ? (
        <p className="text-[12px] text-good">{message}</p>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button disabled={busy} onClick={() => adopt('team')}>
            Propor ao time (branch)
          </Button>
          <Button disabled={busy} onClick={() => adopt('machine')}>
            Só nesta máquina
          </Button>
        </div>
      )}
      <ErrorNote message={error} />
    </div>
  );
}

function Section({ title, checks, repo, onChanged, children }: {
  title: string;
  checks: CheckView[];
  repo?: string | null;
  onChanged?: () => void;
  children?: ReactNode;
}) {
  if (!checks.length && !children) return null;
  return (
    <>
      <div className="border-t border-line px-5 py-2.5 text-[11px] font-semibold tracking-wider text-fg-subtle uppercase first:border-t-0">{title}</div>
      {children}
      {checks.map((c) => (
        <CheckRow
          key={c.name}
          check={c}
          extra={c.name === '.orchestrator' && c.detail === 'não adotado' && repo && onChanged ? <AdoptActions repo={repo} onDone={onChanged} /> : undefined}
        />
      ))}
    </>
  );
}

function Stat({ value, label, tone }: { value: number; label: string; tone: string }) {
  return (
    <div className="flex-1 rounded-xl border border-line bg-panel px-4 py-3">
      <div className={`text-[22px] font-semibold ${tone}`}>{value}</div>
      <div className="text-fg-muted">{label}</div>
    </div>
  );
}

// The repository checks run only for the registered repository picked here: the panel never assumes one.
function RepoChoice({ repos, chosen, onChoose }: { repos: RepoEntry[]; chosen: string | undefined; onChoose: (id: string) => void }) {
  return (
    <div className="space-y-2 border-t border-line px-5 py-3.5">
      {repos.length ? (
        <>
          {!chosen && <p className="text-fg-muted">Escolha um repositório para conferir o CLAUDE.md e a adoção do harness.</p>}
          <div role="group" aria-label="Repositório conferido" className="flex flex-wrap gap-2">
            {repos.map((r) => (
              <button
                key={r.id}
                type="button"
                aria-pressed={r.id === chosen}
                title={shortPath(r.path)}
                onClick={() => onChoose(r.id)}
                className={`h-8 rounded-lg border px-3 text-[13px] transition ${
                  r.id === chosen ? 'border-accent bg-accent-soft font-semibold text-accent' : 'border-line-strong text-fg-muted hover:bg-raised'
                }`}
              >
                {r.name}
              </button>
            ))}
          </div>
        </>
      ) : (
        <p className="text-fg-muted">Nenhum repositório registrado ainda: faça um pedido e escolha “Outro”.</p>
      )}
    </div>
  );
}

export function EnvironmentView() {
  const [fresh, setFresh] = useState(0);
  const [repo, setRepo] = useState<string>();
  const { data, error } = usePolling(() => api.doctor(fresh > 0, repo), 0, [fresh, repo]);
  const { data: repos } = usePolling(api.repos, 0, []);
  const views = data ? checkViews(data.checks) : [];
  const summary = data ? checkSummary(data.checks) : undefined;
  const repoName = data?.repo ? shortPath(data.repo).split('/').pop() : undefined;
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-3xl space-y-5 px-6 py-12">
        <div className="flex items-end justify-between gap-4">
          <div>
            <h1 className="text-[22px] font-semibold">Ambiente</h1>
            <p className="mt-1 text-fg-muted">
              O que o harness precisa nesta máquina.{data ? ` Verificado em ${clock(data.checked_at)}.` : ' Verificando...'}
            </p>
          </div>
          <Button onClick={() => setFresh((n) => n + 1)}>Verificar de novo</Button>
        </div>
        <ErrorNote message={error} />
        {data && summary && (
          <>
            <div className="flex gap-3">
              <Stat value={summary.ok} label="prontos" tone="text-good" />
              <Stat value={summary.missing} label="faltando" tone={summary.missing ? 'text-bad' : 'text-fg-subtle'} />
              <div className="flex-[2] rounded-xl border border-line bg-panel px-4 py-3">
                <div className="font-medium">Painel</div>
                <div className="text-fg-muted">
                  no ar desde {clock(data.panel.started_at)} · versão <span className="font-mono">{data.panel.version}</span> · porta {data.panel.port}
                </div>
              </div>
            </div>
            <div className="overflow-hidden rounded-xl border border-line bg-panel">
              <Section title="Máquina" checks={views.filter((c) => c.section === 'machine')} />
              <Section
                title={`Repositório${repoName ? ` · ${repoName}` : ''}`}
                checks={views.filter((c) => c.section === 'repo')}
                repo={data.repo}
                onChanged={() => setFresh((n) => n + 1)}
              >
                <RepoChoice repos={repos ?? []} chosen={repo} onChoose={setRepo} />
              </Section>
            </div>
            <p className="text-[12px] text-fg-subtle">O harness não instala nada sozinho: copie o comando e rode no terminal.</p>
          </>
        )}
      </div>
    </div>
  );
}
