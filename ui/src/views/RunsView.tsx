import { useState, type FormEvent } from 'react';
import { api, type NewRun } from '../api';
import { Button, ErrorNote, inputClass } from '../components';
import { navigate, usePolling } from '../hooks';
import { runPath } from '../lib/route';

function NewRunForm({ ready }: { ready: boolean }) {
  const [form, setForm] = useState({ prompt: '', pipeline: 'feature', mode: '' });
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [key]: e.target.value });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    // The repository is the one `orc serve` runs in; criteria come from the prompt itself.
    const body: NewRun = {
      pipeline: form.pipeline as NewRun['pipeline'],
      ...(form.prompt.trim() ? { prompt: form.prompt.trim() } : {}),
      ...(form.mode ? { mode: form.mode as NonNullable<NewRun['mode']> } : {}),
    };
    try {
      const run = await api.create(body);
      navigate(runPath(run.run_id));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-4">
      <textarea className={inputClass} rows={6} placeholder="O que fazer (opcional no review)" value={form.prompt} onChange={set('prompt')} />
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1 text-[12px] text-fg-muted">
          Pipeline
          <select className={inputClass} value={form.pipeline} onChange={set('pipeline')}>
            <option value="feature">completo (plan, execute, review, entrega)</option>
            <option value="plan-only">só plano</option>
            <option value="review-only">só review</option>
          </select>
        </label>
        <label className="space-y-1 text-[12px] text-fg-muted">
          Modo
          <select className={inputClass} value={form.mode} onChange={set('mode')}>
            <option value="">automático</option>
            <option value="quick">quick</option>
            <option value="standard">standard</option>
            <option value="full">full (aprova o plano)</option>
          </select>
        </label>
      </div>
      <div className="flex items-center gap-3">
        <Button kind="primary" type="submit" disabled={busy || !ready}>
          Rodar
        </Button>
        <ErrorNote message={error} />
      </div>
    </form>
  );
}

export function RunsView() {
  const { data: info } = usePolling(api.info, 0, []);
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-2xl px-6 py-10">
        <h1 className="text-lg font-semibold">Novo pedido</h1>
        <p className="mt-1 text-fg-muted">O Orchestrator planeja, executa, verifica e revisa numa worktree própria. Nada vai para a sua branch sem passar pelo review.</p>
        <p className="mt-2 mb-6 text-[12px] text-fg-subtle">
          {info?.repo ? (
            <>
              Repositório: <span className="font-mono text-fg-muted">{info.repo}</span> (para trocar, reinicie com <span className="font-mono">orc serve --repo &lt;caminho&gt;</span>)
            </>
          ) : info ? (
            <span className="text-warn">Nenhum repositório: reinicie o painel com orc serve --repo &lt;caminho&gt;.</span>
          ) : null}
        </p>
        <NewRunForm ready={!!info?.repo} />
      </div>
    </div>
  );
}
