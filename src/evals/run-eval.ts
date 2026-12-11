import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { z } from 'zod';
import { createRun, drive, harnessSha, initFixture, runTokens, type Env } from '../cli/commands.js';
import { detectFlavor } from '../config/flavor.js';
import { ModeSchema, parseArtifact, type Run } from '../config/schemas.js';
import { runCommandIn } from '../gates/checks.js';
import { usageTokens } from '../gates/llm.js';
import { git, slugify } from '../maestro/workspace.js';
import { gradeTask, listTasks, loadTask, type Grade, type Task } from './tasks.js';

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
      hidden: z.object({ passed: z.int().nonnegative(), total: z.int().nonnegative() }).nullable().optional(),
    })
    .nullable(),
  cost_usd: z.number().nonnegative(),
  tokens: z.int().nonnegative(),
  mode: ModeSchema.nullable(),
  fix_iterations: z.int().nonnegative(),
  // Times the run stopped for a person (plan approval, escalation). An eval never answers them.
  interventions: z.int().nonnegative(),
  // Wall-clock seconds from the request to the finished code (setup included, grading excluded).
  duration_s: z.number().nonnegative().optional(),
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
    const started = env.now().getTime();
    const created = createRun(env, {
      repo,
      task: task.id,
      ...(options.mode ? { mode: options.mode } : {}),
      ...(options.budget !== undefined ? { budget: options.budget } : {}),
    });
    env.print(`Tarefa ${task.id}: run ${created.run_id}`);
    const run = await drive(env, created.run_id, signal);
    const durationS = (env.now().getTime() - started) / 1000;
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
        duration_s: durationS,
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

const baselineDir = (root: string) => join(resultsDir(root), 'baseline');
const BaselineFileSchema = z.object({ model: z.string(), results: z.array(EvalResultSchema) });
type BaselineFile = z.infer<typeof BaselineFileSchema>;
const SETUP_TIMEOUT_MS = 15 * 60_000;

export interface BaselineOptions {
  tasks?: string[];
  // Defaults to the plan model: the strongest one the harness uses.
  model?: string;
  budget?: number;
}

// What a developer would paste into a plain Claude Code session: the request and its acceptance criteria.
export function baselinePrompt(task: Task): string {
  return task.acceptance.length ? `${task.prompt.trim()}\n\nAcceptance criteria:\n${task.acceptance.map((a) => `- ${a}`).join('\n')}` : task.prompt.trim();
}

// The same golden tasks done by one plain Claude Code session, with the developer's own settings and no
// harness: no plan gate, no checks, no independent review. It is the comparison point, so it deliberately
// skips the gate isolation check; it keeps a budget cap and the flavor's permissions (same tools as the executor).
export async function runBaseline(env: Env, options: BaselineOptions = {}, signal?: AbortSignal): Promise<EvalResult[]> {
  const tasks = options.tasks?.length ? options.tasks.map((id) => loadTask(env.harnessRoot, id)) : listTasks(env.harnessRoot);
  const model = options.model ?? env.config.models.plan;
  if (!model) throw new Error('No model for the baseline: pass --model');
  const path = join(baselineDir(env.harnessRoot), `${slugify(model, 48)}.json`);
  const stamp = env.now().toISOString().replace(/[:.]/g, '-');
  const results: EvalResult[] = [];

  for (const task of tasks) {
    if (signal?.aborted) break;
    const repo = initFixture(env, task.fixture, join(env.home, 'eval-repos', `${stamp}-${task.id}-baseline`));
    const flavor = detectFlavor(join(env.harnessRoot, 'flavors'), repo);
    if (!flavor) throw new Error(`No flavor matches the fixture of ${task.id}`);
    env.print(`Tarefa ${task.id}: sessão única (${model})`);
    const started = env.now().getTime();
    for (const argv of flavor.setup) {
      const out = await runCommandIn(repo, argv, SETUP_TIMEOUT_MS);
      if (out.exitCode !== 0) throw new Error(`Setup command failed: ${argv.join(' ')}\n${(out.stderr || out.stdout).trim()}`);
    }
    const session = await env.claude({
      cwd: repo,
      prompt: baselinePrompt(task),
      model,
      maxBudgetUsd: options.budget ?? env.config.budget.run_usd,
      settingSources: 'user,project,local',
      permissionMode: 'dontAsk',
      allowedTools: ['Read', 'Edit', 'Write', 'Grep', 'Glob', ...flavor.permissions.allow],
      disallowedTools: flavor.permissions.deny,
      timeoutMs: env.config.gate_timeout_min * 60_000,
      // Auto memory off so test repositories never write into the developer's memory folder; the
      // baseline flag keeps the plugin's session hook (build, panel) out of these sessions.
      env: { ...process.env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', ORCHESTRATOR_BASELINE: '1' },
      ...(signal ? { signal } : {}),
    });
    const durationS = (env.now().getTime() - started) / 1000;
    const grade = await gradeTask(env.harnessRoot, task, repo);
    const tokens = usageTokens(session.usage);
    const result = parseArtifact(
      EvalResultSchema,
      {
        task: task.id,
        run_id: session.sessionId || '-',
        at: env.now().toISOString(),
        dirty: false,
        run_status: session.subtype,
        passed: session.ok && grade.passed,
        grade,
        cost_usd: session.costUsd,
        tokens: tokens ? tokens.input + tokens.output + tokens.cache_read + tokens.cache_creation : 0,
        mode: null,
        fix_iterations: 0,
        interventions: 0,
        duration_s: durationS,
      },
      'baseline result',
    );
    results.push(result);
    const file: BaselineFile = existsSync(path) ? parseArtifact(BaselineFileSchema, JSON.parse(readFileSync(path, 'utf8')), path) : { model, results: [] };
    file.results.push(result);
    mkdirSync(baselineDir(env.harnessRoot), { recursive: true });
    writeFileSync(path, `${JSON.stringify(file, null, 2)}\n`);
    env.print(`  ${result.passed ? 'aprovada' : 'reprovada'} (sessão ${session.subtype}, grader ${grade.passed ? 'ok' : 'falhou'}, US$ ${result.cost_usd.toFixed(3)}, ${Math.round(durationS)}s)`);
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
  const open = readBaselineFiles(root);
  if (!files.length && !open.length) return 'Sem resultados de eval ainda. Rode `orc eval`.';
  // Oldest first, by the first result of each commit.
  files.sort((a, b) => a.results[0]!.at.localeCompare(b.results[0]!.at));
  const label = (file: EvalFile) => `${file.harness_sha}${file.results.some((r) => r.dirty) ? '*' : ''}`;
  const comparison = open.length ? ['', ...openComparison(open, files.at(-1) ? { label: `harness ${label(files.at(-1)!)}`, results: files.at(-1)!.results } : null)] : [];
  if (!files.length) return comparison.slice(1).join('\n');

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
  return [...summary, '', ...perTask, ...notes, ...comparison].join('\n');
}

function readBaselineFiles(root: string): BaselineFile[] {
  const dir = baselineDir(root);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((file) => file.endsWith('.json'))
    .sort()
    .map((file) => parseArtifact(BaselineFileSchema, JSON.parse(readFileSync(join(dir, file), 'utf8')), file))
    .filter((file) => file.results.length > 0);
}

interface Side {
  label: string;
  results: EvalResult[];
}

// Share of hidden assertions that passed, over every graded result that had hidden tests.
function hiddenShare(results: EvalResult[]): string {
  const graded = results.flatMap((r) => (r.grade?.hidden ? [r.grade.hidden] : []));
  const total = graded.reduce((sum, h) => sum + h.total, 0);
  return total ? `${Math.round((graded.reduce((sum, h) => sum + h.passed, 0) / total) * 100)}%` : '-';
}

function seconds(results: EvalResult[]): string {
  const timed = results.flatMap((r) => (r.duration_s === undefined ? [] : [r.duration_s]));
  return timed.length ? `${Math.round(avg(timed))}s` : '-';
}

// The same golden tasks done by one plain Claude Code session (orc eval baseline) and by the latest harness commit.
function openComparison(open: BaselineFile[], harness: Side | null): string[] {
  const sides: Side[] = [...open.map((file) => ({ label: `LLM aberta ${file.model}`, results: file.results })), ...(harness ? [harness] : [])];
  const lines = ['Harness × LLM aberta (mesmas tarefas, mesmo grader)', '', 'Lado | runs | aprovadas | testes ocultos | US$ médio | tempo médio', '---|---|---|---|---|---'];
  for (const side of sides) {
    const rs = side.results;
    const passed = rs.filter((r) => r.passed).length;
    lines.push([side.label, rs.length, `${passed} (${Math.round((passed / rs.length) * 100)}%)`, hiddenShare(rs), usd(avg(rs.map((r) => r.cost_usd))), seconds(rs)].join(' | '));
  }
  const tasks = [...new Set(sides.flatMap((side) => side.results.map((r) => r.task)))].sort();
  lines.push('', `Tarefa | ${sides.map((side) => side.label).join(' | ')}`, `---|${sides.map(() => '---').join('|')}`);
  for (const task of tasks) {
    const cells = sides.map((side) => {
      const rs = side.results.filter((r) => r.task === task);
      if (!rs.length) return '-';
      return `${rs.filter((r) => r.passed).length}/${rs.length} · ocultos ${hiddenShare(rs)} · US$ ${usd(avg(rs.map((r) => r.cost_usd)))} · ${seconds(rs)}`;
    });
    lines.push([task, ...cells].join(' | '));
  }
  lines.push('', 'Testes ocultos: asserções do grader que passaram, somadas sobre os runs. Tempo: do pedido ao código pronto, com setup.');
  return lines;
}
