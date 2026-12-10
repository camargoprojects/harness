import type { Run } from '../config/schemas.js';
import type { Guard } from './engine.js';

export const fixLimitGuard: Guard = (run, next) =>
  next === 'fix' && run.loop.fix_iterations >= run.loop.max
    ? `Fix limit reached (${run.loop.max} iterations) and problems remain`
    : null;

function fingerprintSets(run: Run): Map<string, Map<number, Set<string>>> {
  // source ("v" verify / "r" review) -> iteration -> fingerprints
  const bySource = new Map<string, Map<number, Set<string>>>();
  for (const entry of run.loop.fingerprints) {
    const match = /^([vr])(\d+):(.*)$/.exec(entry);
    if (!match) continue;
    const [, source, iteration, fp] = match;
    const iterations = bySource.get(source!) ?? new Map<number, Set<string>>();
    const set = iterations.get(Number(iteration)) ?? new Set<string>();
    set.add(fp!);
    iterations.set(Number(iteration), set);
    bySource.set(source!, iterations);
  }
  return bySource;
}

// The same blocking problems twice in a row mean another fix is unlikely to help, unless the next fix
// runs on a stronger model: red checks are first fixed by the executor's model and then escalate (M1-05).
export const stagnationGuard: Guard = (run, next) => {
  if (next !== 'fix') return null;
  const lastFixOnExecutorModel = !!run.gates.fix?.model && run.gates.fix.model === run.gates.execute?.model;
  for (const [source, iterations] of fingerprintSets(run)) {
    if (source === 'v' && lastFixOnExecutorModel) continue;
    const latest = Math.max(...iterations.keys());
    const current = iterations.get(latest);
    const previous = iterations.get(latest - 1);
    if (!current?.size || !previous) continue;
    const same = current.size === previous.size && [...current].every((fp) => previous.has(fp));
    if (same) {
      const where = source === 'v' ? 'checks' : 'review';
      return `Stagnation: the same ${where} problems remained after a fix (${[...current].join(', ')})`;
    }
  }
  return null;
};

export const regressionGuard: Guard = (run) => run.loop.regression ?? null;

export const budgetGuard: Guard = (run, next, pipeline) => {
  const isLlm = pipeline.gates[next]?.kind === 'llm';
  if (isLlm && run.budget.spent_usd >= run.budget.limit_usd) {
    return `Run budget reached ($${run.budget.spent_usd.toFixed(2)} of $${run.budget.limit_usd.toFixed(2)})`;
  }
  return null;
};

export const defaultGuards: Guard[] = [budgetGuard, regressionGuard, fixLimitGuard, stagnationGuard];
