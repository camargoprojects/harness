import { execFileSync } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { personalSkillNames } from '../config/assembler.js';
import { loadConfig, orchestratorHome, projectsDir, type OrchestratorConfig } from '../config/config.js';
import { addRepoFromUrl } from '../config/repos.js';
import { detectFlavor, flavorRef, loadFlavor, type Flavor } from '../config/flavor.js';
import {
  PROJECT_DIR,
  PROJECT_FILE,
  excludeProjectDir,
  projectSkeleton,
  projectState,
  approvalReason,
  approveProject,
  engineVersion,
  mergeFlavor,
  needsApproval,
  parseProjectFile,
  projectHash,
  readProjectFile,
  satisfies,
} from '../config/project.js';
import { KnowledgeSnapshotSchema, ProjectArtifactSchema, type KnowledgeEdge, RepoLessonsSchema, parseArtifact, type ProjectArtifact, type RepoEvidence, type ReviewTarget, type Run } from '../config/schemas.js';
import { loadTask } from '../evals/tasks.js';
import { issueAcceptance, issuePrompt, readIssue } from './issue.js';
import { REPO_LESSONS_DIR, findLesson, lessonText, readRepoLessons, retireLesson } from '../lessons/lessons.js';
import { readKnowledge } from '../knowledge/knowledge.js';
import { buildHandlers } from '../gates/index.js';
import { gh, type GhFn } from '../gates/deliver.js';
import type { ClaudeFn } from '../gates/llm.js';
import { Maestro, releasePause } from '../maestro/engine.js';
import { defaultGuards } from '../maestro/guards.js';
import { loadPipeline } from '../maestro/pipeline.js';
import { RunStore } from '../maestro/run-store.js';
import { RepoLock, branchName, commitAll, createWorktree, git, removeWorktree, reviewTarget, worktreePath } from '../maestro/workspace.js';
import { runClaude } from '../runner/gate-runner.js';
import { caffeinate, type KeepAwake } from './awake.js';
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
  keepAwake?: KeepAwake;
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
    ...(process.platform === 'darwin' ? { notify: osascriptNotifier, keepAwake: caffeinate } : {}),
    print,
    now: () => new Date(),
  };
}

// The engine flavor plus what the project's .orchestrator/flavor.yaml added, as read when the run was created.
function flavorForRun(env: Env, run: Run): Flavor {
  const flavor = loadFlavor(join(env.harnessRoot, 'flavors', run.flavor.split('@')[0]!));
  return mergeFlavor(flavor, projectOf(env, run)?.project ?? null);
}

function projectOf(env: Env, run: Run): ProjectArtifact | null {
  if (!env.store.listArtifacts(run.run_id).includes('project.json')) return null;
  return parseArtifact(ProjectArtifactSchema, env.store.readArtifact(run.run_id, 'project.json'), 'project.json');
}

function engineFlavor(env: Env, id: string): Flavor {
  const dir = join(env.harnessRoot, 'flavors', id);
  if (!existsSync(join(dir, 'flavor.yaml'))) throw new Error(`${PROJECT_FILE} extends "${id}", which is not a flavor of this harness`);
  return loadFlavor(dir);
}

// Runs the Maestro on a run while holding the repo lock; Ctrl-C or `orc abort` stops the active session.
// `signal` lets a long-lived host (the panel server) stop one run without signalling the process.
export async function drive(env: Env, runId: string, signal?: AbortSignal): Promise<Run> {
  const run = env.store.load(runId);
  const flavor = flavorForRun(env, run);
  const project = projectOf(env, run);
  // Defense in depth: the project's commands never run on a machine that has not approved them.
  if (project && needsApproval(env.home, project) && (run.status === 'queued' || run.status === 'running')) {
    return pauseForProject(env, run, project);
  }
  const pipeline = loadPipeline(join(env.harnessRoot, 'pipelines', `${run.pipeline.split('@')[0]}.yaml`));
  const lock = RepoLock.acquire(env.home, run.repo, run.run_id);
  const release = env.keepAwake?.();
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
    release?.();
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
  // Knowledge links for this run (base -> gate); absent = each default base as its base.yaml declares.
  knowledge?: KnowledgeEdge[];
  // GitHub issue number: the issue becomes the request (body as specification, its acceptance criteria).
  issue?: number;
  // How the request showed its repository (requests from the cockpit and the panel); recorded in the run.
  repo_evidence?: RepoEvidence;
}

// A repository given by its GitHub link (the CLI and the panel's "Outro"): cloned into projects_dir when it is
// not on this machine yet, then registered.
export function addRepoLink(env: Env, url: string) {
  return addRepoFromUrl(env.home, url, env.now(), { projectsDir: projectsDir(env.config, env.harnessRoot), gh: env.gh ?? gh });
}

export function createRun(env: Env, args: RunArgs): Run {
  const repo = resolve(args.repo);
  git(repo, ['rev-parse', '--git-dir']);
  const task = args.task ? loadTask(env.harnessRoot, args.task) : undefined;
  // Read before the run exists: a missing or closed issue refuses the request without leaving a run behind.
  const issue = args.issue ? readIssue(repo, args.issue, env.gh) : undefined;
  const prompt = issue
    ? issuePrompt(issue, args.prompt ?? '')
    : (args.prompt ?? task?.prompt ?? (args.pipeline === 'review-only' ? 'Review the changes on this branch.' : undefined));
  if (!prompt) throw new Error('Give a prompt or --task');

  const pipeline = args.pipeline ?? 'feature';
  // plan-only and review-only read the user's checkout in place; only feature gets a worktree.
  const inPlace = pipeline !== 'feature';
  const current = git(repo, ['branch', '--show-current']);
  const base = args.base ?? (pipeline === 'review-only' ? 'main' : current);

  const projectSource = readProjectFile(repo, base || 'HEAD');
  const project = projectSource ? parseProjectFile(projectSource.text) : null;
  if (project?.requires && !satisfies(project.requires, engineVersion(env.harnessRoot))) {
    throw new Error(`${PROJECT_FILE} requires harness ${project.requires}; this one is ${engineVersion(env.harnessRoot)}`);
  }
  const flavor = project?.extends ? engineFlavor(env, project.extends) : detectFlavor(join(env.harnessRoot, 'flavors'), repo);
  if (!flavor) throw new Error(`No flavor matches ${repo}`);
  mergeFlavor(flavor, project);
  const target = pipeline === 'review-only' ? (args.target ?? reviewTarget(repo, base)) : undefined;
  if (pipeline === 'review-only' && !target) {
    throw new Error(`Nothing to review: no uncommitted changes and HEAD has no commits beyond ${base}`);
  }
  const baseCommit = (() => {
    try {
      return git(repo, ['rev-parse', `${base || 'HEAD'}^{commit}`]);
    } catch {
      return null;
    }
  })();
  // Read before the run exists: a link to an undeclared base refuses the request without leaving a run behind.
  const knowledge = baseCommit ? readKnowledge(repo, baseCommit, args.knowledge) : null;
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
    ...(args.repo_evidence ? { repo_evidence: args.repo_evidence } : {}),
    base,
    branch: inPlace ? current || 'HEAD' : branchName(runId, issue ? `issue-${issue.number}-${issue.title}` : prompt),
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
    acceptance: [...(task?.acceptance ?? []), ...(issue ? issueAcceptance(issue.body) : []), ...(args.acceptance ?? [])],
    ...(args.knowledge ? { knowledge: args.knowledge } : {}),
    ...(issue ? { issue: { number: issue.number, title: issue.title, url: issue.url } } : {}),
    created_at: now,
  });
  const repoLessons = baseCommit ? readRepoLessons(repo, baseCommit) : [];
  if (baseCommit && repoLessons.length) {
    const lessons = repoLessons.map(({ id, meta, body }) => ({ id, meta, body }));
    env.store.writeArtifact(runId, 'repo-lessons.json', parseArtifact(RepoLessonsSchema, { ref: baseCommit, lessons }, 'repo-lessons.json'));
  }
  if (knowledge && (knowledge.bases.length || knowledge.removed.length || knowledge.problems.length)) {
    env.store.writeArtifact(runId, 'knowledge.json', parseArtifact(KnowledgeSnapshotSchema, knowledge, 'knowledge.json'));
  }
  if (!projectSource || !project) return run;
  const artifact = parseArtifact(
    ProjectArtifactSchema,
    { path: PROJECT_FILE, source: projectSource.source, ref: projectSource.ref, hash: projectHash(projectSource.text), project },
    'project.json',
  );
  env.store.writeArtifact(runId, 'project.json', artifact);
  return needsApproval(env.home, artifact) ? pauseForProject(env, run, artifact) : run;
}

function pauseForProject(env: Env, run: Run, project: ProjectArtifact): Run {
  const reason = approvalReason(project.project);
  const paused: Run = { ...run, status: 'awaiting_approval', current_gate: 'intake', pause: { kind: 'approval', reason }, updated_at: env.now().toISOString() };
  env.store.save(paused);
  env.store.appendEvent(run.run_id, 'approval.requested', { reason, resume_at: 'intake' }, 'intake');
  return paused;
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
  // A pause at intake is the approval of the project's commands: remember it for this machine.
  const project = gate === 'intake' && decision === 'approved' ? projectOf(env, run) : null;
  if (project) approveProject(env.home, project.hash, run.repo, env.now());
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

export interface SharedLesson {
  branch: string;
  base: string;
  pushed: boolean;
  pr_url: string | null;
  note: string | null;
}

// Moves a lesson from this machine into its repository's .orchestrator/lessons as a reviewed change:
// a new branch with one commit (made here, never by an agent), pushed with a pull request when the
// repository has a remote and gh works. It never commits to the developer's current branch.
export function shareLesson(env: Env, id: string): SharedLesson {
  const lesson = findLesson(env.home, id, ['candidate', 'active']);
  const origin = lesson.meta.evidence.runs[0];
  const repo = lesson.meta.repo ?? (origin && existsSync(env.store.runDir(origin)) ? env.store.load(origin).repo : undefined);
  if (!repo || !existsSync(repo)) throw new Error(`Lesson "${id}" has no repository to go to (no repo and no origin run)`);
  const base = git(repo, ['branch', '--show-current']) || git(repo, ['rev-parse', 'HEAD']);
  const branch = `orchestrator/lesson-${id}`;
  if (git(repo, ['branch', '--list', branch])) throw new Error(`Branch ${branch} already exists in ${repo}`);

  const worktree = join(env.home, 'worktrees', `lesson-${id}`);
  createWorktree(repo, worktree, branch, base);
  let pushed = false;
  let prUrl: string | null = null;
  let note: string | null = null;
  try {
    const counters = { loaded: 0, helpful: 0, harmful: 0 };
    // The machine path of the repository means nothing to the rest of the team.
    const meta = { ...lesson.meta, scope: 'repo', status: 'active' as const, counters };
    delete meta.repo;
    mkdirSync(join(worktree, REPO_LESSONS_DIR), { recursive: true });
    writeFileSync(join(worktree, REPO_LESSONS_DIR, `${id}.md`), lessonText({ meta, body: lesson.body }));
    commitAll(worktree, `Add harness lesson: ${lesson.meta.title}`, env.config.git_author);
    const remote = (() => {
      try {
        return git(worktree, ['remote', 'get-url', 'origin']);
      } catch {
        return '';
      }
    })();
    if (!remote) {
      note = 'No "origin" remote; the branch was kept locally.';
    } else {
      try {
        git(worktree, ['push', '-u', 'origin', branch]);
        pushed = true;
        const body = `Lesson proposed by the Orchestrator retro (runs ${lesson.meta.evidence.runs.join(', ') || '-'}).\n\n${lesson.body}`;
        prUrl = (env.gh ?? gh)(worktree, ['pr', 'create', '--base', base, '--head', branch, '--title', `Harness lesson: ${lesson.meta.title}`, '--body', body]).trim() || null;
      } catch (error) {
        note = `Branch kept locally${pushed ? ' and pushed' : ''}; ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`;
      }
    }
  } finally {
    removeWorktree(repo, worktree);
  }
  retireLesson(env.home, id, `levada para o repositório: branch ${branch}${prUrl ? `, PR ${prUrl}` : pushed ? ' (enviada ao remote)' : ' (só local)'}`);
  return { branch, base, pushed, pr_url: prUrl, note };
}

export interface Adoption {
  mode: 'team' | 'machine';
  file: string;
  branch: string | null;
  note: string | null;
}

// team: proposes .orchestrator/flavor.yaml as a branch with one commit (like any reviewed change);
// machine: writes it in the checkout and keeps .orchestrator/ out of git with .git/info/exclude.
export function adoptProject(env: Env, repoPath: string, mode: Adoption['mode']): Adoption {
  const repo = resolve(repoPath);
  if (projectState(repo) !== 'absent') throw new Error(`${PROJECT_FILE} already exists in ${repo}`);
  const flavor = detectFlavor(join(env.harnessRoot, 'flavors'), repo);
  if (!flavor) throw new Error(`No flavor matches ${repo}`);
  const text = projectSkeleton(flavor.id, engineVersion(env.harnessRoot));
  if (mode === 'machine') {
    mkdirSync(join(repo, PROJECT_DIR), { recursive: true });
    writeFileSync(join(repo, PROJECT_FILE), text);
    excludeProjectDir(repo);
    return { mode, file: join(repo, PROJECT_FILE), branch: null, note: null };
  }
  const base = git(repo, ['branch', '--show-current']) || git(repo, ['rev-parse', 'HEAD']);
  const branch = 'orchestrator/adopt';
  if (git(repo, ['branch', '--list', branch])) throw new Error(`Branch ${branch} already exists in ${repo}`);
  const worktree = join(env.home, 'worktrees', `adopt-${env.now().getTime()}`);
  createWorktree(repo, worktree, branch, base);
  try {
    mkdirSync(join(worktree, PROJECT_DIR), { recursive: true });
    writeFileSync(join(worktree, PROJECT_FILE), text);
    commitAll(worktree, 'Adopt the Orchestrator harness (.orchestrator/flavor.yaml)', env.config.git_author);
  } finally {
    removeWorktree(repo, worktree);
  }
  return { mode, file: PROJECT_FILE, branch, note: `Merge ${branch} into ${base} to adopt it for the team.` };
}
