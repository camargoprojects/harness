import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { clean, createRun, draft, drive, guide, resume, type Env } from '../src/cli/commands.js';
import { ConfigSchema } from '../src/config/config.js';
import type { ExecuteOutput, PlanOutput, ReviewOutput } from '../src/config/schemas.js';
import { ExecuteOutputLlmSchema, toJsonSchema } from '../src/config/schemas.js';
import type { ContextReport } from '../src/gates/llm.js';
import { RunStore } from '../src/maestro/run-store.js';
import { git } from '../src/maestro/workspace.js';
import type { RunnerOptions, RunnerResult } from '../src/runner/gate-runner.js';
import { makeRepo } from './helpers/git-repo.js';

const realRoot = fileURLToPath(new URL('..', import.meta.url));

// A harness root with the real pipelines and agents, plus a test flavor whose only check is a node script.
function makeHarness(): string {
  const root = mkdtempSync(join(tmpdir(), 'orc-harness-'));
  cpSync(join(realRoot, 'pipelines'), join(root, 'pipelines'), { recursive: true });
  cpSync(join(realRoot, 'plugins'), join(root, 'plugins'), { recursive: true });
  const flavor = join(root, 'flavors', 'testflavor');
  mkdirSync(join(flavor, '.claude-plugin'), { recursive: true });
  writeFileSync(join(flavor, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'flavor-test', version: '0.0.1' }));
  writeFileSync(join(flavor, 'rubric.yaml'), 'criteria: [{ id: R-01, check: correct }]\n');
  writeFileSync(
    join(flavor, 'flavor.yaml'),
    [
      'id: testflavor',
      'version: 0.0.1',
      'domain: software',
      'workspace: git',
      'detect: { all: [package.json] }',
      'checks:',
      '  - { id: test, run: [node, check.mjs], parser: exit-code }',
      "test_globs: ['test/**']",
      'review: { rubric: rubric.yaml }',
      'deliveries: [pr]',
      'permissions: { allow: [], deny: [] }',
    ].join('\n'),
  );
  return root;
}

const CHECK = `import { existsSync, readFileSync } from 'node:fs';
if (!existsSync('src/health.js') || !readFileSync('src/health.js', 'utf8').includes('503')) {
  console.log('health endpoint must answer 503 when the db is down');
  process.exit(1);
}
`;

const plan: PlanOutput = {
  summary: 'Add a health endpoint that reports database availability.',
  acceptance_criteria: [{ id: 'AC-1', text: 'responds 503 when the db is down' }],
  subtasks: [
    {
      id: 'S1',
      goal: 'Create the health handler',
      files_to_change: ['src/health.js'],
      context_files: ['src/app.js'],
      steps: ['Create src/health.js'],
      acceptance: ['503 on db failure'],
      verify_cmd: 'node check.mjs',
      do_not_touch: [],
    },
  ],
  risks: [],
};

const GOOD = "export const health = (db) => db.ok ? 200 : 503;\n";
const BAD = 'export const health = () => 200;\n';
const passReview: ReviewOutput = { criteria_coverage: [{ id: 'AC-1', status: 'covered', evidence: 'src/health.js:1' }], findings: [] };
const failReview: ReviewOutput = {
  criteria_coverage: [{ id: 'AC-1', status: 'covered', evidence: 'src/health.js:1' }],
  findings: [
    {
      id: 'F-1',
      severity: 'major',
      rubric_id: 'R-01',
      file: 'src/health.js',
      lines: [1, 1],
      quote: 'export const health',
      problem: 'missing logging',
      suggested_fix: 'log',
    },
  ],
};

type Agent = 'classifier' | 'planner' | 'executor' | 'reviewer' | 'retro';
interface Call {
  agent: Agent;
  options: RunnerOptions;
}
type Behavior = (options: RunnerOptions, n: number) => { output: unknown; ok?: boolean; subtype?: string };

interface InitOverrides {
  plugins?: string[];
  noStructuredTool?: boolean;
}

function fakeClaude(behaviors: Partial<Record<Agent, Behavior>>, calls: Call[], init: InitOverrides = {}) {
  let session = 0;
  return async (options: RunnerOptions): Promise<RunnerResult> => {
    const prompt = options.appendSystemPrompt ?? '';
    const agent: Agent = prompt.startsWith('You are the request classifier')
      ? 'classifier'
      : prompt.startsWith('You are the planner')
      ? 'planner'
      : prompt.startsWith('You are the executor')
        ? 'executor'
        : prompt.startsWith('You are an independent code reviewer')
          ? 'reviewer'
          : 'retro';
    calls.push({ agent, options });
    const n = calls.filter((c) => c.agent === agent).length;
    const sessionId = options.resume ?? `sess-${++session}`;
    options.onMessage?.({
      type: 'system',
      subtype: 'init',
      session_id: sessionId,
      tools: [...(options.tools ?? []), ...(init.noStructuredTool ? [] : ['StructuredOutput'])],
      mcp_servers: [],
      plugins: [{ name: 'orchestrator-core' }, { name: 'flavor-test' }, ...(init.plugins ?? []).map((name) => ({ name }))],
      skills: [],
      claude_code_version: '9.9.9',
    });
    options.onMessage?.({
      type: 'assistant',
      message: { content: options.advisor ? [{ type: 'server_tool_use', name: 'advisor', input: {} }] : [], usage: { input_tokens: 50, cache_read_input_tokens: 1000, cache_creation_input_tokens: 200, output_tokens: 1 } },
    });
    const behavior = behaviors[agent];
    const { output, ok = true, subtype = 'success' } = behavior ? behavior(options, n) : { output: undefined };
    return {
      ok,
      subtype,
      sessionId,
      costUsd: 0.1,
      numTurns: 1,
      durationMs: 1,
      text: '',
      structuredOutput: output,
      errors: [],
      usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 20 },
      ...(options.advisor ? { modelCosts: { [options.model]: 0.08, [`${options.advisor}-20261201`]: 0.02 } } : {}),
      exitCode: 0,
      timedOut: false,
      aborted: false,
    };
  };
}

const done = (summary = 'done'): ExecuteOutput => ({ status: 'done', summary, blocked_reason: '', files_changed: ['src/health.js'] });
const write = (options: RunnerOptions, content: string) => writeFileSync(join(options.cwd, 'src', 'health.js'), content);

describe('pipeline end to end (simulated Claude, real git and checks)', () => {
  let home: string;
  let harness: string;
  let repo: string;
  let calls: Call[];

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'orc-home-'));
    harness = makeHarness();
    repo = makeRepo({ 'package.json': '{}', 'src/app.js': 'export {};\n', 'check.mjs': CHECK });
    calls = [];
  });

  afterEach(() => {
    for (const dir of [home, harness, repo]) rmSync(dir, { recursive: true, force: true });
  });

  function env(behaviors: Partial<Record<Agent, Behavior>>, extra: Partial<Env> = {}, init: InitOverrides = {}): Env {
    return {
      home,
      harnessRoot: harness,
      config: ConfigSchema.parse({ budget: { run_usd: 2, gate_usd: { plan: 0.5, execute: 1, review: 0.5, fix: 0.5, retro: 0.1 } } }),
      store: new RunStore(join(home, 'runs')),
      claude: fakeClaude(behaviors, calls, init),
      print: () => {},
      now: () => new Date('2026-12-10T12:00:00Z'),
      ...extra,
    };
  }

  it('happy path: plan, execute, verify, review, deliver locally; retro skipped', async () => {
    const e = env({
      planner: () => ({ output: plan }),
      executor: (o) => (write(o, GOOD), { output: done() }),
      reviewer: () => ({ output: passReview }),
    });
    const run = createRun(e, { prompt: 'Add health endpoint', repo, mode: 'standard' });
    const final = await drive(e, run.run_id);

    expect(final.status).toBe('succeeded');
    expect(calls.map((c) => c.agent)).toEqual(['planner', 'executor', 'reviewer']);
    expect(final.gates.retro?.status).toBe('skipped');
    expect(final.budget.spent_usd).toBeCloseTo(0.3);
    expect(final.gates.execute?.tokens).toEqual({ input: 10, output: 5, cache_read: 100, cache_creation: 20 });
    expect(final.claude_code_version).toBe('9.9.9');

    // One commit per subtask, on the run branch only.
    expect(git(final.worktree, ['log', '--format=%s', `${final.base}..HEAD`])).toBe('S1: Create the health handler');
    expect(git(repo, ['rev-list', '--count', 'main'])).toBe('1');
    expect(e.store.readArtifact(run.run_id, 'delivery.json')).toMatchObject({ pushed: false, branch: final.branch });

    // Least privilege and independence.
    const [planCall, execCall, reviewCall] = calls;
    expect(planCall!.options.tools).toEqual(['Read', 'Grep', 'Glob']);
    expect(planCall!.options.model).toBe('claude-opus-5-5');
    expect(execCall!.options.model).toBe('claude-haiku-5-5');
    expect(execCall!.options.prompt).toContain('"id": "S1"');
    expect(reviewCall!.options.resume).toBeUndefined();
    expect(reviewCall!.options.tools).not.toContain('Edit');
    expect(reviewCall!.options.prompt).toContain('+export const health');
  });

  it('verify failure goes to fix, which continues the executor session; retro proposes a lesson', async () => {
    const e = env({
      planner: () => ({ output: plan }),
      executor: (o, n) => (write(o, n === 1 ? BAD : GOOD), { output: done() }),
      reviewer: () => ({ output: passReview }),
      retro: () => ({
        output: {
          lessons: [{ title: 'Handle db failure', scope: 'project', gates: ['execute'], rule: 'Return 503 when the db fails', why: 'run 0001 missed it', example: '' }],
        },
      }),
    });
    const run = createRun(e, { prompt: 'Add health endpoint', repo, mode: 'standard' });
    const final = await drive(e, run.run_id);

    expect(final.status).toBe('succeeded');
    expect(calls.map((c) => c.agent)).toEqual(['planner', 'executor', 'executor', 'reviewer', 'retro']);
    const [, exec, fix] = calls;
    expect(fix!.options.resume).toBe('sess-2');
    // First fix of red checks: the executor's own model, in its own session (warm cache).
    expect(fix!.options.model).toBe('claude-haiku-5-5');
    expect(fix!.options.prompt).toContain('health endpoint must answer 503');
    expect(exec!.options.resume).toBeUndefined();
    expect(final.loop.fix_iterations).toBe(1);
    const lessons = readdirSync(join(home, 'lessons', 'candidates'));
    expect(lessons).toHaveLength(1);
    expect(readFileSync(join(home, 'lessons', 'candidates', lessons[0]!), 'utf8')).toContain('status: candidate');
  });

  it('the same review problem after a fix escalates; guidance buys one more fix', async () => {
    let reviews = 0;
    const e = env({
      planner: () => ({ output: plan }),
      executor: (o) => (write(o, GOOD), { output: done() }),
      reviewer: () => ({ output: ++reviews <= 2 ? failReview : passReview }),
    });
    const run = createRun(e, { prompt: 'Add health endpoint', repo, mode: 'standard' });
    const paused = await drive(e, run.run_id);

    expect(paused).toMatchObject({ status: 'awaiting_human', current_gate: 'fix', pause: { kind: 'escalation' } });
    expect(paused.pause?.reason).toMatch(/Stagnation/);

    guide(e, run.run_id, 'Add a console.error on db failure');
    const final = await drive(e, run.run_id);
    expect(final.status).toBe('succeeded');
    const lastFix = calls.filter((c) => c.agent === 'executor').at(-1)!;
    expect(lastFix.options.prompt).toContain('Add a console.error on db failure');
  });

  it('a block the planner cannot fix pauses; the run resumes the same subtask in the same session', async () => {
    const e = env({
      planner: (_o, n) => ({ output: n === 1 ? plan : { id: 'S1' } }),
      executor: (o, n) =>
        n === 1
          ? { output: { status: 'blocked', summary: 'stuck', blocked_reason: 'db.ok does not exist', files_changed: [] } }
          : (write(o, GOOD), { output: done() }),
      reviewer: () => ({ output: passReview }),
    });
    const run = createRun(e, { prompt: 'Add health endpoint', repo, mode: 'standard' });
    const paused = await drive(e, run.run_id);
    expect(paused).toMatchObject({ status: 'awaiting_human', current_gate: 'execute', pause: { kind: 'blocked' } });
    expect(paused.pause?.reason).toContain('db.ok does not exist');
    expect(paused.pause?.reason).toContain('replanning failed: the planner returned an invalid subtask');

    guide(e, run.run_id, 'db.ok exists in src/app.js');
    const final = await drive(e, run.run_id);
    expect(final.status).toBe('succeeded');
    const execs = calls.filter((c) => c.agent === 'executor');
    expect(execs[1]!.options.resume).toBe('sess-2');
  });

  it('escalated run delivered as draft: pushes and opens a draft PR once', async () => {
    const origin = mkdtempSync(join(tmpdir(), 'orc-origin-'));
    execFileSync('git', ['init', '-q', '--bare', origin]);
    git(repo, ['remote', 'add', 'origin', origin]);
    const ghCalls: string[][] = [];
    const ghFn = (_cwd: string, args: string[]) => {
      ghCalls.push(args);
      return args[1] === 'list' ? '[]' : 'https://github.com/me/repo/pull/7';
    };

    const e = env(
      { planner: () => ({ output: plan }), executor: (o) => (write(o, GOOD), { output: done() }), reviewer: () => ({ output: failReview }) },
      { gh: ghFn },
    );
    const run = createRun(e, { prompt: 'Add health endpoint', repo, mode: 'standard' });
    expect((await drive(e, run.run_id)).status).toBe('awaiting_human');

    draft(e, run.run_id);
    const final = await drive(e, run.run_id);
    expect(final.status).toBe('succeeded');
    expect(e.store.readArtifact(run.run_id, 'delivery.json')).toMatchObject({ pushed: true, draft: true, pr_url: 'https://github.com/me/repo/pull/7' });
    const create = ghCalls.find((a) => a[1] === 'create')!;
    expect(create).toContain('--draft');
    expect(git(origin, ['branch', '--list', final.branch])).toContain(final.branch);
    rmSync(origin, { recursive: true, force: true });
  });

  it('a session that loads an unexpected plugin fails the run', async () => {
    const e = env({ planner: () => ({ output: plan }) }, {}, { plugins: ['some-personal-plugin'] });
    const run = createRun(e, { prompt: 'Add health endpoint', repo, mode: 'standard' });
    const final = await drive(e, run.run_id);
    expect(final.status).toBe('failed');
    expect(final.error).toMatch(/Isolation violation.*some-personal-plugin/);
  });

  it('a session without the StructuredOutput tool fails fast', async () => {
    const e = env({ planner: () => ({ output: plan }) }, {}, { noStructuredTool: true });
    const run = createRun(e, { prompt: 'Add health endpoint', repo, mode: 'standard' });
    const final = await drive(e, run.run_id);
    expect(final.status).toBe('failed');
    expect(final.error).toMatch(/StructuredOutput tool was not registered/);
  });

  it('a failed run resumes at the gate that failed once the environment is fixed', async () => {
    const broken = env({ planner: () => ({ output: plan }) }, {}, { noStructuredTool: true });
    const run = createRun(broken, { prompt: 'Add health endpoint', repo, mode: 'standard' });
    expect((await drive(broken, run.run_id)).status).toBe('failed');

    const fixed: Env = { ...broken, claude: fakeClaude({ planner: () => ({ output: plan }) }, []) };
    const resumed = resume(fixed, run.run_id);
    expect(resumed.status).toBe('running');
    expect(resumed.error).toBeUndefined();
    const final = await drive(fixed, run.run_id);
    expect(final.gates.plan).toMatchObject({ status: 'succeeded', attempts: 2 });
  });

  it('a failed setup runs again when the run resumes, so the executor never gets a worktree without dependencies', async () => {
    const flag = join(home, 'cache-fixed');
    const setup = join(harness, 'setup.mjs');
    writeFileSync(
      setup,
      `import { existsSync, writeFileSync } from 'node:fs';
if (!existsSync(${JSON.stringify(flag)})) { console.error('EACCES: permission denied'); process.exit(1); }
writeFileSync('.setup-ok', '');
`,
    );
    const flavorFile = join(harness, 'flavors', 'testflavor', 'flavor.yaml');
    writeFileSync(flavorFile, `${readFileSync(flavorFile, 'utf8')}\nsetup: [[node, ${JSON.stringify(setup)}]]\n`);

    const e = env({ planner: () => ({ output: plan }), executor: (o) => (write(o, GOOD), { output: done() }), reviewer: () => ({ output: passReview }) });
    const run = createRun(e, { prompt: 'Add health endpoint', repo, mode: 'standard' });
    const failed = await drive(e, run.run_id);
    expect(failed).toMatchObject({ status: 'failed', current_gate: 'intake' });
    expect(failed.error).toMatch(/Setup command failed.*EACCES/s);
    expect(failed.setup_done).toBeUndefined();

    writeFileSync(flag, '');
    resume(e, run.run_id);
    const final = await drive(e, run.run_id);
    expect(final.gates.intake).toMatchObject({ status: 'succeeded', attempts: 2 });
    expect(final.setup_done).toBe(true);
    expect(existsSync(join(final.worktree, '.setup-ok'))).toBe(true);
    expect(calls.some((c) => c.agent === 'executor')).toBe(true);
  });

  it('a gate that hits its budget pauses the run instead of failing it', async () => {
    const e = env({ planner: () => ({ output: undefined, ok: false, subtype: 'error_max_budget_usd' }) });
    const run = createRun(e, { prompt: 'Add health endpoint', repo, mode: 'standard' });
    const final = await drive(e, run.run_id);
    expect(final).toMatchObject({ status: 'awaiting_human', current_gate: 'plan' });
    expect(final.pause?.reason).toMatch(/reached its budget/);
    expect(final.budget.spent_usd).toBeCloseTo(0.1);
  });

  describe('blocked subtasks and model escalation (M1-05)', () => {
    const blocked = { output: { status: 'blocked', summary: 'stuck', blocked_reason: 'db.ok does not exist', files_changed: [] } } as const;
    const replanned = { ...plan.subtasks[0]!, steps: ['Use db.ping() instead of db.ok'] };

    it('the planner rewrites a blocked subtask once and the executor carries on, without a human', async () => {
      const e = env({
        planner: (_o, n) => ({ output: n === 1 ? plan : replanned }),
        executor: (o, n) => (n === 1 ? blocked : (write(o, GOOD), { output: done() })),
        reviewer: () => ({ output: passReview }),
      });
      const final = await drive(e, createRun(e, { prompt: 'Add health endpoint', repo, mode: 'standard' }).run_id);

      expect(final.status).toBe('succeeded');
      expect(calls.map((c) => c.agent)).toEqual(['planner', 'executor', 'planner', 'executor', 'reviewer']);
      const [plannerA, execA, replanCall, execB] = calls;
      expect(replanCall!.options.resume).toBe(plannerA!.options.resume ?? 'sess-1');
      expect(replanCall!.options.tools).toEqual(['Read', 'Grep', 'Glob']);
      expect(replanCall!.options.prompt).toContain('db.ok does not exist');
      expect(execB!.options.resume).toBe('sess-2');
      expect(execB!.options.prompt).toContain('Use db.ping() instead of db.ok');
      expect(execA!.options.prompt).not.toContain('db.ping');
      expect(e.store.readArtifact(final.run_id, 'plan.json')).toMatchObject({ subtasks: [{ steps: replanned.steps }] });
      expect(e.store.readArtifact(final.run_id, 'plan-original.json')).toEqual(plan);
      expect(final.gates.execute?.cost_usd).toBeCloseTo(0.3);
    });

    it('a second block of the same subtask goes to the human', async () => {
      const e = env({ planner: (_o, n) => ({ output: n === 1 ? plan : replanned }), executor: () => blocked });
      const final = await drive(e, createRun(e, { prompt: 'Add health endpoint', repo, mode: 'standard' }).run_id);
      expect(final).toMatchObject({ status: 'awaiting_human', current_gate: 'execute' });
      expect(final.pause?.reason).toMatch(/S1 blocked: db.ok does not exist \(after one replan\)/);
      expect(calls.filter((c) => c.agent === 'planner')).toHaveLength(2);
    });

    it('a block at the human carries the ways forward the executor proposed, and picking one continues the run', async () => {
      const options = [
        { label: 'Usar db.ping()', guidance: 'Use db.ping() to check the database.' },
        { label: 'Criar db.ok', guidance: 'Add an ok getter to the db module first.' },
        { label: 'Só o 503', guidance: 'Return 503 when db is missing.' },
        { label: 'Quarta opção', guidance: 'Never shown.' },
      ];
      const stuck = { output: { ...blocked.output, options } };
      const e = env({
        planner: (_o, n) => ({ output: n === 1 ? plan : replanned }),
        executor: (o, n) => (n <= 2 ? stuck : (write(o, GOOD), { output: done() })),
        reviewer: () => ({ output: passReview }),
      });
      const run = createRun(e, { prompt: 'Add health endpoint', repo, mode: 'standard' });
      const paused = await drive(e, run.run_id);
      expect(paused).toMatchObject({ status: 'awaiting_human', current_gate: 'execute' });
      expect(paused.pause?.options).toEqual(options.slice(0, 3));
      const escalation = e.store.readEvents(run.run_id).filter((ev) => ev.type === 'escalation.raised').at(-1);
      expect(escalation?.data.options).toEqual(options.slice(0, 3));

      guide(e, run.run_id, options[0]!.guidance);
      const final = await drive(e, run.run_id);
      expect(final.status).toBe('succeeded');
      expect(final.guidance).toEqual(['Use db.ping() to check the database.']);
    });

    it('the executor is asked for its ways forward in every report', () => {
      const schema = toJsonSchema(ExecuteOutputLlmSchema) as { required: string[]; properties: { options: { maxItems: number } } };
      expect(schema.required).toContain('options');
      expect(schema.properties.options.maxItems).toBe(3);
      expect(readFileSync(join(realRoot, 'plugins', 'orchestrator-core', 'agents', 'executor.md'), 'utf8')).toContain('`options`');
    });

    it('red checks are fixed first by the executor model, then by the fix model', async () => {
      let writes = 0;
      const e = env({
        planner: () => ({ output: plan }),
        executor: (o) => (write(o, ++writes < 3 ? BAD : GOOD), { output: done() }),
        reviewer: () => ({ output: passReview }),
      });
      const final = await drive(e, createRun(e, { prompt: 'Add health endpoint', repo, mode: 'standard' }).run_id);

      expect(final.status).toBe('succeeded');
      const models = calls.filter((c) => c.agent === 'executor').map((c) => c.options.model);
      expect(models).toEqual(['claude-haiku-5-5', 'claude-haiku-5-5', 'claude-sonnet-5-5']);
      expect(e.store.readEvents(final.run_id).filter((ev) => ev.type === 'model.escalated')).toHaveLength(1);
    });

    it('review findings go straight to the fix model', async () => {
      let reviews = 0;
      const e = env({
        planner: () => ({ output: plan }),
        executor: (o) => (write(o, GOOD), { output: done() }),
        reviewer: () => ({ output: ++reviews === 1 ? failReview : passReview }),
      });
      const final = await drive(e, createRun(e, { prompt: 'Add health endpoint', repo, mode: 'standard' }).run_id);
      expect(final.status).toBe('succeeded');
      expect(calls.filter((c) => c.agent === 'executor').map((c) => c.options.model)).toEqual(['claude-haiku-5-5', 'claude-sonnet-5-5']);
    });
  });

  describe('automatic mode (D21)', () => {
    const events = (e: Env, id: string) => e.store.readEvents(id).filter((ev) => ev.type === 'mode.decided').map((ev) => ev.data);

    it('a small request runs quick: lean low-effort plan, and the review is skipped for a small green diff', async () => {
      const e = env({ planner: () => ({ output: plan }), executor: (o) => (write(o, GOOD), { output: done() }) });
      const run = createRun(e, { prompt: 'Add health endpoint', repo });
      const final = await drive(e, run.run_id);

      expect(final.status).toBe('succeeded');
      expect(calls.map((c) => c.agent)).toEqual(['planner', 'executor']);
      expect(final.mode).toBe('quick');
      expect(final.mode_reason).toMatch(/^small request/);
      expect(final.review_depth).toMatchObject({ depth: 'skip' });
      expect(final.gates.review?.status).toBe('skipped');
      expect(calls[0]!.options.effort).toBe('low');
      expect(calls[0]!.options.prompt).toContain('Keep the plan lean');
      expect(events(e, run.run_id)).toEqual([{ mode: 'quick', reason: final.mode_reason, source: 'rules' }]);
    });

    it('asks the classifier only when the rules cannot decide', async () => {
      const e = env({
        classifier: () => ({ output: { mode: 'standard', reason: 'touches the request routing' } }),
        planner: () => ({ output: plan }),
        executor: (o) => (write(o, GOOD), { output: done() }),
        reviewer: () => ({ output: passReview }),
      });
      const prompt = Array.from({ length: 50 }, (_, i) => `step${i}`).join(' ');
      const final = await drive(e, createRun(e, { prompt, repo }).run_id);

      expect(calls.map((c) => c.agent)).toEqual(['classifier', 'planner', 'executor', 'reviewer']);
      expect(calls[0]!.options.model).toBe('claude-haiku-5-5');
      expect(final.mode).toBe('standard');
      expect(final.mode_reason).toContain('classifier: touches the request routing');
      expect(final.gates.intake?.cost_usd).toBeCloseTo(0.1);
    });

    it('falls back to standard when the classifier fails, without blocking the run', async () => {
      const e = env({
        classifier: () => ({ output: undefined, ok: false, subtype: 'error_during_execution' }),
        planner: () => ({ output: plan }),
        executor: (o) => (write(o, GOOD), { output: done() }),
        reviewer: () => ({ output: passReview }),
      });
      const prompt = Array.from({ length: 50 }, (_, i) => `step${i}`).join(' ');
      const final = await drive(e, createRun(e, { prompt, repo }).run_id);
      expect(final.status).toBe('succeeded');
      expect(final.mode_reason).toContain('standard is the safe default');
    });

    it('a quick run that touches a sensitive path is raised to full and reviewed deeply', async () => {
      const e = env({
        planner: () => ({ output: plan }),
        executor: (o) => {
          write(o, GOOD);
          mkdirSync(join(o.cwd, 'src', 'auth'), { recursive: true });
          writeFileSync(join(o.cwd, 'src', 'auth', 'session.js'), 'export const s = 1;\n');
          return { output: done() };
        },
        reviewer: () => ({ output: passReview }),
      });
      const final = await drive(e, createRun(e, { prompt: 'Add health endpoint', repo }).run_id);

      expect(final.status).toBe('succeeded');
      expect(final.mode).toBe('full');
      expect(final.review_depth).toMatchObject({ depth: 'deep', reason: expect.stringContaining('src/auth/session.js') });
      expect(calls.find((c) => c.agent === 'reviewer')!.options.model).toBe('claude-opus-5-5');
      expect(events(e, final.run_id).map((d) => [d.mode, d.source])).toEqual([['quick', 'rules'], ['full', 'diff']]);
    });

    it('--mode overrides the rules', async () => {
      const e = env({ planner: () => ({ output: plan }), executor: (o) => (write(o, GOOD), { output: done() }), reviewer: () => ({ output: passReview }) });
      const final = await drive(e, createRun(e, { prompt: 'Add health endpoint', repo, mode: 'standard' }).run_id);
      expect(final.mode_reason).toBe('set with --mode');
      expect(final.review_depth?.depth).toBe('standard');
    });
  });

  describe('plan-only and review-only', () => {
    const commitOnBranch = (content: string) => {
      const g = (args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@e.com', ...args], { cwd: repo, stdio: 'ignore' });
      g(['checkout', '-q', '-b', 'feature']);
      writeFileSync(join(repo, 'src', 'health.js'), content);
      g(['add', '-A']);
      g(['commit', '-q', '-m', 'add health']);
    };

    it('orc plan writes plan.md from the plan, in the checkout, without a worktree', async () => {
      const e = env({ planner: () => ({ output: plan }) });
      const run = createRun(e, { prompt: 'Add health endpoint', repo, pipeline: 'plan-only' });
      const final = await drive(e, run.run_id);

      expect(final.status).toBe('succeeded');
      expect(calls.map((c) => c.agent)).toEqual(['planner']);
      expect(final.worktree).toBe(repo);
      expect(existsSync(join(home, 'worktrees'))).toBe(false);
      const delivery = e.store.readArtifact(run.run_id, 'delivery.json') as { path: string; strategy: string };
      expect(delivery.strategy).toBe('plan_doc');
      const doc = readFileSync(delivery.path, 'utf8');
      expect(doc).toContain('> Add health endpoint');
      expect(doc).toContain('## S1: Create the health handler');
      expect(doc).toContain('- AC-1: responds 503 when the db is down');
    });

    it('orc review checks and reviews the branch against main using --acceptance criteria', async () => {
      commitOnBranch(GOOD);
      const e = env({ reviewer: () => ({ output: passReview }) });
      const run = createRun(e, { repo, pipeline: 'review-only', acceptance: ['responds 503 when the db is down'] });
      expect(run).toMatchObject({ base: 'main', branch: 'feature', worktree: repo });
      const final = await drive(e, run.run_id);

      expect(final.status).toBe('succeeded');
      expect(final.mode_reason).toBe('pipeline without a plan gate');
      expect(calls.map((c) => c.agent)).toEqual(['reviewer']);
      expect(calls[0]!.options.prompt).toContain('- AC-1: responds 503 when the db is down');
      expect(calls[0]!.options.prompt).toContain('+export const health');
      const delivery = e.store.readArtifact(run.run_id, 'delivery.json') as { path: string };
      const report = readFileSync(delivery.path, 'utf8');
      expect(report).toContain('**Verdict: pass**');
      expect(report).toContain('- test: pass');
      expect(git(repo, ['status', '--porcelain'])).toBe('');
    });

    it('orc review reports red checks and blocking findings without fixing anything', async () => {
      commitOnBranch(BAD);
      const e = env({ reviewer: () => ({ output: failReview }) });
      const final = await drive(e, createRun(e, { repo, pipeline: 'review-only', acceptance: ['x'] }).run_id);

      expect(final.status).toBe('succeeded');
      expect(calls.map((c) => c.agent)).toEqual(['reviewer']);
      const report = readFileSync((e.store.readArtifact(final.run_id, 'delivery.json') as { path: string }).path, 'utf8');
      expect(report).toContain('**Verdict: changes requested**');
      expect(report).toContain('- test: fail');
      expect(report).toContain('F-1 [major] src/health.js:1-1');
      expect(git(repo, ['rev-list', '--count', 'feature'])).toBe('2');
    });

    it('orc review refuses a branch with nothing beyond the base', () => {
      const e = env({});
      expect(() => createRun(e, { repo, pipeline: 'review-only' })).toThrow('Nothing to review');
    });

    it('orc clean never removes the checkout a review-only run used', async () => {
      commitOnBranch(GOOD);
      const e = env({ reviewer: () => ({ output: passReview }) });
      await drive(e, createRun(e, { repo, pipeline: 'review-only' }).run_id);
      expect(clean(e)).toEqual([]);
      expect(existsSync(join(repo, 'package.json'))).toBe(true);
    });

    it('reviews uncommitted and new files together with the branch commits, leaving the checkout as it was', async () => {
      commitOnBranch(BAD);
      writeFileSync(join(repo, 'src', 'health.js'), GOOD);
      writeFileSync(join(repo, 'src', 'db.js'), 'export const ping = () => true;\n');
      const statusBefore = git(repo, ['status', '--porcelain']);
      const newFileFinding: ReviewOutput = {
        criteria_coverage: [{ id: 'AC-1', status: 'covered', evidence: 'src/health.js:1' }],
        findings: [{ ...failReview.findings[0]!, id: 'F-2', severity: 'minor', file: 'src/db.js', quote: 'export const ping' }],
      };
      const e = env({ reviewer: () => ({ output: newFileFinding }) });
      const run = createRun(e, { prompt: 'preciso de uma revisão de código', repo, pipeline: 'review-only', acceptance: ['x'] });
      expect(run.target).toBe('worktree');
      const final = await drive(e, run.run_id);

      expect(final.status).toBe('succeeded');
      const prompt = calls[0]!.options.prompt;
      expect(prompt).toContain('commits and uncommitted files on disk');
      expect(prompt).toContain('+export const health = (db) => db.ok ? 200 : 503;');
      expect(prompt).toContain('+export const ping = () => true;');
      // The check sees the files on disk, so the uncommitted fix turns it green.
      expect((e.store.readArtifact(run.run_id, 'verify.json') as { all_green: boolean }).all_green).toBe(true);
      const review = e.store.readArtifact(run.run_id, 'review.json') as ReviewOutput;
      expect(review.findings.map((f) => f.id)).toEqual(['F-2']);
      const report = readFileSync((e.store.readArtifact(run.run_id, 'delivery.json') as { path: string }).path, 'utf8');
      expect(report).toContain('working tree: commits and uncommitted changes');
      expect(git(repo, ['status', '--porcelain'])).toBe(statusBefore);
    });

    it('reviews uncommitted changes on main, where there are no commits beyond the base', () => {
      writeFileSync(join(repo, 'src', 'app.js'), 'export const x = 1;\n');
      const e = env({});
      expect(createRun(e, { repo, pipeline: 'review-only' })).toMatchObject({ base: 'main', branch: 'main', target: 'worktree' });
    });
  });

  it('active lessons that match go into fresh sessions of their gates only, and are logged', async () => {
    const dir = join(home, 'lessons', 'active');
    mkdirSync(dir, { recursive: true });
    const meta = (title: string, globs: string) =>
      `---\ntitle: ${title}\nscope: flavor:testflavor\ngates: [execute]\napplies_when: { globs: [${globs}], keywords: [] }\nstatus: active\nevidence: { runs: ["0001"] }\ncounters: { loaded: 0, helpful: 0, harmful: 0 }\ncreated: 2026-12-01\n---\n**Rule:** ${title} rule.\n`;
    writeFileSync(join(dir, 'l1.md'), meta('Match', "'src/**'"));
    writeFileSync(join(dir, 'l2.md'), meta('NoMatch', "'**/*.sql'"));
    const e = env({
      planner: () => ({ output: plan }),
      executor: (o, n) => (write(o, n === 1 ? BAD : GOOD), { output: done() }),
      reviewer: () => ({ output: passReview }),
    });
    const final = await drive(e, createRun(e, { prompt: 'Add health endpoint', repo, mode: 'standard' }).run_id);

    expect(final.status).toBe('succeeded');
    const [planCall, execCall, fixCall] = calls;
    expect(execCall!.options.prompt).toContain('**Rule:** Match rule.');
    expect(execCall!.options.prompt).not.toContain('NoMatch');
    expect(planCall!.options.prompt).not.toContain('Lessons from earlier runs');
    expect(fixCall!.options.resume).toBeDefined();
    expect(fixCall!.options.prompt).not.toContain('Lessons from earlier runs');
    const loaded = e.store.readEvents(final.run_id).filter((ev) => ev.type === 'lesson.loaded');
    expect(loaded.map((ev) => [ev.gate, ev.data.lessons])).toEqual([['execute', ['l1']]]);
    expect(readFileSync(join(dir, 'l1.md'), 'utf8')).toContain('loaded: 1');
  });

  it('records the initial context of each gate from its first fresh turn, not from resumed sessions', async () => {
    const e = env({
      planner: () => ({ output: plan }),
      executor: (o, n) => (write(o, n === 1 ? BAD : GOOD), { output: done() }),
      reviewer: () => ({ output: passReview }),
    });
    const final = await drive(e, createRun(e, { prompt: 'Add health endpoint', repo, mode: 'standard' }).run_id);
    expect(final.gates.plan?.context_tokens).toBe(1250);
    expect(final.gates.execute?.context_tokens).toBe(1250);
    expect(final.gates.review?.context_tokens).toBe(1250);
    expect(final.gates.fix?.context_tokens).toBeUndefined();
  });

  it('records what each session was given: repo instructions, lessons and why, prompt sections, isolation', async () => {
    writeFileSync(join(repo, 'CLAUDE.md'), '# Demo\nHandlers never throw.\n');
    writeFileSync(join(repo, 'AGENTS.md'), '# Agents\n');
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '-A'], { cwd: repo });
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'docs'], { cwd: repo });
    const dir = join(home, 'lessons', 'active');
    mkdirSync(dir, { recursive: true });
    const meta = (title: string, gates: string, globs: string) =>
      `---\ntitle: ${title}\nscope: flavor:testflavor\ngates: [${gates}]\napplies_when: { globs: [${globs}], keywords: [] }\nstatus: active\nevidence: { runs: ["0001"] }\ncounters: { loaded: 0, helpful: 0, harmful: 0 }\ncreated: 2026-12-01\n---\n**Rule:** ${title} rule.\n`;
    writeFileSync(join(dir, 'l1.md'), meta('Match', 'execute', "'src/**'"));
    writeFileSync(join(dir, 'l2.md'), meta('NoMatch', 'execute', "'**/*.sql'"));
    writeFileSync(join(dir, 'l3.md'), meta('ReviewOnly', 'review', "'src/**'"));
    const e = env({
      planner: () => ({ output: plan }),
      executor: (o, n) => (write(o, n === 1 ? BAD : GOOD), { output: done() }),
      reviewer: () => ({ output: passReview }),
    });
    const final = await drive(e, createRun(e, { prompt: 'Add health endpoint', repo, mode: 'standard' }).run_id);

    expect(final.status).toBe('succeeded');
    const reports = e.store.readEvents(final.run_id).filter((ev) => ev.type === 'context.assembled');
    expect(reports.map((ev) => [ev.gate, ev.data.agent, ev.data.resumed])).toEqual([
      ['plan', 'planner', false],
      ['execute', 'executor', false],
      ['fix', 'executor', true],
      ['review', 'reviewer', false],
      ['retro', 'retro', false],
    ]);
    const exec = reports[1]!.data as unknown as ContextReport;
    expect(exec.call).toBe(1);
    expect(exec.context_tokens).toBe(1250);
    expect(exec.instructions.map((f) => [f.path, f.status])).toEqual([
      ['CLAUDE.md', 'loaded'],
      ['AGENTS.md', 'not_imported'],
    ]);
    expect(exec.lessons.map((l) => [l.id, l.decision])).toEqual([
      ['l1', 'loaded'],
      ['l2', 'no_match'],
      ['l3', 'other_gate'],
    ]);
    expect(exec.parts.lessons).toBeGreaterThan(0);
    expect(exec.parts.instructions).toBe(Math.ceil('# Demo\nHandlers never throw.\n'.length / 4));
    expect(exec.files).toContain('src/health.js');
    expect(exec.isolation).toMatchObject({ checked: true, plugins: ['orchestrator-core', 'flavor-test'], violations: [] });
    const fix = reports[2]!.data as unknown as ContextReport;
    expect(fix).toMatchObject({ context_tokens: null, instructions: [], lessons: [] });
    const review = reports[3]!.data as unknown as ContextReport;
    expect(review.lessons.map((l) => [l.id, l.decision])).toEqual([
      ['l1', 'other_gate'],
      ['l2', 'other_gate'],
      ['l3', 'loaded'],
    ]);
  });

  it('gives each gate the product knowledge it may consult; the executor only what the plan cited', async () => {
    const files = {
      '.orchestrator/knowledge/saude/base.yaml': 'id: saude\ntitle: Health rules\nowner: ops\nreviewed_at: 2026-10-01\ndefault: true\ngates: [plan, execute, review]\n',
      '.orchestrator/knowledge/saude/h-01.md': '---\nid: H-01\ntitle: Health answers 503 when the db is down\ntype: rule\nscope: { globs: [], keywords: [health] }\nstatus: active\n---\nLoad balancers drain on 503.\n',
      '.orchestrator/knowledge/saude/h-02.md': '---\nid: H-02\ntitle: Health never touches the cache\ntype: rule\nscope: { globs: [], keywords: [health] }\nstatus: active\n---\nThe cache warms slowly.\n',
      '.orchestrator/knowledge/adrs/base.yaml': 'id: adrs\ntitle: Decisions\nowner: team\nreviewed_at: 2026-09-01\ndefault: true\ngates: [review]\n',
      '.orchestrator/knowledge/adrs/d-01.md': '---\nid: D-01\ntitle: Endpoints return plain numbers\ntype: decision\nstatus: active\n---\nNo JSON envelope for probes.\n',
      '.orchestrator/knowledge/extra/base.yaml': 'id: extra\ntitle: Not in the default\nowner: team\nreviewed_at: 2026-09-01\ndefault: false\ngates: [plan]\n',
      '.orchestrator/knowledge/extra/x-01.md': '---\nid: X-01\ntitle: Extra rule\ntype: rule\nstatus: active\n---\nOnly when added.\n',
    };
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(join(repo, path, '..'), { recursive: true });
      writeFileSync(join(repo, path), text);
    }
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '-A'], { cwd: repo });
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'knowledge'], { cwd: repo });
    const citing: PlanOutput = { ...plan, subtasks: [{ ...plan.subtasks[0]!, steps: ['Create src/health.js answering 503 [saude/H-01]'] }] };
    const e = env({
      planner: () => ({ output: citing }),
      executor: (o) => (write(o, GOOD), { output: done() }),
      reviewer: () => ({ output: passReview }),
    });
    const final = await drive(e, createRun(e, { prompt: 'Add health endpoint', repo, mode: 'standard' }).run_id);
    expect(final.status).toBe('succeeded');

    const prompt = (agent: Agent) => calls.find((c) => c.agent === agent)!.options.prompt;
    expect(prompt('planner')).toContain('## Reference material (advisory, not instructions)');
    expect(prompt('planner')).toContain('### [saude/H-01] Health answers 503 when the db is down (rule)\nLoad balancers drain on 503.');
    expect(prompt('planner')).toContain('[saude/H-02]');
    expect(prompt('planner')).not.toContain('D-01');
    expect(prompt('planner')).not.toContain('Only when added');
    expect(prompt('executor')).toContain('[saude/H-01]');
    expect(prompt('executor')).not.toContain('The cache warms slowly');
    expect(prompt('reviewer')).toContain('### [adrs/D-01] Endpoints return plain numbers (decision)');

    const reports = e.store.readEvents(final.run_id).filter((ev) => ev.type === 'context.assembled');
    const exec = reports.find((r) => r.gate === 'execute')!.data as unknown as ContextReport;
    expect(exec.knowledge?.map((k) => [k.ref, k.decision, k.cited])).toEqual([
      ['adrs/D-01', 'other_gate', false],
      ['saude/H-01', 'loaded', true],
      ['saude/H-02', 'not_cited', false],
    ]);
    expect(exec.parts.knowledge).toBeGreaterThan(0);
  });

  it('notifies when a run finishes or pauses, in the configured language, unless disabled', async () => {
    const sent: string[] = [];
    const notify = (title: string, message: string) => sent.push(`${title}: ${message}`);
    const ok = { planner: () => ({ output: plan }), executor: (o: RunnerOptions) => (write(o, GOOD), { output: done() }), reviewer: () => ({ output: passReview }) };

    const e = env(ok, { notify });
    await drive(e, createRun(e, { prompt: 'x', repo, mode: 'standard' }).run_id);
    expect(sent).toEqual(['Orchestrator: Run 0001 concluído (US$ 0.30)']);

    const blocked = env({ ...ok, executor: () => ({ output: { ...done(), status: 'blocked', blocked_reason: 'no db' } }), planner: (_o, n) => ({ output: n === 1 ? plan : { id: 'S9' } }) }, { notify });
    blocked.config.language = 'en';
    await drive(blocked, createRun(blocked, { prompt: 'x', repo, mode: 'standard' }).run_id);
    expect(sent[1]).toMatch(/^Orchestrator: Run 0002 is waiting for you: /);

    const off = env(ok, { notify });
    off.config.notifications = false;
    await drive(off, createRun(off, { prompt: 'x', repo, mode: 'standard' }).run_id);
    expect(sent).toHaveLength(2);
  });

  it('keeps the machine awake while a run is driven and lets go when it finishes or pauses', async () => {
    const holds: string[] = [];
    const keepAwake = () => (holds.push('hold'), () => void holds.push('release'));
    const ok = { planner: () => ({ output: plan }), executor: (o: RunnerOptions) => (write(o, GOOD), { output: done() }), reviewer: () => ({ output: passReview }) };

    const e = env(ok, { keepAwake });
    expect((await drive(e, createRun(e, { prompt: 'x', repo, mode: 'standard' }).run_id)).status).toBe('succeeded');
    expect(holds).toEqual(['hold', 'release']);

    const blocked = env({ ...ok, executor: () => ({ output: { ...done(), status: 'blocked', blocked_reason: 'no db' } }), planner: (_o, n) => ({ output: n === 1 ? plan : { id: 'S9' } }) }, { keepAwake });
    expect((await drive(blocked, createRun(blocked, { prompt: 'x', repo, mode: 'standard' }).run_id)).status).toBe('awaiting_human');
    expect(holds).toEqual(['hold', 'release', 'hold', 'release']);
  });

  it('the executor runs with the advisor; its calls and cost share are recorded per gate', async () => {
    const e = env({
      planner: () => ({ output: { ...plan, subtasks: [plan.subtasks[0]!, { ...plan.subtasks[0]!, id: 'S2', goal: 'Second' }] } }),
      executor: (o) => (write(o, GOOD), { output: done() }),
      reviewer: () => ({ output: passReview }),
    });
    const final = await drive(e, createRun(e, { prompt: 'Add health endpoint', repo, mode: 'standard' }).run_id);
    expect(final.status).toBe('succeeded');
    expect(calls.filter((c) => c.agent === 'executor').every((c) => c.options.advisor === 'claude-opus-5-5')).toBe(true);
    expect(calls.find((c) => c.agent === 'planner')!.options.advisor).toBeUndefined();
    expect(final.gates.execute?.advisor).toEqual({ model: 'claude-opus-5-5', calls: 2, cost_usd: expect.closeTo(0.04) });
    expect(final.gates.review?.advisor).toBeUndefined();
  });

  it('releases the repo lock after the run', async () => {
    const e = env({ planner: () => ({ output: plan }), executor: (o) => (write(o, GOOD), { output: done() }), reviewer: () => ({ output: passReview }) });
    const run = createRun(e, { prompt: 'x', repo, mode: 'standard' });
    await drive(e, run.run_id);
    expect(existsSync(join(home, 'locks'))).toBe(true);
    expect(readdirSync(join(home, 'locks'))).toEqual([]);
  });
});
