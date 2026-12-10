import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { z } from 'zod';
import { createRun, drive, harnessSha, initFixture, runTokens, type Env } from '../cli/commands.js';
import { ModeSchema, parseArtifact, type Run } from '../config/schemas.js';
import { git } from '../maestro/workspace.js';
import { gradeTask, listTasks, loadTask, type Grade } from './tasks.js';

const EvalResultSchema = z.object({
  task: z.string(),
  run_id: z.string(),
  at: z.string(),
  // The harness had uncommitted changes: the result may not match its commit.
  dirty: z.boolean(),
  run_status: z.string(),
  // Done without a human and the hidden grader passed.
  passed: z.boolean(),
  grade: z
    .object({
      passed: z.boolean(),
      checks: z.array(z.object({ name: z.string(), passed: z.boolean(), detail: z.string() })),
    })
    .nullable(),
  cost_usd: z.number().nonnegative(),
  tokens: z.int().nonnegative(),
  mode: ModeSchema.nullable(),
  fix_iterations: z.int().nonnegative(),
  // Times the run stopped for a person (plan approval, escalation). An eval never answers them.
  interventions: z.int().nonnegative(),
});
export type EvalResult = z.infer<typeof EvalResultSchema>;

const EvalFileSchema = z.object({ harness_sha: z.string(), results: z.array(EvalResultSchema) });
type EvalFile = z.infer<typeof EvalFileSchema>;

const resultsDir = (root: string) => join(root, 'evals', 'results');

export interface EvalOptions {
  tasks?: string[];
  mode?: Run['mode'];
  budget?: number;
}

function isDirty(root: string): boolean {
  try {
    return git(root, ['status', '--porcelain', '--', '.', ':(exclude)evals/results']) !== '';
  } catch {
    return true;
  }
}

function readEvalFile(path: string, sha: string): EvalFile {
  return existsSync(path) ? parseArtifact(EvalFileSchema, JSON.parse(readFileSync(path, 'utf8')), path) : { harness_sha: sha, results: [] };
}

function interventions(env: Env, runId: string): number {
  return env.store.readEvents(runId).filter((e) => e.type === 'approval.requested' || e.type === 'escalation.raised').length;
}

// Runs each golden task on a fresh copy of its fixture, unattended, and grades what the run left behind.
// Results are appended to evals/results/<harness sha>.json after each task, so a crash keeps what finished.
export async function runEval(env: Env, options: EvalOptions = {}, signal?: AbortSignal): Promise<EvalResult[]> {
  const tasks = options.tasks?.length ? options.tasks.map((id) => loadTask(env.harnessRoot, id)) : listTasks(env.harnessRoot);
  const sha = harnessSha(env.harnessRoot) ?? 'uncommitted';
  const dirty = sha === 'uncommitted' || isDirty(env.harnessRoot);
  const path = join(resultsDir(env.harnessRoot), `${sha}.json`);
  const stamp = env.now().toISOString().replace(/[:.]/g, '-');
  const results: EvalResult[] = [];

  for (const task of tasks) {
    if (signal?.aborted) break;
    const repo = initFixture(env, task.fixture, join(env.home, 'eval-repos', `${stamp}-${task.id}`));
    const created = createRun(env, {
      repo,
      task: task.id,
      ...(options.mode ? { mode: options.mode } : {}),
      ...(options.budget !== undefined ? { budget: options.budget } : {}),
    });
    env.print(`Tarefa ${task.id}: run ${created.run_id}`);
    const run = await drive(env, created.run_id, signal);
    const grade: Grade | null = existsSync(run.worktree) ? await gradeTask(env.harnessRoot, task, run.worktree) : null;
    const result = parseArtifact(
      EvalResultSchema,
      {
        task: task.id,
        run_id: run.run_id,
        at: env.now().toISOString(),
        dirty,
        run_status: run.status,
        passed: run.status === 'succeeded' && grade?.passed === true,
        grade,
        cost_usd: run.budget.spent_usd,
        tokens: runTokens(run),
        mode: run.mode ?? null,
        fix_iterations: run.loop.fix_iterations,
        interventions: interventions(env, run.run_id),
      },
      'eval result',
    );
    results.push(result);
    const file = readEvalFile(path, sha);
    file.results.push(result);
    mkdirSync(resultsDir(env.harnessRoot), { recursive: true });
    writeFileSync(path, `${JSON.stringify(file, null, 2)}\n`);
    env.print(`  ${result.passed ? 'aprovada' : 'reprovada'} (run ${run.status}, grader ${grade ? (grade.passed ? 'ok' : 'falhou') : 'não rodou'}, US$ ${result.cost_usd.toFixed(3)})`);
  }
  return results;
}

export interface BaselineEntry {
  task: string;
  cost_usd: number;
}

const avg = (values: number[]) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : NaN);
const usd = (n: number) => (Number.isNaN(n) ? '-' : n.toFixed(3));

// Compares harness commits with each other and with the baseline (the same tasks done interactively).
export function evalReport(root: string, baselines: BaselineEntry[]): string {
  const dir = resultsDir(root);
  const files = existsSync(dir)
    ? readdirSync(dir)
        .filter((file) => file.endsWith('.json'))
        .map((file) => readEvalFile(join(dir, file), basename(file, '.json')))
        .filter((file) => file.results.length > 0)
    : [];
  if (!files.length) return 'Sem resultados de eval ainda. Rode `orc eval`.';
  // Oldest first, by the first result of each commit.
  files.sort((a, b) => a.results[0]!.at.localeCompare(b.results[0]!.at));
  const label = (file: EvalFile) => `${file.harness_sha}${file.results.some((r) => r.dirty) ? '*' : ''}`;

  const summary = ['Harness | runs | aprovadas | US$ médio | tokens médios | US$ por aprovada | intervenções', '---|---|---|---|---|---|---'];
  for (const file of files) {
    const rs = file.results;
    const passed = rs.filter((r) => r.passed);
    const total = rs.reduce((sum, r) => sum + r.cost_usd, 0);
    summary.push(
      [
        label(file),
        rs.length,
        `${passed.length} (${Math.round((passed.length / rs.length) * 100)}%)`,
        usd(avg(rs.map((r) => r.cost_usd))),
        Math.round(avg(rs.map((r) => r.tokens))),
        passed.length ? usd(total / passed.length) : '-',
        rs.reduce((sum, r) => sum + r.interventions, 0),
      ].join(' | '),
    );
  }

  const tasks = [...new Set(files.flatMap((file) => file.results.map((r) => r.task)))].sort();
  const perTask = [`Tarefa | baseline US$ | ${files.map(label).join(' | ')}`, `---|---|${files.map(() => '---').join('|')}`];
  for (const task of tasks) {
    const cells = files.map((file) => {
      const rs = file.results.filter((r) => r.task === task);
      if (!rs.length) return '-';
      return `${rs.filter((r) => r.passed).length}/${rs.length} US$ ${usd(avg(rs.map((r) => r.cost_usd)))}`;
    });
    perTask.push([task, usd(avg(baselines.filter((b) => b.task === task).map((b) => b.cost_usd))), ...cells].join(' | '));
  }
  const notes = ['', 'Células: aprovadas/runs e custo médio por run.'];
  if (files.some((file) => file.results.some((r) => r.dirty))) notes.push('* alterações não commitadas no harness quando a eval rodou.');
  return [...summary, '', ...perTask, ...notes].join('\n');
}
