import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRun, listRuns, type Env } from '../src/cli/commands.js';
import { ASK_REPO } from '../src/cli/intent.js';
import { buildProgram } from '../src/cli/program.js';
import { ConfigSchema } from '../src/config/config.js';
import { addRepo, byRecentUse, resolveRepo, setAliases } from '../src/config/repos.js';
import type { RepoEntry } from '../src/config/schemas.js';
import { RunStore } from '../src/maestro/run-store.js';
import { createApp } from '../src/server/app.js';
import { makeRepo } from './helpers/git-repo.js';

const realRoot = fileURLToPath(new URL('..', import.meta.url));
const PORT = 4319;
const TOKEN = 'c'.repeat(32);
const HOST = `127.0.0.1:${PORT}`;

const entry = (id: string, over: Partial<RepoEntry> = {}): RepoEntry => ({
  id,
  name: id,
  aliases: [],
  path: `/w/${id}`,
  remote: `github.com/camargo/${id}`,
  added_at: '2026-12-01T00:00:00.000Z',
  ...over,
});
const harness = entry('harness');
const node = entry('diaconia-node', { aliases: ['api da diaconia'] });
const angular = entry('diaconia-angular', { aliases: ['angular'] });
const loja = entry('loja', { remote: null });
const repos = [harness, node, angular, loja];
const pick = ({ id, name, path, remote }: RepoEntry) => ({ id, name, path, remote });

describe('resolveRepo: the repository only with evidence that code checks', () => {
  it('asks with up to 3 options, in the given order, when nothing in the request shows the repository', () => {
    expect(resolveRepo('mude o endpoint', repos)).toEqual({ status: 'ask', options: [harness, node, angular] });
    expect(resolveRepo('mude o endpoint', [loja])).toEqual({ status: 'ask', options: [loja] });
    expect(resolveRepo('mude o endpoint', [])).toEqual({ status: 'ask', options: [] });
  });

  it.each([
    ['mude o endpoint no repo da diaconia node', node, 'diaconia-node'],
    ['Corrige o login no Diaconia_Node!', node, 'diaconia-node'],
    ['o cadastro do Angular está lento', angular, 'angular'],
    ['ajuste a API da Diaconia', node, 'api da diaconia'],
    ['qual a próxima issue do harness?', harness, 'harness'],
  ])('name: "%s"', (request, repo, text) => {
    expect(resolveRepo(request, repos)).toEqual({ status: 'resolved', repo, evidence: { kind: 'name', text } });
  });

  it('offers only the repositories that share a word with the request when it could mean more than one', () => {
    expect(resolveRepo('mude o cadastro da diaconia', repos)).toEqual({ status: 'ask', options: [node, angular] });
    expect(resolveRepo('copie o modelo do harness para a loja', repos)).toEqual({ status: 'ask', options: [harness, loja] });
  });

  it('path: an absolute path equal to a repository or inside it, the deepest repository first', () => {
    const inner = entry('lib', { path: '/w/harness/vendor/lib' });
    expect(resolveRepo('olha /w/diaconia-node/src/app.ts, está quebrado', repos)).toEqual({
      status: 'resolved',
      repo: node,
      evidence: { kind: 'path', text: '/w/diaconia-node/src/app.ts' },
    });
    expect(resolveRepo('teste em "/w/harness/vendor/lib/x.ts"', [...repos, inner])).toMatchObject({ status: 'resolved', repo: inner });
    expect(resolveRepo('mude /w/loja/', repos)).toMatchObject({ status: 'resolved', repo: loja, evidence: { text: '/w/loja' } });
    expect(resolveRepo('o arquivo /etc/hosts', repos)).toMatchObject({ status: 'ask' });
    expect(resolveRepo('veja /w/diaconia-node-old/x', repos)).toMatchObject({ status: 'ask' });
  });

  it('remote: a GitHub link or owner/name equal to the remote, in any case', () => {
    expect(resolveRepo('revise https://github.com/camargo/diaconia-angular/pull/3', repos)).toEqual({
      status: 'resolved',
      repo: angular,
      evidence: { kind: 'remote', text: 'https://github.com/camargo/diaconia-angular/pull/3' },
    });
    expect(resolveRepo('faça a issue 12 de Camargo/Harness', repos)).toEqual({ status: 'resolved', repo: harness, evidence: { kind: 'remote', text: 'Camargo/Harness' } });
    expect(resolveRepo('clone git@github.com:camargo/diaconia-node.git', repos)).toMatchObject({ status: 'resolved', repo: node, evidence: { kind: 'remote' } });
    // Same name, another owner: not the registered repository.
    expect(resolveRepo('veja https://github.com/outra/diaconia-node', repos)).toMatchObject({ status: 'ask' });
  });

  it('follow_up: the run the request continues, when its repository is registered', () => {
    expect(resolveRepo('agora corrija o teste', repos, { followUp: { run_id: '0007', repo: '/w/loja' } })).toEqual({
      status: 'resolved',
      repo: loja,
      evidence: { kind: 'follow_up', text: '0007' },
    });
    expect(resolveRepo('agora corrija o teste', repos, { followUp: { run_id: '0008', repo: '/elsewhere' } })).toMatchObject({ status: 'ask' });
  });

  it("chosen: the developer's pick wins over the words; an unknown id is refused", () => {
    expect(resolveRepo('mude o harness', repos, { chosen: 'loja' })).toEqual({ status: 'resolved', repo: loja, evidence: { kind: 'chosen', text: 'loja' } });
    expect(() => resolveRepo('x', repos, { chosen: 'nope' })).toThrow(/Nenhum repositório registrado com o id nope/);
  });
});

describe('byRecentUse', () => {
  it('orders by the latest run newer than the registration, else by the registration', () => {
    const runs = [
      { repo: '/w/loja', created_at: '2026-12-05T00:00:00.000Z', run_id: '0002' },
      { repo: '/w/loja', created_at: '2026-12-03T00:00:00.000Z', run_id: '0001' },
      { repo: '/w/harness', created_at: '2026-11-01T00:00:00.000Z', run_id: '0000' },
    ];
    const order = byRecentUse([harness, node, { ...angular, added_at: '2026-12-04T00:00:00.000Z' }, loja], runs);
    expect(order.map((use) => [use.repo.id, use.run_id])).toEqual([
      ['loja', '0002'],
      ['diaconia-angular', null],
      ['harness', null],
      ['diaconia-node', null],
    ]);
  });
});

describe('the repository of a request in orc ask, orc repos resolve and the panel', () => {
  let home: string;
  let output: string[] = [];
  const dirs: string[] = [];
  const env = (): Env => ({
    home,
    harnessRoot: realRoot,
    config: ConfigSchema.parse({ notifications: false }),
    store: new RunStore(join(home, 'runs')),
    claude: async () => {
      throw new Error('no Claude in these tests');
    },
    print: (text: string) => void output.push(text),
    now: () => new Date('2026-12-12T10:00:00Z'),
  });
  const registered = (name: string): RepoEntry => {
    const repo = makeRepo({ 'package.json': '{}', 'README.md': '# app\n' });
    dirs.push(repo);
    execFileSync('git', ['remote', 'add', 'origin', `git@github.com:camargo/${name}.git`], { cwd: repo });
    return addRepo(home, repo, new Date('2026-12-10T10:00:00Z')).repo;
  };
  const orc = async (...args: string[]): Promise<string> => {
    output = [];
    const e = env();
    await buildProgram({ run: () => Promise.resolve({ ok: true, stdout: '' }), nodeVersion: '24.0.0', print: e.print, env: () => e })
      .exitOverride()
      .parseAsync(['node', 'orc', ...args]);
    return output.join('\n');
  };

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'orc-resolve-'));
  });
  afterEach(() => {
    for (const dir of [home, ...dirs.splice(0)]) rmSync(dir, { recursive: true, force: true });
  });

  it('orc ask without evidence answers the question with the options and creates nothing; --repo alone is not evidence', async () => {
    const back = registered('diaconia-node');
    const front = registered('diaconia-angular');
    expect(JSON.parse(await orc('ask', 'mude o endpoint de cadastro', '--json'))).toEqual({
      ready: false,
      needs: 'repo',
      summary: ASK_REPO,
      options: [pick(back), pick(front)],
    });
    const suggested = JSON.parse(await orc('ask', 'mude o endpoint de cadastro', '--repo', front.id, '--json')) as { needs: string; options: { id: string }[] };
    expect(suggested.needs).toBe('repo');
    expect(suggested.options.map((o) => o.id)).toEqual([front.id, back.id]);
    expect(await orc('ask', 'mude o endpoint de cadastro')).toBe([ASK_REPO, `- ${back.id} (${back.path})`, `- ${front.id} (${front.path})`].join('\n'));
    await expect(orc('ask', 'mude o endpoint', '--repo', 'nope')).rejects.toThrow(/Nenhum repositório registrado com o id nope/);
    expect(listRuns(env(), 10)).toEqual([]);
  });

  it('orc ask resolves by name or takes --chosen, and the proposal carries the evidence', async () => {
    const back = registered('diaconia-node');
    registered('diaconia-angular');
    expect(JSON.parse(await orc('ask', 'mude o endpoint no repo da diaconia node', '--json'))).toMatchObject({
      ready: true,
      repo: back.path,
      repo_id: back.id,
      repo_evidence: { kind: 'name', text: 'diaconia-node' },
    });
    expect(JSON.parse(await orc('ask', 'mude o endpoint', '--repo', back.id, '--chosen', back.id, '--json'))).toMatchObject({
      ready: true,
      repo_id: back.id,
      repo_evidence: { kind: 'chosen', text: back.id },
    });
  });

  it('orc repos resolve prints the repository with its evidence, or the question even with one repository', async () => {
    const back = registered('diaconia-node');
    expect(JSON.parse(await orc('repos', 'resolve', 'revise github.com/camargo/diaconia-node', '--json'))).toEqual({
      ready: true,
      repo: back,
      evidence: { kind: 'remote', text: 'github.com/camargo/diaconia-node' },
    });
    expect(await orc('repos', 'resolve', 'mude o diaconia-node')).toBe(`${back.id} (${back.path}), pela evidência name: diaconia-node`);
    expect(JSON.parse(await orc('repos', 'resolve', 'mude o endpoint', '--json'))).toMatchObject({ ready: false, needs: 'repo', options: [{ id: back.id }] });
    await expect(orc('repos', 'resolve', 'agora corrija', '--follow-up', '9999')).rejects.toThrow('O run 9999 não existe.');
  });

  it('a request that continues a run goes to the repository of that run, by its real path', async () => {
    const back = registered('diaconia-node');
    registered('diaconia-angular');
    // The run was created with the path as typed; the registry keeps the real one.
    const run = createRun(env(), { prompt: 'x', repo: dirs[0]!, pipeline: 'plan-only' });
    expect(JSON.parse(await orc('repos', 'resolve', 'agora corrija o teste', '--follow-up', run.run_id, '--json'))).toMatchObject({
      ready: true,
      repo: { id: back.id },
      evidence: { kind: 'follow_up', text: run.run_id },
    });
  });

  it('the run records the evidence of its repository', () => {
    const back = registered('diaconia-node');
    const run = createRun(env(), { prompt: 'x', repo: back.path, pipeline: 'plan-only', repo_evidence: { kind: 'name', text: 'diaconia node' } });
    expect(env().store.load(run.run_id).repo_evidence).toEqual({ kind: 'name', text: 'diaconia node' });
  });

  it('the panel asks when nothing shows the repository, takes aliases and records the evidence of each run', async () => {
    const back = registered('diaconia-node');
    const front = registered('diaconia-angular');
    setAliases(home, front.id, ['angular']);
    const started: string[] = [];
    const app = createApp({ env: env(), port: PORT, token: TOKEN, driveFn: async (e, runId) => (started.push(runId), e.store.load(runId)) });
    const call = (path: string, init: RequestInit = {}) =>
      app.request(`http://${HOST}${path}`, { ...init, headers: { host: HOST, 'x-orc-token': TOKEN, 'content-type': 'application/json' } });
    const post = (path: string, body: unknown) => call(path, { method: 'POST', body: JSON.stringify(body) });

    expect(await (await post('/api/intent', { prompt: 'mude o cadastro da diaconia' })).json()).toEqual({
      ready: false,
      needs: 'repo',
      summary: ASK_REPO,
      options: [pick(back), pick(front)],
    });
    expect(await (await post('/api/intent', { prompt: 'mude o endpoint', repo: front.id })).json()).toMatchObject({ needs: 'repo', options: [{ id: front.id }, { id: back.id }] });
    expect((await post('/api/intent', { prompt: 'mude o endpoint', chosen: 'nope' })).status).toBe(400);
    expect((await post('/api/intent', { prompt: 'mude o endpoint', chosen: '../etc' })).status).toBe(400);
    expect((await post('/api/intent', { prompt: 'mude o endpoint', follow_up: '../0001' })).status).toBe(400);

    expect(await (await post('/api/intent', { prompt: 'o cadastro do angular', pipeline: 'plan-only' })).json()).toMatchObject({
      ready: true,
      repo: front.path,
      repo_id: front.id,
      repo_evidence: { kind: 'name', text: 'angular' },
    });
    const created = await post('/api/runs', { prompt: 'o cadastro do angular', pipeline: 'plan-only' });
    expect(created.status).toBe(202);
    expect(env().store.load(started[0]!)).toMatchObject({ repo: front.path, repo_evidence: { kind: 'name', text: 'angular' } });

    const earlier = createRun(env(), { prompt: 'x', repo: back.path, pipeline: 'plan-only' });
    const followed = await post('/api/runs', { prompt: 'agora corrija o teste', pipeline: 'plan-only', follow_up: earlier.run_id });
    expect(followed.status).toBe(202);
    expect(env().store.load(started[1]!)).toMatchObject({ repo: back.path, repo_evidence: { kind: 'follow_up', text: earlier.run_id } });

    expect((await call('/api/knowledge')).status).toBe(400);
    expect((await call(`/api/knowledge?repo=${back.id}`)).status).toBe(200);
  });
});
