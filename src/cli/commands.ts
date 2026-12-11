import { execFileSync } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { personalSkillNames } from '../config/assembler.js';
import { loadConfig, orchestratorHome, type OrchestratorConfig } from '../config/config.js';
import { detectFlavor, flavorRef, loadFlavor, type Flavor } from '../config/flavor.js';
import { parseArtifact, type ReviewTarget, type Run } from '../config/schemas.js';
import { loadTask } from '../evals/tasks.js';
import { buildHandlers } from '../gates/index.js';
import type { GhFn } from '../gates/deliver.js';
import type { ClaudeFn } from '../gates/llm.js';
import { Maestro, releasePause } from '../maestro/engine.js';
import { defaultGuards } from '../maestro/guards.js';
import { loadPipeline } from '../maestro/pipeline.js';
import { RunStore } from '../maestro/run-store.js';
import { RepoLock, branchName, git, removeWorktree, reviewTarget, worktreePath } from '../maestro/workspace.js';
import { runClaude } from '../runner/gate-runner.js';
import { notifyRun, osascriptNotifier, type Notifier } from './notify.js';

export const harnessRoot = fileURLToPath(new URL('../../', import.meta.url));

export interface Env {
  home: string;
  harnessRoot: string;
  config: OrchestratorConfig;
  store: RunStore;
  claude: ClaudeFn;
  gh?: GhFn;
  notify?: Notifier;
  print: (text: string) => void;
  now: () => Date;
}

export function defaultEnv(print: (text: string) => void = console.log): Env {
  const home = orchestratorHome();
  return {
    home,
    harnessRoot,
    config: loadConfig(join(home, 'config.yaml')),
    store: new RunStore(join(home, 'runs')),
    claude: (options) => runClaude(options),
    ...(process.platform === 'darwin' ? { notify: osascriptNotifier } : {}),
    print,
    now: () => new Date(),
  };
}

function flavorForRun(env: Env, run: Run): Flavor {
  return loadFlavor(join(env.harnessRoot, 'flavors', run.flavor.split('@')[0]!));
}

// Runs the Maestro on a run while holding the repo lock; Ctrl-C or `orc abort` stops the active session.
// `signal` lets a long-lived host (the panel server) stop one run without signalling the process.
export async function drive(env: Env, runId: string, signal?: AbortSignal): Promise<Run> {
  const run = env.store.load(runId);
  const flavor = flavorForRun(env, run);
  const pipeline = loadPipeline(join(env.harnessRoot, 'pipelines', `${run.pipeline.split('@')[0]}.yaml`));
  const lock = RepoLock.acquire(env.home, run.repo, run.run_id);
  const controller = new AbortController();
  const onSignal = () => controller.abort();
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  if (signal?.aborted) controller.abort();
  signal?.addEventListener('abort', onSignal, { once: true });
  try {
    const handlers = buildHandlers(
      {
        config: env.config,
        flavor,
        harnessRoot: env.harnessRoot,
        personalSkills: personalSkillNames(),
        claude: env.claude,
        gitAuthor: env.config.git_author,
        signal: controller.signal,
        home: env.home,
      },
      env.gh,
    );
    let result = await new Maestro({ store: env.store, pipeline, handlers, guards: defaultGuards, now: env.now }).run(runId);
    if (controller.signal.aborted) {
      result = { ...env.store.load(runId), status: 'aborted', updated_at: env.now().toISOString() };
      env.store.save(result);
    }
    if (env.notify && env.config.notifications) notifyRun(env.notify, result, env.config.language);
    return result;
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    signal?.removeEventListener('abort', onSignal);
    lock.release();
  }
}

export interface RunArgs {
  prompt?: string;
  task?: string;
  repo: string;
  base?: string;
  mode?: Run['mode'];
  acceptance?: string[];
  budget?: number;
  pipeline?: 'feature' | 'plan-only' | 'review-only';
  // review-only: force what to review; by default reviewTarget decides.
  target?: ReviewTarget;
}

export function createRun(env: Env, args: RunArgs): Run {
  const repo = resolve(args.repo);
  git(repo, ['rev-parse', '--git-dir']);
  const task = args.task ? loadTask(env.harnessRoot, args.task) : undefined;
  const prompt = args.prompt ?? task?.prompt ?? (args.pipeline === 'review-only' ? 'Review the changes on this branch.' : undefined);
  if (!prompt) throw new Error('Give a prompt or --task');

  const flavor = detectFlavor(join(env.harnessRoot, 'flavors'), repo);
  if (!flavor) throw new Error(`No flavor matches ${repo}`);

  const pipeline = args.pipeline ?? 'feature';
  // plan-only and review-only read the user's checkout in place; only feature gets a worktree.
  const inPlace = pipeline !== 'feature';
  const current = git(repo, ['branch', '--show-current']);
  const base = args.base ?? (pipeline === 'review-only' ? 'main' : current);
  const target = pipeline === 'review-only' ? (args.target ?? reviewTarget(repo, base)) : undefined;
  if (pipeline === 'review-only' && !target) {
    throw new Error(`Nothing to review: no uncommitted changes and HEAD has no commits beyond ${base}`);
  }
  const runId = env.store.nextRunId();
  const now = env.now().toISOString();
  const run: Run = {
    run_id: runId,
    intent: task?.intent ?? 'feature',
    ...(task ? { task: task.id } : {}),
    pipeline: `${pipeline}@1`,
    flavor: flavorRef(flavor),
    mode: args.mode ?? 'standard',
    repo,
    base,
    branch: inPlace ? current || 'HEAD' : branchName(runId, prompt),
    worktree: inPlace ? repo : worktreePath(env.home, runId),
    ...(target ? { target } : {}),
    harness_sha: harnessSha(env.harnessRoot),
    status: 'queued',
    current_gate: 'intake',
    gates: {},
    loop: { fix_iterations: 0, max: 2, fingerprints: [] },
    budget: { limit_usd: args.budget ?? env.config.budget.run_usd, spent_usd: 0 },
    approvals: [],
    created_at: now,
    updated_at: now,
  };
  env.store.create(run);
  env.store.writeArtifact(runId, 'request.json', {
    run_id: runId,
    prompt,
    intent: run.intent,
    repo,
    base,
    flavor: run.flavor,
    // Only an explicit --mode goes in the request; otherwise intake decides.
    ...(args.mode ? { mode: args.mode } : {}),
    acceptance: [...(task?.acceptance ?? []), ...(args.acceptance ?? [])],
    created_at: now,
  });
  return run;
}

export function harnessSha(root: string): string | undefined {
  try {
    return git(root, ['rev-parse', '--short', 'HEAD']);
  } catch {
    return undefined;
  }
}

export function formatRun(run: Run): string {
  const lines = [
    `Run ${run.run_id}  ${run.status}${run.current_gate ? `  (gate: ${run.current_gate})` : ''}`,
    `  repo:   ${run.repo}`,
    `  branch: ${run.branch}`,
    `  custo:  US$ ${run.budget.spent_usd.toFixed(3)} de US$ ${run.budget.limit_usd.toFixed(2)}`,
  ];
  if (run.mode_reason) lines.push(`  modo:   ${run.mode} (${run.mode_reason})`);
  if (run.review_depth) lines.push(`  review: ${run.review_depth.depth} (${run.review_depth.reason})`);
  if (run.pause) lines.push(`  motivo da pausa: ${run.pause.reason}`);
  if (run.error) lines.push(`  erro: ${run.error}`);
  for (const [gate, state] of Object.entries(run.gates)) {
    if (!state) continue;
    const tokens =
      (state.tokens ? `  tokens in/out/cache ${state.tokens.input}/${state.tokens.output}/${state.tokens.cache_read}` : '') +
      (state.context_tokens !== undefined ? `  contexto inicial ${state.context_tokens}` : '') +
      (state.advisor ? `  advisor ${state.advisor.calls}x US$ ${state.advisor.cost_usd.toFixed(3)}` : '');
    lines.push(
      `  - ${gate.padEnd(8)} ${state.status.padEnd(9)} ${state.result ?? ''}`.padEnd(32) +
        ` US$ ${state.cost_usd.toFixed(3)}${state.model ? `  ${state.model}` : ''}${tokens}`,
    );
  }
  if (run.status === 'awaiting_approval') lines.push(`\nPróximo passo: orc approve ${run.run_id}  |  orc reject ${run.run_id}`);
  if (run.status === 'awaiting_human') {
    lines.push(`\nPróximo passo: orc guide ${run.run_id} "<orientação>"  |  orc draft ${run.run_id}  |  orc resume ${run.run_id}  |  orc abort ${run.run_id}`);
  }
  return lines.join('\n');
}

export function listRuns(env: Env, limit = 10): Run[] {
  const root = join(env.home, 'runs');
  if (!existsSync(root)) return [];
  return readdirSync(root)
    .filter((id) => /^\d+$/.test(id))
    .sort()
    .reverse()
    .slice(0, limit)
    .map((id) => env.store.load(id));
}

function requireStatus(run: Run, ...allowed: Run['status'][]): void {
  if (!allowed.includes(run.status)) {
    throw new Error(`Run ${run.run_id} is ${run.status}; this command needs ${allowed.join(' or ')}`);
  }
}

export function approve(env: Env, runId: string, decision: 'approved' | 'rejected', note?: string): Run {
  const run = env.store.load(runId);
  requireStatus(run, 'awaiting_approval');
  const gate = run.current_gate ?? 'plan';
  run.approvals.push({ gate, by: 'user', decision, ...(note ? { note } : {}), at: env.now().toISOString() });
  const next = decision === 'approved' ? releasePause(run) : { ...run, status: 'aborted' as const };
  env.store.save(next);
  env.store.appendEvent(runId, 'approval.resolved', { decision, ...(note ? { note } : {}) }, gate);
  return next;
}

export function guide(env: Env, runId: string, text: string): Run {
  const run = env.store.load(runId);
  requireStatus(run, 'awaiting_human');
  run.guidance = [...(run.guidance ?? []), text];
  // Guidance on a fix escalation buys exactly one more fix iteration.
  if (run.pause?.kind === 'escalation' && run.current_gate === 'fix') run.loop.max = run.loop.fix_iterations + 1;
  delete run.loop.regression;
  const next = releasePause(run);
  env.store.save(next);
  env.store.appendEvent(runId, 'approval.resolved', { decision: 'guided', note: text }, run.current_gate ?? undefined);
  return next;
}

export function draft(env: Env, runId: string): Run {
  const run = env.store.load(runId);
  requireStatus(run, 'awaiting_human');
  const next = releasePause({ ...run, draft: true, current_gate: 'deliver' });
  env.store.save(next);
  env.store.appendEvent(runId, 'approval.resolved', { decision: 'draft' }, 'deliver');
  return next;
}

export function resume(env: Env, runId: string): Run {
  const run = env.store.load(runId);
  requireStatus(run, 'awaiting_human', 'awaiting_approval', 'running', 'queued', 'failed');
  const next = run.status === 'running' || run.status === 'queued' ? run : releasePause(run);
  // A failed run restarts at the gate that failed (e.g. after fixing the environment).
  delete next.error;
  delete next.loop.regression;
  env.store.save(next);
  return next;
}

export function abort(env: Env, runId: string): Run {
  const run = env.store.load(runId);
  const lockPath = RepoLock.lockPath(env.home, run.repo);
  if (existsSync(lockPath)) {
    const owner = JSON.parse(readFileSync(lockPath, 'utf8')) as { pid: number; run_id: string };
    if (owner.run_id === runId && owner.pid !== process.pid) {
      try {
        // The owning process aborts its active session and marks the run aborted itself.
        process.kill(owner.pid, 'SIGTERM');
        return run;
      } catch {
        // owner already gone: fall through and mark it here
      }
    }
  }
  const next = { ...run, status: 'aborted' as const, updated_at: env.now().toISOString() };
  env.store.save(next);
  return next;
}

// Removes worktrees of finished runs. Branches are kept.
export function clean(env: Env): string[] {
  const removed: string[] = [];
  for (const run of listRuns(env, Number.MAX_SAFE_INTEGER)) {
    // Runs that worked in the user's own checkout (plan-only, review-only) have nothing to remove.
    if (run.worktree === run.repo) continue;
    if (['succeeded', 'failed', 'aborted'].includes(run.status) && existsSync(run.worktree)) {
      removeWorktree(run.repo, run.worktree);
      removed.push(run.worktree);
    }
  }
  return removed;
}

// Copies a fixture into dest as a fresh git repository with one commit.
export function initFixture(env: Env, name: string, dest: string): string {
  const source = join(env.harnessRoot, 'evals', 'fixtures', name);
  if (!existsSync(source)) throw new Error(`Unknown fixture "${name}"`);
  const target = resolve(dest);
  if (existsSync(target)) throw new Error(`${target} already exists`);
  cpSync(source, target, { recursive: true, filter: (path) => !path.includes('node_modules') });
  const author = env.config.git_author;
  const run = (args: string[]) => execFileSync('git', args, { cwd: target, stdio: 'ignore' });
  run(['init', '-q', '-b', 'main']);
  run(['add', '-A']);
  run(['-c', `user.name=${author.name}`, '-c', `user.email=${author.email}`, 'commit', '-q', '-m', `fixture: ${name}`]);
  return target;
}

const BaselineSchema = z.object({
  task: z.string(),
  cost_usd: z.number().nonnegative(),
  tokens: z.int().nonnegative(),
  note: z.string().optional(),
  at: z.string(),
});
type Baseline = z.infer<typeof BaselineSchema>;

export function addBaseline(env: Env, entry: Omit<Baseline, 'at'>): void {
  mkdirSync(env.home, { recursive: true });
  const line = parseArtifact(BaselineSchema, { ...entry, at: env.now().toISOString() }, 'baseline');
  appendFileSync(join(env.home, 'baseline.jsonl'), `${JSON.stringify(line)}\n`);
}

export function runTokens(run: Run): number {
  return Object.values(run.gates).reduce(
    (sum, s) => sum + (s?.tokens ? s.tokens.input + s.tokens.output + s.tokens.cache_read + s.tokens.cache_creation : 0),
    0,
  );
}

export function readBaselines(env: Env): Baseline[] {
  const path = join(env.home, 'baseline.jsonl');
  return existsSync(path)
    ? readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map((l) => BaselineSchema.parse(JSON.parse(l)))
    : [];
}

// Baseline (same task done interactively) vs Orchestrator runs, per task.
export function report(env: Env): string {
  const baselines = readBaselines(env);
  const all = listRuns(env, Number.MAX_SAFE_INTEGER);
  const runs = all.filter((r) => r.task);
  const tasks = [...new Set([...baselines.map((b) => b.task), ...runs.map((r) => r.task!)])].sort();
  const features = all.filter((r) => r.pipeline.startsWith('feature@'));
  if (!tasks.length && !features.length) return 'Sem dados ainda. Registre a baseline com `orc baseline` e rode tarefas com `orc run --task`.';

  const avg = (values: number[]) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : NaN);
  const fmt = (n: number, digits = 3) => (Number.isNaN(n) ? '-' : n.toFixed(digits));
  const byMode = modeTable(features, avg, fmt);
  if (!tasks.length) return byMode;
  const lines = ['Tarefa | baseline US$ | baseline tokens | runs ok | Orchestrator US$ | Orchestrator tokens', '---|---|---|---|---|---'];
  for (const task of tasks) {
    const b = baselines.filter((x) => x.task === task);
    const ok = runs.filter((r) => r.task === task && r.status === 'succeeded');
    lines.push(
      [
        task,
        fmt(avg(b.map((x) => x.cost_usd))),
        fmt(avg(b.map((x) => x.tokens)), 0),
        `${ok.length}/${runs.filter((r) => r.task === task).length}`,
        fmt(avg(ok.map((r) => r.budget.spent_usd))),
        fmt(avg(ok.map(runTokens)), 0),
      ].join(' | '),
    );
  }
  return features.length ? `${lines.join('\n')}\n\n${byMode}` : lines.join('\n');
}

// Cost of a finished feature run per final mode; the M1 goal is quick under 30% of standard.
function modeTable(runs: Run[], avg: (v: number[]) => number, fmt: (n: number, digits?: number) => string): string {
  const lines = ['Modo | runs ok | US$ médio | tokens médios | vs standard', '---|---|---|---|---'];
  const cost = (mode: Run['mode']) => avg(runs.filter((r) => r.mode === mode && r.status === 'succeeded').map((r) => r.budget.spent_usd));
  const standard = cost('standard');
  for (const mode of ['quick', 'standard', 'full'] as const) {
    const of = runs.filter((r) => r.mode === mode);
    const ok = of.filter((r) => r.status === 'succeeded');
    const ratio = cost(mode) / standard;
    lines.push(
      [mode, `${ok.length}/${of.length}`, fmt(cost(mode)), fmt(avg(ok.map(runTokens)), 0), Number.isFinite(ratio) ? `${Math.round(ratio * 100)}%` : '-'].join(' | '),
    );
  }
  const quick = cost('quick') / standard;
  if (Number.isFinite(quick)) lines.push('', `Meta do M1 (quick < 30% do standard): ${Math.round(quick * 100)}% ${quick < 0.3 ? 'atingida' : 'não atingida'}`);
  return lines.join('\n');
}
