import { useState } from 'react';
import { api } from '../api';
import { Card, ErrorNote, Link } from '../components';
import { usePolling } from '../hooks';
import { fileLabel } from '../lib/answer';
import { artifactsForGate, describeEvent, lessonsLoaded, toolCalls } from '../lib/events';
import { money } from '../lib/format';
import { runPath } from '../lib/route';
import { FileView } from './FileView';
import { useRunEvents } from './RunView';

function Artifact({ id, name }: { id: string; name: string }) {
  const [open, setOpen] = useState(name === 'review.json' || name === 'plan.md');
  return (
    <details className="rounded-md border border-line" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="cursor-pointer px-3 py-2 text-sm">
        {fileLabel(name)} <span className="font-mono text-[12px] text-fg-subtle">{name}</span>
      </summary>
      {open && (
        <div className="max-h-[36rem] overflow-auto border-t border-line px-4 py-3 text-[14px]">
          <FileView id={id} name={name} />
        </div>
      )}
    </details>
  );
}

export function GateView({ id, gate }: { id: string; gate: string }) {
  const { data, error } = usePolling(() => api.run(id), 3000, [id]);
  const events = useRunEvents(id);
  if (error && !data) return <div className="p-6"><ErrorNote message={error} /></div>;
  if (!data) return <p className="p-6 text-fg-muted">Carregando...</p>;
  const state = data.run.gates[gate as keyof typeof data.run.gates];
  const tools = toolCalls(events, gate);
  const lessons = lessonsLoaded(events, gate);
  const names = artifactsForGate(gate, data.artifacts);

  const facts: [string, string][] = state
    ? [
        ['status', `${state.status}${state.result ? ` / ${state.result}` : ''}`],
        ['tentativas', String(state.attempts)],
        ['modelo', state.model ?? '-'],
        ['custo', money(state.cost_usd)],
        ['tokens in/out/cache', state.tokens ? `${state.tokens.input}/${state.tokens.output}/${state.tokens.cache_read}` : '-'],
        ['contexto inicial', state.context_tokens !== undefined ? `${state.context_tokens} tokens` : '-'],
        ['advisor', state.advisor ? `${state.advisor.model}: ${state.advisor.calls}x, ${money(state.advisor.cost_usd)}` : '-'],
        ['sessão', state.session_id ?? '-'],
        ['erro', state.error ?? '-'],
      ]
    : [];

  return (
    <div className="h-full overflow-y-auto">
    <div className="mx-auto max-w-6xl space-y-4 px-6 py-6">
      <p className="text-sm">
        <Link to={runPath(id)}>Run {id}</Link> / <b>{gate}</b>
      </p>
      <div className="grid gap-4 lg:grid-cols-3">
        <Card title="Gate">
          {!state && <p className="text-sm text-fg-muted">Este gate ainda não rodou.</p>}
          <dl className="space-y-1 text-sm">
            {facts.map(([k, v]) => (
              <div key={k} className="flex justify-between gap-3">
                <dt className="text-fg-muted">{k}</dt>
                <dd className="break-all text-right font-mono text-xs">{v}</dd>
              </div>
            ))}
          </dl>
          {lessons.length > 0 && <p className="mt-3 text-sm">Lições: {lessons.join(', ')}</p>}
        </Card>
        <div className="space-y-2 lg:col-span-2">
          <Card title="Artefatos">
            {names.length === 0 && <p className="text-sm text-fg-muted">Nenhum.</p>}
            <div className="space-y-2">
              {names.map((n) => (
                <Artifact key={n} id={id} name={n} />
              ))}
            </div>
          </Card>
          <Card title={`Ferramentas usadas (${tools.length})`}>
            <ol className="max-h-80 space-y-1 overflow-auto font-mono text-xs">
              {tools.map((e) => (
                <li key={e.seq} className="break-all">
                  <span className="text-fg-subtle">{e.at.slice(11, 19)}</span> {describeEvent(e, data.run.worktree)}
                </li>
              ))}
            </ol>
          </Card>
        </div>
      </div>
    </div>
    </div>
  );
}
