import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Finding, PlanOutput, Run, Verify } from '../src/config/schemas.js';
import { modifiedExistingTests, parseEslintJson, parseExitCode, parseTsc, parseVitestJson, type CommandOutput } from '../src/gates/checks.js';
import { prBody, prTitle, reviewReport } from '../src/gates/deliver.js';
import { fixPrompt } from '../src/gates/fix.js';
import { failureReason } from '../src/gates/llm.js';
import { raisedMode, reviewDepth, classifyRequest } from '../src/gates/mode.js';
import { planPrompt, validatePlan, verifyCmdProblem } from '../src/gates/plan.js';
import { acceptanceCriteria, decide, evidenceProblem } from '../src/gates/review.js';
import { regressions, verifyFingerprints } from '../src/gates/verify.js';
import { budgetGuard, fixLimitGuard, regressionGuard, stagnationGuard } from '../src/maestro/guards.js';
import { loadPipeline } from '../src/maestro/pipeline.js';
import { RunStore } from '../src/maestro/run-store.js';
import { git } from '../src/maestro/workspace.js';
import type { RunnerResult } from '../src/runner/gate-runner.js';
import { makeRepo, testAuthor } from './helpers/git-repo.js';

const out = (o: Partial<CommandOutput>): CommandOutput => ({ exitCode: 0, stdout: '', stderr: '', notFound: false, ...o });
const pipeline = loadPipeline(new URL('../pipelines/feature.yaml', import.meta.url).pathname);

describe('check parsers', () => {
  it('eslint: only severity 2 messages fail, paths become relative', () => {
    const stdout = JSON.stringify([
      { filePath: '/w/src/a.ts', messages: [{ severity: 2, ruleId: 'no-unused-vars', message: 'x is unused', line: 3 }] },
      { filePath: '/w/src/b.ts', messages: [{ severity: 1, ruleId: 'prefer-const', message: 'warn', line: 1 }] },
    ]);
    expect(parseEslintJson(out({ stdout, exitCode: 1 }), '/w')).toEqual({
      status: 'fail',
      failures: [{ file: 'src/a.ts', line: 3, message: 'no-unused-vars: x is unused' }],
    });
    expect(parseEslintJson(out({ stdout: '[]' }), '/w').status).toBe('pass');
    expect(parseEslintJson(out({ stdout: 'oops', stderr: 'config error' }), '/w').status).toBe('error');
  });

  it('tsc: parses error lines (format captured from real tsc output)', () => {
    const stdout = "src/bad.ts(1,14): error TS2322: Type 'string' is not assignable to type 'number'.";
    expect(parseTsc(out({ stdout, exitCode: 2 }))).toEqual({
      status: 'fail',
      failures: [{ file: 'src/bad.ts', line: 1, message: "TS2322: Type 'string' is not assignable to type 'number'." }],
    });
    expect(parseTsc(out({ exitCode: 0 })).status).toBe('pass');
    expect(parseTsc(out({ exitCode: 1, stderr: 'tsc: not configured' })).status).toBe('error');
  });

  it('vitest: reads the JSON report file', () => {
    const report = JSON.stringify({
      success: false,
      testResults: [
        {
          name: '/w/test/health.test.ts',
          status: 'failed',
          assertionResults: [
            { fullName: 'GET /health returns 503', status: 'failed', failureMessages: ['AssertionError: expected 200 to be 503\n at ...'] },
            { fullName: 'GET /health returns 200', status: 'passed', failureMessages: [] },
          ],
        },
        { name: '/w/test/broken.test.ts', status: 'failed', message: 'SyntaxError: Unexpected token\nmore', assertionResults: [] },
      ],
    });
    expect(parseVitestJson(out({ report, exitCode: 1 }), '/w')).toEqual({
      status: 'fail',
      failures: [
        { file: 'test/health.test.ts', message: 'GET /health returns 503: AssertionError: expected 200 to be 503' },
        { file: 'test/broken.test.ts', message: 'SyntaxError: Unexpected token' },
      ],
    });
    expect(parseVitestJson(out({ report: JSON.stringify({ success: true, testResults: [] }) }), '/w').status).toBe('pass');
    expect(parseVitestJson(out({ stderr: 'boom', exitCode: 1 }), '/w').status).toBe('error');
  });

  it('exit-code: non-zero fails with the tail of the output', () => {
    expect(parseExitCode(out({ exitCode: 1, stdout: 'leaks found: 1' }))).toEqual({
      status: 'fail',
      failures: [{ message: 'leaks found: 1' }],
    });
  });
});

describe('plan validation', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orc-plan-'));
    mkdirSync(join(dir, 'src'));
    writeFileSync(join(dir, 'src', 'app.ts'), '');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const plan = (subtask: Partial<PlanOutput['subtasks'][number]>): PlanOutput => ({
    summary: 's',
    acceptance_criteria: [{ id: 'AC-1', text: 't' }],
    risks: [],
    subtasks: [
      {
        id: 'S1',
        goal: 'g',
        files_to_change: ['src/health.ts'],
        context_files: ['src/app.ts:1-10'],
        steps: ['x'],
        acceptance: ['y'],
        verify_cmd: 'npm test',
        do_not_touch: [],
        ...subtask,
      },
    ],
  });

  it('accepts new files and existing context files with line ranges', () => {
    expect(validatePlan(plan({}), dir)).toEqual([]);
  });

  it('rejects missing context files, paths outside the repo and contradictions', () => {
    expect(
      validatePlan(plan({ context_files: ['src/nope.ts'], files_to_change: ['../etc/passwd', 'src/db/x.ts'], do_not_touch: ['src/db/**'] }), dir),
    ).toEqual([
      'S1: context file does not exist: src/nope.ts',
      'S1: file outside the repository: ../etc/passwd',
      'S1: src/db/x.ts is both in files_to_change and do_not_touch (src/db/**)',
    ]);
  });
});

describe('review decision', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orc-review-'));
    mkdirSync(join(dir, 'src'));
    writeFileSync(join(dir, 'src', 'health.ts'), ['import x from "y";', '', 'export function health() {', "  return { status: 'ok' };", '}'].join('\n'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const finding = (f: Partial<Finding>): Finding => ({
    id: 'F-1',
    severity: 'blocker',
    rubric_id: 'R-03',
    file: 'src/health.ts',
    lines: [3, 4],
    quote: "return { status: 'ok' }",
    problem: 'p',
    suggested_fix: 's',
    ...f,
  });
  const plan: PlanOutput = { summary: 's', acceptance_criteria: [{ id: 'AC-1', text: 't' }, { id: 'AC-2', text: 'u' }], subtasks: [], risks: [] } as unknown as PlanOutput;
  const green: Verify = { all_green: true, checks: [], tests_modified: [] };

  it('keeps findings whose quote is really at the cited lines (whitespace-insensitive, small margin)', () => {
    const changed = new Set(['src/health.ts']);
    expect(evidenceProblem(finding({}), dir, changed)).toBeNull();
    expect(evidenceProblem(finding({ quote: "return  {status: 'ok'}" }), dir, changed)).toBe('quote not found at the given lines');
    expect(evidenceProblem(finding({ quote: 'return    {   status:' }), dir, changed)).toBeNull();
  });

  it('discards hallucinated evidence', () => {
    const changed = new Set(['src/health.ts']);
    expect(evidenceProblem(finding({ quote: 'db.query(' }), dir, changed)).toBe('quote not found at the given lines');
    expect(evidenceProblem(finding({ lines: [40, 42] }), dir, changed)).toMatch(/beyond end of file/);
    expect(evidenceProblem(finding({ file: 'src/other.ts' }), dir, changed)).toBe('file not in the diff');
  });

  it('passes only with green checks, no valid blocker/major and every criterion covered', () => {
    const covered = [
      { id: 'AC-1', status: 'covered' as const, evidence: 'test/h.test.ts:1' },
      { id: 'AC-2', status: 'covered' as const, evidence: 'test/h.test.ts:9' },
    ];
    const changed = ['src/health.ts'];
    expect(decide({ criteria_coverage: covered, findings: [] }, plan.acceptance_criteria, green, dir, changed).pass).toBe(true);
    expect(decide({ criteria_coverage: covered, findings: [finding({})] }, plan.acceptance_criteria, green, dir, changed).pass).toBe(false);
    expect(decide({ criteria_coverage: covered, findings: [finding({ severity: 'nit' })] }, plan.acceptance_criteria, green, dir, changed).pass).toBe(true);
    const fake = decide({ criteria_coverage: covered, findings: [finding({ quote: 'nope' })] }, plan.acceptance_criteria, green, dir, changed);
    expect(fake.pass).toBe(true);
    expect(fake.discarded).toEqual([{ id: 'F-1', reason: 'quote not found at the given lines' }]);
    expect(decide({ criteria_coverage: covered.slice(0, 1), findings: [] }, plan.acceptance_criteria, green, dir, changed)).toMatchObject({ pass: false, uncovered: ['AC-2'] });
  });
});

describe('verify helpers', () => {
  const verify = (statuses: Record<string, 'pass' | 'fail'>): Verify => ({
    all_green: Object.values(statuses).every((s) => s === 'pass'),
    checks: Object.entries(statuses).map(([id, status]) => ({
      id,
      command: id,
      status,
      duration_ms: 1,
      failures: status === 'fail' ? [{ file: 'a.ts', message: 'm' }] : [],
    })),
    tests_modified: [],
  });

  it('fingerprints failing checks by check and file', () => {
    expect(verifyFingerprints(verify({ lint: 'pass', test: 'fail' }), 2)).toEqual(['v2:test|a.ts']);
  });

  it('detects checks that regressed', () => {
    expect(regressions(verify({ lint: 'pass', test: 'fail' }), verify({ lint: 'fail', test: 'pass' }))).toEqual(['lint']);
    expect(regressions(undefined, verify({ lint: 'fail' }))).toEqual([]);
  });

  it('fix prompt lists failing checks, or review blockers when checks are green', () => {
    expect(fixPrompt(verify({ test: 'fail' }), undefined)).toContain('check "test"');
    const review = {
      run_id: '1',
      iteration: 1,
      reviewer: { model: 'm', rubric: 'r' },
      criteria_coverage: [{ id: 'AC-2', status: 'not_covered' as const, evidence: null }],
      findings: [
        { id: 'F-1', severity: 'major' as const, rubric_id: 'R-1', file: 'a.ts', lines: [1, 2] as [number, number], quote: 'q', problem: 'broken', suggested_fix: 'fix it' },
        { id: 'F-2', severity: 'nit' as const, rubric_id: 'R-1', file: 'a.ts', lines: [1, 2] as [number, number], quote: 'q', problem: 'style', suggested_fix: 'x' },
      ],
    };
    const prompt = fixPrompt(verify({ test: 'pass' }), review, ['use db.ping()']);
    expect(prompt).toContain('F-1 [major] a.ts:1-2: broken');
    expect(prompt).not.toContain('F-2');
    expect(prompt).toContain('AC-2');
    expect(prompt).toContain('- use db.ping()');
  });
});

function run(partial: Partial<Run>): Run {
  return {
    run_id: '0001',
    intent: 'feature',
    pipeline: 'feature@1',
    flavor: 'node@0.1.0',
    mode: 'standard',
    repo: '/r',
    base: 'main',
    branch: 'orc/0001-x',
    worktree: '/w',
    status: 'running',
    current_gate: 'review',
    gates: {},
    loop: { fix_iterations: 0, max: 2, fingerprints: [] },
    budget: { limit_usd: 2, spent_usd: 0 },
    approvals: [],
    created_at: '2026-12-10T00:00:00Z',
    updated_at: '2026-12-10T00:00:00Z',
    ...partial,
  };
}

describe('guards', () => {
  it('fix limit', () => {
    expect(fixLimitGuard(run({ loop: { fix_iterations: 2, max: 2, fingerprints: [] } }), 'fix', pipeline)).toMatch(/Fix limit/);
    expect(fixLimitGuard(run({ loop: { fix_iterations: 1, max: 2, fingerprints: [] } }), 'fix', pipeline)).toBeNull();
    expect(fixLimitGuard(run({ loop: { fix_iterations: 2, max: 2, fingerprints: [] } }), 'deliver', pipeline)).toBeNull();
  });

  it('stagnation: same blocking problems in two consecutive reviews', () => {
    const same = run({ loop: { fix_iterations: 1, max: 2, fingerprints: ['r1:R-03|a.ts', 'r2:R-03|a.ts'] } });
    expect(stagnationGuard(same, 'fix', pipeline)).toMatch(/Stagnation/);
    const progress = run({ loop: { fix_iterations: 1, max: 2, fingerprints: ['r1:R-03|a.ts', 'r1:R-01|b.ts', 'r2:R-03|a.ts'] } });
    expect(stagnationGuard(progress, 'fix', pipeline)).toBeNull();
  });

  it('stagnation on checks waits for one fix on a stronger model before escalating to the human', () => {
    const gate = (model: string) => ({ status: 'succeeded' as const, attempts: 1, cost_usd: 0, artifacts: [], model });
    const loop = { fix_iterations: 1, max: 2, fingerprints: ['v1:test|a.ts', 'v2:test|a.ts'] };
    const cheapFix = run({ loop, gates: { execute: gate('haiku'), fix: gate('haiku') } });
    expect(stagnationGuard(cheapFix, 'fix', pipeline)).toBeNull();
    const strongFix = run({ loop, gates: { execute: gate('haiku'), fix: gate('sonnet') } });
    expect(stagnationGuard(strongFix, 'fix', pipeline)).toMatch(/Stagnation: the same checks problems/);
  });

  it('regression and budget', () => {
    expect(regressionGuard(run({ loop: { fix_iterations: 1, max: 2, fingerprints: [], regression: 'lint broke' } }), 'fix', pipeline)).toBe('lint broke');
    expect(budgetGuard(run({ budget: { limit_usd: 1, spent_usd: 1.2 } }), 'review', pipeline)).toMatch(/budget/);
    expect(budgetGuard(run({ budget: { limit_usd: 1, spent_usd: 1.2 } }), 'deliver', pipeline)).toBeNull();
  });
});

describe('pull request text', () => {
  it('has title from the plan summary, criteria checklist and cost table', () => {
    const plan = { summary: 'Add GET /health with a database check. More text.', acceptance_criteria: [{ id: 'AC-1', text: 'returns 200' }], subtasks: [], risks: [] } as unknown as PlanOutput;
    const r = run({
      gates: { plan: { status: 'succeeded', attempts: 1, cost_usd: 0.31, artifacts: [], model: 'claude-opus-5-5' } },
      budget: { limit_usd: 2, spent_usd: 0.31 },
    });
    expect(prTitle(plan, r)).toBe('Add GET /health with a database check.');
    const body = prBody(r, plan, undefined, {
      run_id: '0001',
      iteration: 1,
      reviewer: { model: 'm', rubric: 'r' },
      criteria_coverage: [{ id: 'AC-1', status: 'covered', evidence: 'test/h.test.ts:3' }],
      findings: [],
    });
    expect(body).toContain('- [x] AC-1: returns 200 (test/h.test.ts:3)');
    expect(body).toContain('| plan | claude-opus-5-5 | 0.310 |');
    expect(body).not.toContain('Pending');
    expect(prBody({ ...r, draft: true }, plan, undefined, undefined, 'Fix limit reached')).toContain('- Escalation: Fix limit reached');
  });
});

describe('review report', () => {
  const review = { run_id: '0001', iteration: 1, reviewer: { model: 'm', rubric: 'r' }, criteria_coverage: [{ id: 'AC-1', status: 'covered' as const, evidence: 'x' }], findings: [] };
  const check = (id: string, status: 'pass' | 'fail' | 'error', message = '') => ({ id, command: `run ${id}`, status, duration_ms: 1, failures: message ? [{ message }] : [] });
  const failed = run({ gates: { review: { status: 'succeeded', result: 'fail', attempts: 1, cost_usd: 0, artifacts: [] } } });

  it('calls a review inconclusive when the only problem is a check that could not run', () => {
    const verify = { all_green: false, tests_modified: [], checks: [check('lint', 'error', 'npm error code EACCES\nmore'), check('test', 'pass')] } as unknown as Verify;
    const text = reviewReport(failed, verify, review);
    expect(text).toContain('**Verdict: inconclusive (some checks could not run)**');
    expect(text).toContain('- lint (`run lint`): npm error code EACCES');
  });

  it('still requests changes when a check really fails', () => {
    const verify = { all_green: false, tests_modified: [], checks: [check('lint', 'error', 'x'), check('test', 'fail', 'boom')] } as unknown as Verify;
    expect(reviewReport(failed, verify, review)).toContain('**Verdict: changes requested**');
  });
});

describe('mode rules (D21)', () => {
  const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(' ');

  it('a small request with no sensitive area is quick', () => {
    expect(classifyRequest('Add a GET /health endpoint', ['returns 200'])).toMatchObject({ mode: 'quick' });
  });

  it('a sensitive area makes it standard whatever the size', () => {
    expect(classifyRequest('Fix the login redirect', [])).toMatchObject({ mode: 'standard', reason: expect.stringContaining('login') });
    expect(classifyRequest('Rename a column', ['add a migration'])).toMatchObject({ mode: 'standard' });
  });

  it('a large request is standard; one in between is left to the classifier', () => {
    expect(classifyRequest(words(81), [])).toMatchObject({ mode: 'standard', reason: expect.stringContaining('81 words') });
    expect(classifyRequest('Change src/a.ts src/b.ts src/c.ts and src/d.ts', [])).toMatchObject({ mode: 'standard' });
    expect(classifyRequest(words(50), [])).toMatchObject({ mode: 'ambiguous' });
  });

  const run = (mode: Run['mode'], fix = 0, previous?: Run['review_depth']) => ({
    mode,
    loop: { fix_iterations: fix, max: 2, fingerprints: [] },
    ...(previous ? { review_depth: previous } : {}),
  });

  it('skips the review only for a small quick change that passed on the first try', () => {
    expect(reviewDepth(run('quick'), { files: ['src/a.ts'], lines: 12 }).depth).toBe('skip');
    expect(reviewDepth(run('quick', 1), { files: ['src/a.ts'], lines: 12 }).depth).toBe('standard');
    expect(reviewDepth(run('standard'), { files: ['src/a.ts'], lines: 12 }).depth).toBe('standard');
    expect(reviewDepth(run('quick'), { files: ['src/a.ts'], lines: 41 }).depth).toBe('standard');
  });

  it('goes deep for sensitive paths, large diffs and mode full', () => {
    expect(reviewDepth(run('quick'), { files: ['src/auth/session.ts'], lines: 3 })).toMatchObject({ depth: 'deep', reason: expect.stringContaining('src/auth/session.ts') });
    expect(reviewDepth(run('standard'), { files: ['src/a.ts'], lines: 301 }).depth).toBe('deep');
    expect(reviewDepth(run('full'), { files: ['src/a.ts'], lines: 1 }).depth).toBe('deep');
  });

  it('never lowers the depth of an earlier review', () => {
    const previous = { depth: 'deep' as const, reason: 'touches a sensitive path' };
    expect(reviewDepth(run('quick', 1, previous), { files: ['src/a.ts'], lines: 2 })).toEqual(previous);
  });

  it('raises the mode to match the review depth, never lowers it', () => {
    expect(raisedMode('quick', 'standard')).toBe('standard');
    expect(raisedMode('quick', 'deep')).toBe('full');
    expect(raisedMode('standard', 'skip')).toBe('standard');
    expect(raisedMode('quick', 'skip')).toBe('quick');
  });

  it('the plan prompt asks for a lean plan only in quick mode', () => {
    expect(planPrompt({ prompt: 'x', acceptance: [] }, 'node', true)).toContain('Keep the plan lean');
    expect(planPrompt({ prompt: 'x', acceptance: [] }, 'node')).not.toContain('Keep the plan lean');
  });
});

describe('fixes from the first real eval round (M2-13)', () => {
  const allow = ['Bash(npm run *)', 'Bash(npm test *)', 'Bash(npx tsc *)', 'Bash(npx vitest *)', 'Bash(npx eslint *)'];

  it('accepts a verify_cmd made only of allowed commands, joined with &&', () => {
    expect(verifyCmdProblem('npx vitest run test/health.test.ts', allow)).toBeNull();
    expect(verifyCmdProblem('npx tsc --noEmit && npx eslint . && npx vitest run', allow)).toBeNull();
    expect(verifyCmdProblem('npm test', allow)).toBeNull();
  });

  it('rejects pipes, ;, redirects, $ and commands outside the allowlist', () => {
    for (const command of ['npx vitest run 2>&1 | tail -n 25', 'npx vitest run; echo "EXIT=$?"', 'npx vitest run > out.txt', 'npx vitest run &']) {
      expect(verifyCmdProblem(command, allow), command).toMatch(/shell operators/);
    }
    expect(verifyCmdProblem('node check.mjs', allow)).toMatch(/not allowed for the executor: node check.mjs/);
    expect(verifyCmdProblem('npx vitestx run', allow)).toMatch(/not allowed/);
    expect(verifyCmdProblem('npx tsc --noEmit && git diff', allow)).toMatch(/not allowed for the executor: git diff \(/);
  });

  it('plan validation checks verify_cmd only when the flavor grants shell commands', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orc-plan-cmd-'));
    const plan: PlanOutput = {
      summary: 's',
      acceptance_criteria: [{ id: 'AC-1', text: 'x' }],
      subtasks: [{ id: 'S1', goal: 'g', files_to_change: ['src/a.ts'], context_files: [], steps: ['x'], acceptance: ['y'], verify_cmd: 'npx vitest run | tail', do_not_touch: [] }],
      risks: [],
    };
    expect(validatePlan(plan, dir, allow)).toEqual([expect.stringMatching(/^S1: verify_cmd "npx vitest run \| tail" uses shell operators/)]);
    expect(validatePlan(plan, dir, ['Read'])).toEqual([]);
    expect(validatePlan(plan, dir)).toEqual([]);
    rmSync(dir, { recursive: true, force: true });
  });

  it('tells the planner which commands the executor may run', () => {
    const prompt = planPrompt({ prompt: 'p', acceptance: [] }, 'node', false, ['Read', ...allow]);
    expect(prompt).toContain('## Commands the executor may run');
    expect(prompt).toContain('- `npx vitest *`');
    expect(planPrompt({ prompt: 'p', acceptance: [] }, 'node')).not.toContain('Commands the executor');
  });

  it('test protection allows new tests appended to an existing file, not changed or removed ones', () => {
    const original = "it('a', () => {});\n";
    const repo = makeRepo({ 'test/a.test.ts': original, 'test/b.test.ts': original, 'test/c.test.ts': original, 'src/x.ts': 'x\n' });
    const commit = (files: Record<string, string | null>) => {
      for (const [path, content] of Object.entries(files)) {
        if (content === null) rmSync(join(repo, path));
        else writeFileSync(join(repo, path), content);
      }
      git(repo, ['add', '-A']);
      git(repo, ['-c', `user.name=${testAuthor.name}`, '-c', `user.email=${testAuthor.email}`, 'commit', '-q', '-m', 'change']);
    };
    git(repo, ['checkout', '-q', '-b', 'work']);
    commit({
      'test/a.test.ts': `${original}it('added', () => {});\n`,
      'test/b.test.ts': "it('a changed', () => {});\n",
      'test/c.test.ts': null,
      'test/new.test.ts': original,
      'src/x.ts': 'y\n',
    });
    expect(modifiedExistingTests(repo, 'main', ['test/**']).sort()).toEqual(['test/b.test.ts', 'test/c.test.ts']);
    rmSync(repo, { recursive: true, force: true });
  });

  it('test protection lets a new test widen an existing import, nothing else', () => {
    const head = "import { describe, expect, it } from 'vitest';\nimport { a } from '../src/a.js';\n";
    const body = "it('a', () => {\n  expect(a()).toBe(1);\n});\n";
    const files = ['widened', 'module', 'dropped', 'kind', 'assertion'];
    const repo = makeRepo(Object.fromEntries(files.map((f) => [`test/${f}.test.ts`, head + body])));
    git(repo, ['checkout', '-q', '-b', 'work']);
    const write = (file: string, text: string) => writeFileSync(join(repo, 'test', `${file}.test.ts`), text);
    const added = "it('b', () => {\n  expect(b()).toBe(2);\n});\n";
    write('widened', `import { describe, expect, it, vi } from 'vitest';\nimport { a, b } from '../src/a.js';\n${body}${added}`);
    write('module', `import { describe, expect, it } from 'vitest';\nimport { a, b } from '../src/fake.js';\n${body}${added}`);
    write('dropped', `import { describe, expect, it } from 'vitest';\nimport { b } from '../src/a.js';\n${body}${added}`);
    write('kind', `import { describe, expect, it } from 'vitest';\nimport type { a, b } from '../src/a.js';\n${body}${added}`);
    write('assertion', `import { describe, expect, it } from 'vitest';\nimport { a, b } from '../src/a.js';\n${body.replace('toBe(1)', 'toBeDefined()')}${added}`);
    git(repo, ['add', '-A']);
    git(repo, ['-c', `user.name=${testAuthor.name}`, '-c', `user.email=${testAuthor.email}`, 'commit', '-q', '-m', 'tests']);
    expect(modifiedExistingTests(repo, 'main', ['test/**']).sort()).toEqual(['test/assertion.test.ts', 'test/dropped.test.ts', 'test/kind.test.ts', 'test/module.test.ts']);
    rmSync(repo, { recursive: true, force: true });
  });

  it('the review judges the user\'s criteria when the request has them; the plan\'s otherwise', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orc-criteria-'));
    const store = new RunStore(dir);
    mkdirSync(join(dir, '0001', 'artifacts'), { recursive: true });
    const plan: PlanOutput = {
      summary: 's',
      acceptance_criteria: [
        { id: 'AC-1', text: 'restated' },
        { id: 'AC-2', text: 'new tests live in test/users.test.ts' },
      ],
      subtasks: [{ id: 'S1', goal: 'g', files_to_change: ['a'], context_files: [], steps: ['x'], acceptance: ['y'], verify_cmd: 'npm test', do_not_touch: [] }],
      risks: [],
    };
    store.writeArtifact('0001', 'plan.json', plan);
    expect(acceptanceCriteria(store, '0001', ['GET /users/ works'])).toEqual([{ id: 'AC-1', text: 'GET /users/ works' }]);
    expect(acceptanceCriteria(store, '0001', [])).toEqual(plan.acceptance_criteria);
    expect(acceptanceCriteria(store, '0002', [])).toEqual([]);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('timeout reason', () => {
  const timedOut: RunnerResult = {
    ok: false, subtype: 'timeout', costUsd: 0, numTurns: 0, durationMs: 0, text: '', errors: [],
    exitCode: null, timedOut: true, aborted: false,
  };

  it('says how long the computer slept when a gate times out', () => {
    expect(failureReason('execute', timedOut)).toBe('Gate "execute" timed out');
    expect(failureReason('execute', { ...timedOut, sleptMs: 40 * 60_000 })).toBe(
      'Gate "execute" timed out (the computer also slept 40 min, not counted)',
    );
  });
});
