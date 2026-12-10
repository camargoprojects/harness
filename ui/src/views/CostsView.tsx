import { api } from '../api';
import { Card, ErrorNote } from '../components';
import { usePolling } from '../hooks';
import { usd } from '../lib/format';

function Table({ rows }: { rows: [string, number][] }) {
  const sorted = [...rows].sort((a, b) => b[1] - a[1]);
  const total = sorted.reduce((s, [, v]) => s + v, 0);
  return (
    <table className="w-full text-sm">
      <tbody>
        {sorted.map(([k, v]) => (
          <tr key={k} className="border-t border-zinc-100">
            <td className="py-1">{k}</td>
            <td className="text-right font-mono">{usd(v)}</td>
            <td className="w-16 text-right text-zinc-500">{total ? `${Math.round((v / total) * 100)}%` : ''}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function CostsView() {
  const { data, error } = usePolling(api.costs, 10000, []);
  if (!data) return <ErrorNote message={error} />;
  const standard = data.by_mode.standard?.avg_usd ?? null;
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Card title={`Mês ${data.month}`}>
        <p className="font-mono text-2xl">{usd(data.month_usd)}</p>
        <p className="text-sm text-zinc-500">{data.runs_this_month} runs. No Pro, US$ é estimativa de consumo da cota.</p>
      </Card>
      <Card title="Por modo (runs completos)">
        <table className="w-full text-sm">
          <thead className="text-xs uppercase text-zinc-500">
            <tr>
              <th className="text-left">Modo</th>
              <th>ok</th>
              <th className="text-right">Média</th>
              <th className="text-right">vs standard</th>
            </tr>
          </thead>
          <tbody>
            {Object.entries(data.by_mode).map(([mode, m]) => (
              <tr key={mode} className="border-t border-zinc-100">
                <td className="py-1">{mode}</td>
                <td className="text-center">
                  {m.succeeded}/{m.runs}
                </td>
                <td className="text-right font-mono">{usd(m.avg_usd)}</td>
                <td className="text-right">{m.avg_usd !== null && standard ? `${Math.round((m.avg_usd / standard) * 100)}%` : '-'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      <Card title="Por gate">
        <Table rows={Object.entries(data.by_gate)} />
      </Card>
      <Card title="Por modelo">
        <Table rows={Object.entries(data.by_model)} />
      </Card>
    </div>
  );
}
