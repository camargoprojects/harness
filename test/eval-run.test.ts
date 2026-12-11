import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Env } from '../src/cli/commands.js';
import { ConfigSchema } from '../src/config/config.js';
import type { ExecuteOutput, PlanOutput, ReviewOutput } from '../src/config/schemas.js';
import { evalReport, runBaseline, runEval, type EvalResult } from '../src/evals/run-eval.js';
import { RunStore } from '../src/maestro/run-store.js';
import { git } from '../src/maestro/workspace.js';
import type { RunnerOptions, RunnerResult } from '../src/runner/gate-runner.js';

const realRoot = fileURLToPath(new URL('..', import.meta.url));

function put(root: string, files: Record<string, string>) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
}

const HIDDEN = `import { expect, it } from 'vitest';
import { greet } from '../../src/app.js';
it('greets by name', () => expect(greet('Ada')).toBe('Hello, Ada'));
`;

const task = (id: string, intent: string) =>
  [`id: ${id}`, 'fixture: mini', `intent: ${intent}`, 'prompt: Make greet(name) return "Hello, <name>".', 'acceptance: [greet greets by name]', 'grader: { hidden_tests: [greet.test.ts] }'].join('\n');

// A committed harness with the real pipelines and agents, a flavor whose setup borrows our node_modules
// (so the grader's vitest runs without npm ci), one fixture and two golden tasks.
function makeHarness(): string {
  const root = mkdtempSync(join(tmpdir(), 'orc-eval-harness-'));
  cpSync(join(realRoot, 'pipelines'), join(root, 'pipelines'), { recursive: true });
  cpSync(join(realRoot, 'plugins'), join(root, 'plugins'), { recursive: true });
  put(root, {
    'flavors/testflavor/.claude-plugin/plugin.json': JSON.stringify({ name: 'flavor-test', version: '0.0.1' }),
    'flavors/testflavor/rubric.yaml': 'criteria: [{ id: R-01, check: correct }]\n',
    'flavors/testflavor/flavor.yaml': [
      'id: testflavor',
      'version: 0.0.1',
      'domain: software',
      'workspace: git',
      'detect: { all: [package.json] }',
      `setup: [[ln, -s, ${join(realRoot, 'node_modules')}, node_modules]]`,
      'checks:',
      '  - { id: test, run: [node, check.mjs], parser: exit-code }',
      "test_globs: ['test/**']",
      'review: { rubric: rubric.yaml }',
      'deliveries: [pr]',
      'permissions: { allow: [], deny: [] }',
    ].join('\n'),
    'evals/fixtures/mini/package.json': '{ "type": "module" }\n',
    'evals/fixtures/mini/.gitignore': 'node_modules\n',
    'evals/fixtures/mini/src/app.js': "export const greet = () => 'hi';\n",
    'evals/fixtures/mini/check.mjs': 'process.exit(0);\n',
    'evals/tasks/a-good.yaml': task('a-good', 'feature'),
    'evals/tasks/a-good/hidden/greet.test.ts': HIDDEN,
    'evals/tasks/b-wrong.yaml': task('b-wrong', 'bugfix'),
    'evals/tasks/b-wrong/hidden/greet.test.ts': HIDDEN,
  });
  const run = (args: string[]) =>
    execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { cwd: root, stdio: 'ignore' });
  run(['init', '-q', '-b', 'main']);
  run(['add', '-A']);
  run(['commit', '-q', '-m', 'harness']);
  return root;
}

const plan: PlanOutput = {
  summary: 'Greet by name.',
  acceptance_criteria: [{ id: 'AC-1', text: 'greet greets by name' }],
  subtasks: [
    {
      id: 'S1',
      goal: 'Change greet',
      files_to_change: ['src/app.js'],
      context_files: [],
      steps: ['Edit src/app.js'],
      acceptance: ['greet greets by name'],
      verify_cmd: 'node check.mjs',
      do_not_touch: [],
    },
  ],
  risks: [],
};
const done: ExecuteOutput = { status: 'done', summary: 'done', blocked_reason: '', files_changed: ['src/app.js'] };
const pass: ReviewOutput = { criteria_coverage: [{ id: 'AC-1', status: 'covered', evidence: 'src/app.js:1' }], findings: [] };

// The executor solves the first task it sees and gets the second one wrong (the checks still pass).
function fakeClaude() {
  let executions = 0;
  return async (options: RunnerOptions): Promise<RunnerResult> => {
    const prompt = options.appendSystemPrompt ?? '';
    let output: unknown;
    if (prompt.startsWith('You are the planner')) output = plan;
    else if (prompt.startsWith('You are an independent code reviewer')) output = pass;
    else if (prompt.startsWith('You are the executor')) {
      executions++;
      const body = executions === 1 ? "export const greet = (name) => `Hello, ${name}`;\n" : "export const greet = (name) => `Hi ${name}`;\n";
      writeFileSync(join(options.cwd, 'src', 'app.js'), body);
      output = done;
    }
    options.onMessage?.({
      type: 'system',
      subtype: 'init',
      session_id: 's',
      tools: [...(options.tools ?? []), 'StructuredOutput'],
      mcp_servers: [],
      plugins: [{ name: 'orchestrator-core' }, { name: 'flavor-test' }],
      skills: [],
      claude_code_version: '9.9.9',
    });
    return {
      ok: true,
      subtype: 'success',
      sessionId: 's',
      costUsd: 0.1,
      numTurns: 1,
      durationMs: 1,
      text: '',
      structuredOutput: output,
      errors: [],
      usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      exitCode: 0,
      timedOut: false,
      aborted: false,
    };
  };
}

describe('orc eval (simulated Claude, real git, real grader)', () => {
  let home: string;
  let harness: string;
  let printed: string[];

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'orc-eval-home-'));
    harness = makeHarness();
    printed = [];
  });

  afterEach(() => {
    for (const dir of [home, harness]) rmSync(dir, { recursive: true, force: true });
  });

  const env = (): Env => ({
    home,
    harnessRoot: harness,
    config: ConfigSchema.parse({ notifications: false }),
    store: new RunStore(join(home, 'runs')),
    claude: fakeClaude(),
    print: (text) => printed.push(text),
    now: () => new Date('2026-12-10T12:00:00Z'),
  });

  it('runs each task on a fresh fixture, grades it with the hidden tests and records the result per harness commit', async () => {
    const results = await runEval(env(), { mode: 'standard' });

    expect(results.map((r) => [r.task, r.run_status, r.grade?.passed, r.passed])).toEqual([
      ['a-good', 'succeeded', true, true],
      ['b-wrong', 'succeeded', false, false],
    ]);
    const good = results[0]!;
    expect(good).toMatchObject({ dirty: false, mode: 'standard', fix_iterations: 0, interventions: 0, tokens: 45 });
    expect(good.cost_usd).toBeCloseTo(0.3);

    // Each task got its own repository, and grading left no hidden test behind.
    const runs = results.map((r) => new RunStore(join(home, 'runs')).load(r.run_id));
    expect(new Set(runs.map((r) => r.repo)).size).toBe(2);
    for (const run of runs) expect(existsSync(join(run.worktree, 'test', '__grader__'))).toBe(false);

    const sha = git(harness, ['rev-parse', '--short', 'HEAD']);
    const file = JSON.parse(readFileSync(join(harness, 'evals', 'results', `${sha}.json`), 'utf8')) as { harness_sha: string; results: EvalResult[] };
    expect(file.harness_sha).toBe(sha);
    expect(file.results.map((r) => r.task)).toEqual(['a-good', 'b-wrong']);
    expect(printed.join('\n')).toContain('reprovada (run succeeded, grader falhou');
  });

  it('appends later rounds to the same commit and flags uncommitted harness changes', async () => {
    await runEval(env(), { tasks: ['a-good'], mode: 'standard' });
    writeFileSync(join(harness, 'pipelines', 'feature.yaml'), `${readFileSync(join(harness, 'pipelines', 'feature.yaml'), 'utf8')}\n`);
    const second = await runEval({ ...env(), now: () => new Date('2026-12-10T13:00:00Z') }, { tasks: ['a-good'], mode: 'standard' });

    expect(second[0]!.dirty).toBe(true);
    const report = evalReport(harness, [{ task: 'a-good', cost_usd: 0.5 }]);
    const sha = git(harness, ['rev-parse', '--short', 'HEAD']);
    expect(report).toContain(`${sha}* | 2 | 2 (100%) | 0.300`);
    expect(report).toContain('a-good | 0.500 | 2/2 US$ 0.300');
    expect(report).toContain('alterações não commitadas');
  });
});

describe('orc eval report', () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'orc-eval-report-'));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const result = (task: string, at: string, passed: boolean, cost: number): EvalResult => ({
    task,
    run_id: '0001',
    at,
    dirty: false,
    run_status: passed ? 'succeeded' : 'failed',
    passed,
    grade: null,
    cost_usd: cost,
    tokens: 1000,
    mode: 'standard',
    fix_iterations: 0,
    interventions: passed ? 0 : 1,
  });

  it('says how to start when there are no results', () => {
    expect(evalReport(root, [])).toContain('orc eval');
  });

  it('compares commits oldest first, per task and against the baseline', () => {
    put(root, {
      'evals/results/bbb2222.json': JSON.stringify({
        harness_sha: 'bbb2222',
        results: [result('x', '2026-12-11T00:00:00Z', true, 0.1), result('y', '2026-12-11T00:01:00Z', true, 0.3)],
      }),
      'evals/results/aaa1111.json': JSON.stringify({
        harness_sha: 'aaa1111',
        results: [result('x', '2026-12-10T00:00:00Z', true, 0.2), result('y', '2026-12-10T00:01:00Z', false, 0.4)],
      }),
    });
    const lines = evalReport(root, [{ task: 'x', cost_usd: 0.25 }]).split('\n');

    expect(lines[2]).toBe('aaa1111 | 2 | 1 (50%) | 0.300 | 1000 | 0.600 | 1');
    expect(lines[3]).toBe('bbb2222 | 2 | 2 (100%) | 0.200 | 1000 | 0.200 | 0');
    expect(lines).toContain('Tarefa | baseline US$ | aaa1111 | bbb2222');
    expect(lines).toContain('x | 0.250 | 1/1 US$ 0.200 | 1/1 US$ 0.100');
    expect(lines).toContain('y | - | 0/1 US$ 0.400 | 1/1 US$ 0.300');
    expect(lines.join('\n')).not.toContain('não commitadas');
  });
});

describe('orc eval baseline (one plain session per task, simulated Claude, real grader)', () => {
  let home: string;
  let harness: string;
  let calls: RunnerOptions[];

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'orc-baseline-home-'));
    harness = makeHarness();
    calls = [];
  });
  afterEach(() => {
    for (const dir of [home, harness]) rmSync(dir, { recursive: true, force: true });
  });

  // Solves the first task and gets the second one wrong, in a single session each.
  function plainClaude() {
    return async (options: RunnerOptions): Promise<RunnerResult> => {
      calls.push(options);
      const body = calls.length === 1 ? "export const greet = (name) => `Hello, ${name}`;\n" : "export const greet = (name) => `Hi ${name}`;\n";
      writeFileSync(join(options.cwd, 'src', 'app.js'), body);
      return {
        ok: true,
        subtype: 'success',
        sessionId: `plain-${calls.length}`,
        costUsd: 0.4,
        numTurns: 3,
        durationMs: 1,
        text: 'Done.',
        structuredOutput: undefined,
        errors: [],
        usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 30, cache_creation_input_tokens: 0 },
        exitCode: 0,
        timedOut: false,
        aborted: false,
      };
    };
  }

  // Each call to now() moves the clock 30 seconds, so durations are deterministic.
  function ticking() {
    let t = Date.parse('2026-12-11T12:00:00Z');
    return () => new Date((t += 30_000));
  }

  const env = (): Env => ({
    home,
    harnessRoot: harness,
    config: ConfigSchema.parse({ notifications: false }),
    store: new RunStore(join(home, 'runs')),
    claude: plainClaude(),
    print: () => {},
    now: ticking(),
  });

  it('gives the plain session the request with its acceptance criteria and the developer settings, then grades it', async () => {
    const results = await runBaseline(env(), { model: 'some-model', budget: 1.5 });

    expect(calls).toHaveLength(2);
    const first = calls[0]!;
    expect(first.prompt).toBe('Make greet(name) return "Hello, <name>".\n\nAcceptance criteria:\n- greet greets by name');
    expect(first).toMatchObject({ model: 'some-model', maxBudgetUsd: 1.5, settingSources: 'user,project,local', permissionMode: 'dontAsk' });
    expect(first.appendSystemPrompt).toBeUndefined();
    expect(first.env?.CLAUDE_CODE_DISABLE_AUTO_MEMORY).toBe('1');
    // Setup ran before the session: the flavor links node_modules.
    expect(existsSync(join(first.cwd, 'node_modules'))).toBe(true);

    expect(results.map((r) => [r.task, r.passed, r.grade?.passed, r.grade?.hidden])).toEqual([
      ['a-good', true, true, { passed: 1, total: 1 }],
      ['b-wrong', false, false, { passed: 0, total: 1 }],
    ]);
    expect(results[0]).toMatchObject({ run_id: 'plain-1', run_status: 'success', cost_usd: 0.4, tokens: 150, mode: null, fix_iterations: 0, duration_s: 30 });

    const file = JSON.parse(readFileSync(join(harness, 'evals', 'results', 'baseline', 'some-model.json'), 'utf8')) as { model: string; results: EvalResult[] };
    expect(file.model).toBe('some-model');
    expect(file.results.map((r) => r.task)).toEqual(['a-good', 'b-wrong']);
  });

  it('defaults to the plan model', async () => {
    const e = env();
    await runBaseline(e, { tasks: ['a-good'] });
    expect(calls[0]!.model).toBe(e.config.models.plan);
  });

  it('puts the plain sessions next to the latest harness commit in the report', async () => {
    await runBaseline(env(), { model: 'some-model' });
    await runEval({ ...env(), claude: fakeClaude(), now: () => new Date('2026-12-11T13:00:00Z') }, { mode: 'standard' });

    const report = evalReport(harness, []);
    const sha = git(harness, ['rev-parse', '--short', 'HEAD']);
    expect(report).toContain('Harness × LLM aberta');
    expect(report).toContain('LLM aberta some-model | 2 | 1 (50%) | 50% | 0.400 | 30s');
    expect(report).toContain(`harness ${sha} | 2 | 1 (50%) | 50% | 0.300 | 0s`);
    expect(report).toContain('a-good | 1/1 · ocultos 100% · US$ 0.400 · 30s | 1/1 · ocultos 100% · US$ 0.300 · 0s');
  });

  it('shows the plain sessions alone when the harness has no results yet', async () => {
    await runBaseline(env(), { tasks: ['a-good'], model: 'some-model' });
    const report = evalReport(harness, []);
    expect(report.startsWith('Harness × LLM aberta')).toBe(true);
    expect(report).toContain('LLM aberta some-model | 1 | 1 (100%) | 100%');
  });
});
