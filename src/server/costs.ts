import type { Run } from '../config/schemas.js';

export interface CostSummary {
  month: string;
  month_usd: number;
  runs_this_month: number;
  by_gate: Record<string, number>;
  by_model: Record<string, number>;
  by_mode: Record<string, { runs: number; succeeded: number; avg_usd: number | null }>;
}

// Spend of the runs created in the month of `now`, split by gate, model and final mode.
export function costSummary(runs: Run[], now: Date): CostSummary {
  const month = now.toISOString().slice(0, 7);
  const ofMonth = runs.filter((r) => r.created_at.startsWith(month));
  const byGate: Record<string, number> = {};
  const byModel: Record<string, number> = {};
  for (const run of ofMonth) {
    for (const [gate, state] of Object.entries(run.gates)) {
      if (!state?.cost_usd) continue;
      byGate[gate] = (byGate[gate] ?? 0) + state.cost_usd;
      const advisor = state.advisor?.cost_usd ?? 0;
      const model = state.model ?? 'unknown';
      byModel[model] = (byModel[model] ?? 0) + state.cost_usd - advisor;
      if (state.advisor) byModel[state.advisor.model] = (byModel[state.advisor.model] ?? 0) + advisor;
    }
  }
  const byMode: CostSummary['by_mode'] = {};
  for (const mode of ['quick', 'standard', 'full'] as const) {
    const of = ofMonth.filter((r) => r.mode === mode && r.pipeline.startsWith('feature@'));
    const ok = of.filter((r) => r.status === 'succeeded');
    byMode[mode] = {
      runs: of.length,
      succeeded: ok.length,
      avg_usd: ok.length ? ok.reduce((sum, r) => sum + r.budget.spent_usd, 0) / ok.length : null,
    };
  }
  return {
    month,
    month_usd: ofMonth.reduce((sum, r) => sum + r.budget.spent_usd, 0),
    runs_this_month: ofMonth.length,
    by_gate: byGate,
    by_model: byModel,
    by_mode: byMode,
  };
}
