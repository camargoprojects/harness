import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRun, listRuns, type Env } from '../src/cli/commands.js';
import { ConfigSchema } from '../src/config/config.js';
import { addRepo } from '../src/config/repos.js';
import type { PlanOutput, Run } from '../src/config/schemas.js';
import { RunStore } from '../src/maestro/run-store.js';
import { branchDiff, commitAll } from '../src/maestro/workspace.js';
import type { RunnerOptions, RunnerResult } from '../src/runner/gate-runner.js';
import { createApp, type LessonView } from '../src/server/app.js';
import { costSummary } from '../src/server/costs.js';
import { makeRepo, testAuthor } from './helpers/git-repo.js';

const realRoot = fileURLToPath(new URL('..', import.meta.url));
const PORT = 4317;
const TOKEN = 'a'.repeat(32);
const HOST = `127.0.0.1:${PORT}`;

const plan: PlanOutput = {
  summary: 'Document the app.',
  acceptance_criteria: [{ id: 'AC-1', text: 'README explains the app' }],
  subtasks: [
    {
      id: 'S1',
      goal: 'Write the README',
      files_to_change: ['README.md'],
      context_files: ['package.json'],
      steps: ['Write it'],
      acceptance: ['README exists'],
      verify_cmd: 'npm test',
      do_not_touch: [],
    },
  ],
  risks: [],
};

// Answers every session as the planner would; enough for plan-only runs.
async function fakeClaude(options: RunnerOptions): Promise<RunnerResult> {
  options.onMessage?.({
    type: 'system',
    subtype: 'init',
    session_id: 's1',
    tools: [...(options.tools ?? []), 'StructuredOutput'],
    mcp_servers: [],
    plugins: [{ name: 'orchestrator-core' }, { name: 'flavor-node' }],
    skills: [],
  });
  return {
    ok: true,
    subtype: 'success',
    sessionId: 's1',
    costUsd: 0.01,
    numTurns: 1,
    durationMs: 1,
    text: '',
    structuredOutput: options.appendSystemPrompt?.startsWith('You are the request classifier') ? { mode: 'quick', reason: 'small' } : plan,
    errors: [],
    exitCode: 0,
    timedOut: false,
    aborted: false,
  };
}

describe('panel server', () => {
  let home: string;
  let repo: string;
  let uiDir: string;
  let env: Env;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'orc-server-'));
    repo = makeRepo({ 'package.json': '{}', 'README.md': '# app\n' });
    uiDir = mkdtempSync(join(tmpdir(), 'orc-ui-'));
    mkdirSync(join(uiDir, 'assets'));
    writeFileSync(join(uiDir, 'index.html'), '<html><head><title>x</title></head><body></body></html>');
    writeFileSync(join(uiDir, 'assets', 'app.js'), 'console.log(1)');
    env = {
      home,
      harnessRoot: realRoot,
      config: ConfigSchema.parse({ notifications: false }),
      store: new RunStore(join(home, 'runs')),
      claude: fakeClaude,
      print: () => {},
      now: () => new Date('2026-12-10T12:00:00Z'),
    };
  });
  afterEach(() => {
    for (const dir of [home, repo, uiDir]) rmSync(dir, { recursive: true, force: true });
  });

  const appWith = (extra: Partial<Parameters<typeof createApp>[0]> = {}) => createApp({ env, port: PORT, token: TOKEN, uiDir, pollMs: 10, ...extra });
  // Panel requests reach only registered repositories, by the developer's choice or evidence in the request.
  const register = (path: string) => addRepo(home, path, env.now()).repo;
  const call = (app: ReturnType<typeof createApp>, path: string, init: RequestInit & { headers?: Record<string, string> } = {}) =>
    app.request(`http://${HOST}${path}`, { ...init, headers: { host: HOST, 'x-orc-token': TOKEN, ...init.headers } });
  const post = (app: ReturnType<typeof createApp>, path: string, body: unknown) =>
    call(app, path, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', origin: `http://${HOST}` } });

  async function until(check: () => boolean): Promise<void> {
    for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 10));
    expect(check()).toBe(true);
  }

  it('accepts only its own host and origin, and requires the session token', async () => {
    const app = appWith();
    expect((await call(app, '/api/runs', { headers: { host: 'evil.example:4317' } })).status).toBe(403);
    expect((await call(app, '/api/runs', { headers: { origin: 'http://evil.example' } })).status).toBe(403);
    expect((await call(app, '/api/runs', { headers: { 'x-orc-token': 'wrong' } })).status).toBe(401);
    expect((await call(app, `/api/runs?token=${TOKEN}`, { headers: { 'x-orc-token': '' } })).status).toBe(200);
    expect((await call(app, '/api/runs')).status).toBe(200);
  });

  it('serves the panel with the token, and assets by plain file name only', async () => {
    const app = appWith();
    const html = await (await call(app, '/runs/0001')).text();
    expect(html).toContain(`<meta name="orc-token" content="${TOKEN}"></head>`);
    expect(await (await call(app, '/assets/app.js')).text()).toBe('console.log(1)');
    expect((await call(app, '/assets/..%2Findex.html')).status).toBe(404);
  });

  it('lists runs with their prompt, shows one run and reads only its own artifacts', async () => {
    const run = createRun(env, { prompt: 'Document the app', repo, pipeline: 'plan-only' });
    const app = appWith();
    const list = (await (await call(app, '/api/runs')).json()) as (Run & { prompt: string })[];
    expect(list.map((r) => [r.run_id, r.prompt])).toEqual([[run.run_id, 'Document the app']]);

    const detail = (await (await call(app, `/api/runs/${run.run_id}`)).json()) as { artifacts: string[] };
    expect(detail.artifacts).toEqual(['request.json']);
    expect(((await (await call(app, `/api/runs/${run.run_id}/artifacts/request.json`)).json()) as { prompt: string }).prompt).toBe('Document the app');
    for (const name of ['..%2Frun.json', '.env', 'missing.json']) {
      expect((await call(app, `/api/runs/${run.run_id}/artifacts/${name}`)).status).toBe(404);
    }
    expect((await call(app, '/api/runs/..')).status).toBe(404);
  });

  it('streams events from a sequence number and keeps following the log', async () => {
    const run = createRun(env, { prompt: 'x', repo, pipeline: 'plan-only' });
    env.store.appendEvent(run.run_id, 'gate.started', {}, 'intake');
    env.store.appendEvent(run.run_id, 'gate.completed', {}, 'intake');
    const app = appWith();
    const response = await call(app, `/api/runs/${run.run_id}/events`, { headers: { 'last-event-id': '1' } });
    const reader = response.body!.getReader();
    let text = '';
    const read = async (needle: string) => {
      while (!text.includes(needle)) text += new TextDecoder().decode((await reader.read()).value);
    };
    await read('event: gate.completed');
    expect(text).not.toContain('id: 1\n');
    env.store.appendEvent(run.run_id, 'gate.started', {}, 'plan');
    await read('id: 3');
    await reader.cancel();
  });

  it('starts a run from the panel and drives it in the background', async () => {
    const app = appWith();
    const { id } = register(repo);
    expect((await post(app, '/api/runs', { chosen: id })).status).toBe(400);
    const response = await post(app, '/api/runs', { prompt: 'Document the app', chosen: id, pipeline: 'plan-only' });
    expect(response.status).toBe(202);
    const { run_id } = (await response.json()) as Run;
    await until(() => env.store.load(run_id).status === 'succeeded');
    expect(env.store.listArtifacts(run_id)).toContain('plan.md');
  });

  it('starts panel runs only in the repository the developer chose, never in a default one', async () => {
    const started: string[] = [];
    const driveFn = async (_env: Env, runId: string) => (started.push(runId), env.store.load(runId));
    const app = appWith({ driveFn });
    const { id, path } = register(repo);
    expect(((await (await call(app, '/api/info')).json()) as { repo: string | null }).repo).toBeNull();
    const refused = await post(app, '/api/runs', { prompt: 'x', pipeline: 'plan-only' });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ error: 'Em qual repositório devo fazer essa alteração?', needs: 'repo', options: [{ id }] });
    expect(listRuns(env, 10)).toEqual([]);
    const response = await post(app, '/api/runs', { prompt: 'x', pipeline: 'plan-only', chosen: id });
    expect(response.status).toBe(202);
    expect(env.store.load(started[0]!)).toMatchObject({ repo: path, repo_evidence: { kind: 'chosen', text: id } });
  });

  it('refuses a second run on a busy repository and aborts the active one through its signal', async () => {
    let signal: AbortSignal | undefined;
    const app = appWith({
      driveFn: (_env, runId, s) =>
        new Promise<Run>((resolve) => {
          signal = s;
          s?.addEventListener('abort', () => resolve(env.store.load(runId)));
        }),
    });
    const { id } = register(repo);
    const first = (await (await post(app, '/api/runs', { prompt: 'a', chosen: id, pipeline: 'plan-only' })).json()) as Run;
    expect((await post(app, '/api/runs', { prompt: 'b', chosen: id, pipeline: 'plan-only' })).status).toBe(409);
    expect((await post(app, `/api/runs/${first.run_id}/approve`, {})).status).toBe(409);
    expect((await post(app, `/api/runs/${first.run_id}/abort`, {})).status).toBe(202);
    expect(signal?.aborted).toBe(true);
  });

  it('applies human decisions and continues the run', async () => {
    const started: string[] = [];
    const app = appWith({ driveFn: async (_env, runId) => (started.push(runId), env.store.load(runId)) });
    const run = createRun(env, { prompt: 'x', repo, pipeline: 'plan-only' });
    env.store.save({ ...run, status: 'awaiting_human', current_gate: 'plan', pause: { kind: 'escalation', reason: 'stuck' } });

    expect((await post(app, `/api/runs/${run.run_id}/guide`, { text: '' })).status).toBe(400);
    expect((await post(app, `/api/runs/${run.run_id}/guide`, { text: 'Use the README' })).status).toBe(202);
    expect(started).toEqual([run.run_id]);
    expect(env.store.load(run.run_id).guidance).toEqual(['Use the README']);

    // Not paused any more: the CLI rule rejects a second decision.
    expect((await post(app, `/api/runs/${run.run_id}/draft`, {})).status).toBe(409);
  });

  it('serves the run branch diff against its base, and the gate caps with the run', async () => {
    const run = createRun(env, { prompt: 'x', repo, pipeline: 'plan-only' });
    execFileSync('git', ['checkout', '-q', '-b', 'orc/feat'], { cwd: repo });
    writeFileSync(join(repo, 'README.md'), '# app\n\nNew line.\n');
    commitAll(repo, 'docs', testAuthor);
    env.store.save({ ...run, base: 'main', branch: 'orc/feat' });
    const app = appWith();
    const { diff, truncated } = (await (await call(app, `/api/runs/${run.run_id}/diff`)).json()) as { diff: string; truncated: boolean };
    expect(truncated).toBe(false);
    expect(diff).toContain('+New line.');
    const detail = (await (await call(app, `/api/runs/${run.run_id}`)).json()) as { gate_caps: Record<string, number> };
    expect(detail.gate_caps.review).toBe(env.config.budget.gate_usd.review);
    expect((await call(app, '/api/runs/9999/diff')).status).toBe(404);
  });

  it('turns a typed request into a proposal and starts the confirmed review of uncommitted work', async () => {
    const started: string[] = [];
    const driveFn = async (_env: Env, runId: string) => (started.push(runId), env.store.load(runId));
    expect(await (await post(appWith(), '/api/intent', { prompt: 'preciso de uma revisão de código' })).json()).toMatchObject({ ready: false, needs: 'repo', options: [] });
    const { id } = register(repo);
    const app = appWith({ driveFn });
    expect((await post(app, '/api/intent', { prompt: '' })).status).toBe(400);
    expect((await app.request(`http://${HOST}/api/intent`, { method: 'POST', headers: { host: HOST } })).status).toBe(401);

    writeFileSync(join(repo, 'README.md'), '# app\n\nUncommitted.\n');
    const proposal = (await (await post(app, '/api/intent', { prompt: 'preciso de uma revisão de código', chosen: id })).json()) as Record<string, unknown>;
    expect(proposal).toMatchObject({ pipeline: 'review-only', target: 'worktree', ready: true });
    expect(started).toEqual([]);

    const response = await post(app, '/api/runs', { prompt: 'preciso de uma revisão de código', chosen: id, pipeline: 'review-only', target: 'worktree' });
    expect(response.status).toBe(202);
    const run = env.store.load(started[0]!);
    expect(run.target).toBe('worktree');
    const { diff } = (await (await call(app, `/api/runs/${run.run_id}/diff`)).json()) as { diff: string };
    expect(diff).toContain('+Uncommitted.');
  });

  it('cuts a diff larger than the limit instead of failing', () => {
    writeFileSync(join(repo, 'big.txt'), 'x'.repeat(5000));
    execFileSync('git', ['checkout', '-q', '-b', 'big'], { cwd: repo });
    commitAll(repo, 'big', testAuthor);
    const result = branchDiff(repo, 'main', 'big', 1000);
    expect(result.truncated).toBe(true);
    expect(result.diff.length).toBeLessThanOrEqual(1000);
  });

  it('returns pipelines by id only', async () => {
    const app = appWith();
    expect(((await (await call(app, '/api/pipelines/feature')).json()) as { start: string }).start).toBe('intake');
    expect((await call(app, '/api/pipelines/..%2Fpackage')).status).toBe(404);
  });

  it('lists lessons with their origin run, and approves or retires them from the panel', async () => {
    const run = createRun(env, { prompt: 'Add POST /users', repo, pipeline: 'plan-only' });
    const dir = join(home, 'lessons', 'candidates');
    mkdirSync(dir, { recursive: true });
    const lesson = (title: string) =>
      `---\ntitle: ${title}\nscope: project\nrepo: ${JSON.stringify(repo)}\ngates: [execute, review]\nstatus: candidate\nevidence: { runs: ["${run.run_id}"] }\ncounters: { loaded: 0, helpful: 0, harmful: 0 }\ncreated: 2026-12-11\n---\n**Rule:** Wrap body reads.\n**Why:** It crashed.\n`;
    writeFileSync(join(dir, `${run.run_id}-1-wrap.md`), lesson('Wrap body reads'));
    writeFileSync(join(dir, `${run.run_id}-2-noise.md`), lesson('Too specific'));
    const app = appWith();

    expect((await app.request(`http://${HOST}/api/lessons`, { headers: { host: HOST } })).status).toBe(401);
    const list = (await (await call(app, '/api/lessons')).json()) as LessonView[];
    expect(list.map((l) => [l.id, l.meta.status, l.origin])).toEqual([
      [`${run.run_id}-1-wrap`, 'candidate', { run_id: run.run_id, title: 'Add POST /users' }],
      [`${run.run_id}-2-noise`, 'candidate', { run_id: run.run_id, title: 'Add POST /users' }],
    ]);

    expect((await post(app, `/api/lessons/${run.run_id}-1-wrap/approve`, { globs: [''] })).status).toBe(400);
    expect((await post(app, '/api/lessons/..%2F..%2Fx/approve', {})).status).toBe(404);
    expect((await post(app, '/api/lessons/missing/approve', {})).status).toBe(409);
    const approved = (await (await post(app, `/api/lessons/${run.run_id}-1-wrap/approve`, { globs: ['src/**'], keywords: ['body'] })).json()) as LessonView;
    expect(approved.meta).toMatchObject({ status: 'active', applies_when: { globs: ['src/**'], keywords: ['body'] } });

    expect((await post(app, `/api/lessons/${run.run_id}-2-noise/retire`, { reason: '' })).status).toBe(400);
    const retired = (await (await post(app, `/api/lessons/${run.run_id}-2-noise/retire`, { reason: 'descartada no painel' })).json()) as LessonView;
    expect(retired.meta).toMatchObject({ status: 'retired', retired_reason: 'descartada no painel' });
    const after = (await (await call(app, '/api/lessons')).json()) as LessonView[];
    expect(after.map((l) => l.meta.status)).toEqual(['active', 'retired']);
  });

  it('offers the registered repositories, proposes only in one of them, and serves the doctor checklist', async () => {
    const other = makeRepo({ 'package.json': '{}' });
    try {
      const mine = addRepo(home, repo, new Date('2026-12-10T09:00:00Z')).repo;
      const theirs = addRepo(home, other, new Date('2026-12-10T10:00:00Z')).repo;
      createRun(env, { prompt: 'x', repo: mine.path, pipeline: 'plan-only' });
      const checks = async (target?: string) => [{ name: 'gitleaks', ok: false, detail: `não encontrado (${target})`, fix: 'brew install gitleaks' }];
      const app = appWith({ checks });
      const info = (await (await call(app, '/api/info')).json()) as { repo: string | null; repos: string[]; details: { via: string }[] };
      expect(info.repo).toBeNull();
      expect(info.repos).toEqual([mine.path, theirs.path]);
      expect(info.details.map((d) => d.via)).toEqual(['run', 'session']);

      expect((await post(app, '/api/intent', { prompt: 'revisa meu código', repo: '/etc' })).status).toBe(400);
      const proposal = (await (await post(app, '/api/intent', { prompt: 'revisa meu código', chosen: theirs.id })).json()) as { repo: string };
      expect(proposal.repo).toBe(theirs.path);

      const machine = (await (await call(app, '/api/doctor')).json()) as { repo: string | null; checks: { name: string; detail: string }[] };
      expect(machine.repo).toBeNull();
      expect(machine.checks).toEqual([{ name: 'gitleaks', ok: false, detail: 'não encontrado (undefined)', fix: 'brew install gitleaks' }]);
      expect((await call(app, '/api/doctor?repo=/etc')).status).toBe(400);
      const doctor = (await (await call(app, `/api/doctor?repo=${mine.id}`)).json()) as { repo: string; checks: { name: string; detail: string }[] };
      expect(doctor.repo).toBe(mine.path);
      expect(doctor.checks).toEqual([{ name: 'gitleaks', ok: false, detail: `não encontrado (${mine.path})`, fix: 'brew install gitleaks' }]);
      let calls = 0;
      const counted = appWith({ checks: async () => (calls++, []) });
      await call(counted, '/api/doctor');
      await call(counted, '/api/doctor');
      expect(calls).toBe(1);
      const fresh = (await (await call(counted, '/api/doctor?fresh=1')).json()) as { panel: { port: number; version: string } };
      expect(calls).toBe(2);
      expect(fresh.panel.port).toBe(PORT);
      expect(fresh.panel.version).toMatch(/\S/);
      expect((await call(appWith(), '/api/doctor')).status).toBe(501);
      let stopped = 0;
      const stoppable = appWith({ shutdown: () => void stopped++ });
      expect(await (await call(stoppable, '/runs/0001')).text()).toMatch(/<meta name="orc-version" content="[^"]+">/);
      expect((await post(stoppable, '/api/shutdown', {})).status).toBe(202);
      await new Promise((r) => setTimeout(r, 80));
      expect(stopped).toBe(1);
      expect((await call(stoppable, '/api/shutdown', { method: 'POST', headers: { 'x-orc-token': 'wrong' } })).status).toBe(401);
      expect((await post(appWith(), '/api/shutdown', {})).status).toBe(501);
      expect((await post(app, '/api/project/adopt', { repo: '/etc', mode: 'machine' })).status).toBe(400);
      expect((await post(app, '/api/project/adopt', { repo: theirs.id, mode: 'everyone' })).status).toBe(400);
      expect(((await (await post(app, '/api/project/adopt', { repo: theirs.id, mode: 'machine' })).json()) as { branch: string | null }).branch).toBeNull();
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });

  it('offers the knowledge bases of a known repository and takes the links chosen for a run', async () => {
    const write = (path: string, text: string) => {
      mkdirSync(join(repo, path, '..'), { recursive: true });
      writeFileSync(join(repo, path), text);
    };
    write('.orchestrator/knowledge/doacao/base.yaml', 'id: doacao\ntitle: Regras de doação\nowner: tesouraria\nreviewed_at: 2026-10-01\ndefault: true\ngates: [plan, review]\n');
    write('.orchestrator/knowledge/doacao/r-01.md', '---\nid: R-01\ntitle: Never delete a donation\ntype: rule\nstatus: active\n---\nReverse it.\n');
    write('.orchestrator/knowledge/broken/base.yaml', 'id: broken\n');
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '-A'], { cwd: repo });
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'knowledge'], { cwd: repo });
    const app = appWith();
    const { id, path } = register(repo);

    expect((await app.request(`http://${HOST}/api/knowledge`, { headers: { host: HOST } })).status).toBe(401);
    expect((await call(app, '/api/knowledge?repo=/etc')).status).toBe(400);
    const catalog = (await (await call(app, `/api/knowledge?repo=${id}`)).json()) as {
      repo: string;
      bases: { id: string; default: boolean; gates: string[]; entries: number; tokens: number }[];
      problems: { path: string }[];
    };
    expect(catalog.repo).toBe(path);
    expect(catalog.bases.map((b) => [b.id, b.default, b.gates, b.entries])).toEqual([['doacao', true, ['plan', 'review'], 1]]);
    expect(catalog.problems.map((p) => p.path)).toEqual(['.orchestrator/knowledge/broken/base.yaml']);

    expect((await post(app, '/api/runs', { prompt: 'x', chosen: id, pipeline: 'plan-only', knowledge: [{ base: 'doacao', gate: 'deliver' }] })).status).toBe(400);
    expect((await post(app, '/api/runs', { prompt: 'x', chosen: id, pipeline: 'plan-only', knowledge: [{ base: '../etc', gate: 'plan' }] })).status).toBe(400);
    const refused = await post(app, '/api/runs', { prompt: 'x', chosen: id, pipeline: 'plan-only', knowledge: [{ base: 'broken', gate: 'plan' }] });
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { error: string }).error).toContain('não declarada');
    expect(listRuns(env, 10)).toEqual([]);
  });

  it('names the issue in the proposal and refuses a run for a closed one', async () => {
    let state = 'OPEN';
    env.gh = (_cwd, args) => {
      if (args[0] !== 'issue') throw new Error('unexpected gh call');
      return JSON.stringify({ number: 12, title: 'Cliente da API', url: 'https://github.com/o/r/issues/12', body: '## Critérios de aceite\n- a\n- b\n', state });
    };
    const app = appWith();
    const { id } = register(repo);

    const proposal = (await (await post(app, '/api/intent', { prompt: 'faça a issue 12', chosen: id })).json()) as { ready: boolean; issue: { number: number; criteria: number } };
    expect(proposal).toMatchObject({ ready: true, issue: { number: 12, criteria: 2 } });

    expect((await post(app, '/api/runs', { prompt: 'x', chosen: id, pipeline: 'plan-only', issue: 'abc' })).status).toBe(400);
    state = 'CLOSED';
    const refused = await post(app, '/api/runs', { prompt: 'faça a issue 12', chosen: id, pipeline: 'plan-only', issue: 12 });
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { error: string }).error).toBe('A issue #12 já está fechada.');
    expect(listRuns(env, 10)).toEqual([]);
  });
});

describe('costSummary', () => {
  const run = (over: Partial<Run>): Run =>
    ({
      run_id: '0001',
      pipeline: 'feature@1',
      mode: 'standard',
      status: 'succeeded',
      created_at: '2026-12-01T00:00:00Z',
      gates: {},
      budget: { limit_usd: 2, spent_usd: 0 },
      ...over,
    }) as Run;

  it('sums the month by gate, by model (advisor apart) and by mode', () => {
    const summary = costSummary(
      [
        run({
          budget: { limit_usd: 2, spent_usd: 0.5 },
          gates: {
            plan: { status: 'succeeded', attempts: 1, cost_usd: 0.1, artifacts: [], model: 'opus' },
            execute: { status: 'succeeded', attempts: 1, cost_usd: 0.4, artifacts: [], model: 'haiku', advisor: { model: 'opus', calls: 1, cost_usd: 0.15 } },
          },
        }),
        run({ mode: 'quick', budget: { limit_usd: 2, spent_usd: 0.1 } }),
        run({ created_at: '2026-11-30T00:00:00Z', budget: { limit_usd: 2, spent_usd: 9 } }),
      ],
      new Date('2026-12-10T00:00:00Z'),
    );
    expect(summary.month_usd).toBeCloseTo(0.6);
    expect(summary.runs_this_month).toBe(2);
    expect(summary.by_gate).toEqual({ plan: 0.1, execute: 0.4 });
    expect(summary.by_model.opus).toBeCloseTo(0.25);
    expect(summary.by_model.haiku).toBeCloseTo(0.25);
    expect(summary.by_mode.quick).toEqual({ runs: 1, succeeded: 1, avg_usd: 0.1 });
  });
});
