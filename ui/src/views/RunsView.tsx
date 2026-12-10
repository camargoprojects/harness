import { useState, type FormEvent } from 'react';
import { api, type NewRun } from '../api';
import { Badge, Button, Card, ErrorNote, Link, inputClass } from '../components';
import { navigate, usePolling } from '../hooks';
import { STATUS_LABEL, runTone, shortDate, usd } from '../lib/format';
import { runPath } from '../lib/route';

function NewRunForm() {
  const [form, setForm] = useState({ prompt: '', repo: localStorage.getItem('orc.repo') ?? '', pipeline: 'feature', mode: '', base: '', acceptance: '', budget: '' });
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [key]: e.target.value });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    const body: NewRun = {
      repo: form.repo.trim(),
      pipeline: form.pipeline as NewRun['pipeline'],
      ...(form.prompt.trim() ? { prompt: form.prompt.trim() } : {}),
      ...(form.mode ? { mode: form.mode as NonNullable<NewRun['mode']> } : {}),
      ...(form.base.trim() ? { base: form.base.trim() } : {}),
      ...(form.budget ? { budget: Number(form.budget) } : {}),
      acceptance: form.acceptance.split('\n').map((l) => l.trim()).filter(Boolean),
    };
    try {
      const run = await api.create(body);
      localStorage.setItem('orc.repo', body.repo);
      navigate(runPath(run.run_id));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title="Novo pedido">
      <form onSubmit={(e) => void submit(e)} className="grid gap-3 md:grid-cols-4">
        <textarea className={`${inputClass} md:col-span-4`} rows={3} placeholder="O que fazer (opcional no review)" value={form.prompt} onChange={set('prompt')} />
        <input className={`${inputClass} md:col-span-2`} placeholder="Repositório (caminho absoluto)" value={form.repo} onChange={set('repo')} required />
        <select className={inputClass} value={form.pipeline} onChange={set('pipeline')}>
          <option value="feature">pipeline completo</option>
          <option value="plan-only">só plano</option>
          <option value="review-only">só review</option>
        </select>
        <select className={inputClass} value={form.mode} onChange={set('mode')}>
          <option value="">modo automático</option>
          <option value="quick">quick</option>
          <option value="standard">standard</option>
          <option value="full">full</option>
        </select>
        <textarea className={`${inputClass} md:col-span-2`} rows={2} placeholder="Critérios de aceite (um por linha)" value={form.acceptance} onChange={set('acceptance')} />
        <input className={inputClass} placeholder="Base (padrão: branch atual)" value={form.base} onChange={set('base')} />
        <input className={inputClass} type="number" step="0.1" min="0" placeholder="Orçamento US$" value={form.budget} onChange={set('budget')} />
        <div className="flex items-center gap-3 md:col-span-4">
          <Button kind="primary" type="submit" disabled={busy || !form.repo.trim()}>
            Rodar
          </Button>
          <ErrorNote message={error} />
        </div>
      </form>
    </Card>
  );
}

export function RunsView() {
  const { data: runs, error } = usePolling(api.runs, 3000, []);
  return (
    <div className="space-y-4">
      <NewRunForm />
      <Card title="Runs">
        <ErrorNote message={error} />
        {runs && runs.length === 0 && <p className="text-sm text-zinc-500">Nenhum run ainda.</p>}
        {runs && runs.length > 0 && (
          <table className="w-full text-left text-sm [&_td]:px-2 [&_th]:px-2">
            <thead className="text-xs uppercase text-zinc-500">
              <tr>
                <th className="py-2">Run</th>
                <th>Pedido</th>
                <th>Pipeline</th>
                <th>Modo</th>
                <th>Gate</th>
                <th>Fix</th>
                <th className="text-right">Custo</th>
                <th>Status</th>
                <th>Criado</th>
              </tr>
            </thead>
            <tbody>
              {runs.map((r) => (
                <tr key={r.run_id} className="border-t border-zinc-100">
                  <td className="py-2 font-mono">
                    <Link to={runPath(r.run_id)}>{r.run_id}</Link>
                  </td>
                  <td className="max-w-md truncate" title={r.prompt ?? ''}>{r.prompt}</td>
                  <td>{r.pipeline.split('@')[0]}</td>
                  <td>{r.mode}</td>
                  <td>{r.current_gate ?? '-'}</td>
                  <td>{r.loop.fix_iterations}/{r.loop.max}</td>
                  <td className="text-right font-mono">{usd(r.budget.spent_usd)}</td>
                  <td>
                    <Badge tone={runTone(r.status)}>{STATUS_LABEL[r.status]}</Badge>
                  </td>
                  <td className="text-zinc-500">{shortDate(r.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </div>
  );
}
