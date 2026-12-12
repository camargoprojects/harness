import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Env } from '../src/cli/commands.js';
import { buildProgram } from '../src/cli/program.js';
import { ConfigSchema, projectsDir } from '../src/config/config.js';
import { addRepo, addRepoFromUrl, loadRepos, normalizeRemote, removeRepo, REPOS_FILE, setAliases } from '../src/config/repos.js';
import { RunStore } from '../src/maestro/run-store.js';
import { createApp } from '../src/server/app.js';
import { makeRepo } from './helpers/git-repo.js';

const realRoot = fileURLToPath(new URL('..', import.meta.url));
const NOW = new Date('2026-12-12T10:00:00Z');
const PORT = 4318;
const TOKEN = 'b'.repeat(32);
const HOST = `127.0.0.1:${PORT}`;

describe('normalizeRemote', () => {
  it.each([
    ['git@github.com:camargo/diaconia-node.git', 'github.com/camargo/diaconia-node'],
    ['https://github.com/camargo/diaconia-node', 'github.com/camargo/diaconia-node'],
    ['https://github.com/camargo/diaconia-node.git', 'github.com/camargo/diaconia-node'],
    ['https://x-access-token:secret@github.com/camargo/app.git', 'github.com/camargo/app'],
    ['ssh://git@github.com/camargo/app.git', 'github.com/camargo/app'],
    ['https://gitlab.com/camargo/app.git', null],
    ['/tmp/some/local/repo', null],
  ])('%s -> %s', (url, expected) => {
    expect(normalizeRemote(url)).toBe(expected);
  });
});

describe('repository registry', () => {
  let home: string;
  const dirs: string[] = [];
  const repoWithRemote = (url: string) => {
    const repo = makeRepo();
    dirs.push(repo);
    execFileSync('git', ['remote', 'add', 'origin', url], { cwd: repo });
    return repo;
  };
  const env = (): Env => ({
    home,
    harnessRoot: realRoot,
    config: ConfigSchema.parse({ notifications: false }),
    store: new RunStore(join(home, 'runs')),
    claude: async () => {
      throw new Error('no Claude in registry tests');
    },
    print: () => {},
    now: () => NOW,
  });

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'orc-repos-'));
  });
  afterEach(() => {
    for (const dir of [home, ...dirs.splice(0)]) rmSync(dir, { recursive: true, force: true });
  });

  it('registers a repository with its GitHub remote normalized, by its real top folder', () => {
    const repo = repoWithRemote('git@github.com:camargo/diaconia-node.git');
    mkdirSync(join(repo, 'src'));
    const { repo: entry, added } = addRepo(home, join(repo, 'src'), NOW);
    expect(added).toBe(true);
    expect(entry).toEqual({
      id: 'diaconia-node',
      name: 'diaconia-node',
      aliases: [],
      path: realpathSync(repo),
      remote: 'github.com/camargo/diaconia-node',
      added_at: NOW.toISOString(),
    });
    expect(loadRepos(home)).toEqual([entry]);
    expect(addRepo(home, repo, new Date('2026-12-13T10:00:00Z'))).toEqual({ repo: entry, added: false });
  });

  it('refuses a path that is not a git repository and writes nothing', () => {
    const plain = mkdtempSync(join(tmpdir(), 'orc-plain-'));
    dirs.push(plain);
    expect(() => addRepo(home, plain, NOW)).toThrow(/não é um repositório git/);
    expect(() => addRepo(home, join(plain, 'missing'), NOW)).toThrow(/não existe/);
    expect(existsSync(join(home, REPOS_FILE))).toBe(false);
  });

  it('keeps ids unique and names a repository without remote after its folder', () => {
    const first = addRepo(home, repoWithRemote('https://github.com/one/app.git'), NOW).repo;
    const second = addRepo(home, repoWithRemote('https://github.com/two/app'), NOW).repo;
    const local = makeRepo();
    dirs.push(local);
    const third = addRepo(home, local, NOW).repo;
    expect([first.id, second.id]).toEqual(['app', 'app-2']);
    expect(third).toMatchObject({ remote: null, name: realpathSync(local).split('/').pop() });
  });

  it('sets aliases and removes an entry, keeping the files; an unknown id is refused', () => {
    const repo = repoWithRemote('git@github.com:camargo/diaconia-angular.git');
    const { repo: entry } = addRepo(home, repo, NOW);
    expect(setAliases(home, entry.id, [' angular ', 'front', 'angular']).aliases).toEqual(['angular', 'front']);
    expect(() => setAliases(home, 'nope', ['x'])).toThrow(/Nenhum repositório registrado com o id nope/);
    expect(removeRepo(home, entry.id).id).toBe('diaconia-angular');
    expect(loadRepos(home)).toEqual([]);
    expect(existsSync(join(repo, 'README.md'))).toBe(true);
  });

  it('the first read without repos.yaml imports the sessions and runs the panel knew, without aliases', () => {
    const sessionRepo = repoWithRemote('git@github.com:camargo/session-repo.git');
    const runRepo = repoWithRemote('git@github.com:camargo/run-repo.git');
    writeFileSync(
      join(home, 'repos.json'),
      JSON.stringify([
        { path: sessionRepo, used_at: '2026-12-10T09:00:00.000Z' },
        { path: '/gone/repo', used_at: '2026-12-11T09:00:00.000Z' },
      ]),
    );
    mkdirSync(join(home, 'runs', '0001'), { recursive: true });
    writeFileSync(join(home, 'runs', '0001', 'run.json'), JSON.stringify({ repo: runRepo, created_at: '2026-12-10T10:00:00.000Z' }));

    const imported = loadRepos(home);
    expect(imported.map((r) => [r.id, r.path, r.aliases])).toEqual([
      ['run-repo', realpathSync(runRepo), []],
      ['session-repo', realpathSync(sessionRepo), []],
    ]);
    expect(readFileSync(join(home, REPOS_FILE), 'utf8')).toContain('run-repo');
    expect(loadRepos(home)).toEqual(imported);
  });

  it('orc repos add, alias and list --json work on the registry, with messages in pt-BR', async () => {
    const repo = repoWithRemote('git@github.com:camargo/diaconia-node.git');
    const output: string[] = [];
    const e = { ...env(), print: (text: string) => output.push(text) };
    const orc = (...args: string[]) =>
      buildProgram({ run: () => Promise.resolve({ ok: true, stdout: '' }), nodeVersion: '24.0.0', print: e.print, env: () => e }).parseAsync(['node', 'orc', ...args]);

    await orc('repos', 'add', repo);
    await orc('repos', 'alias', 'diaconia-node', 'diaconia node', 'back');
    output.length = 0;
    await orc('repos', 'list', '--json');
    expect(JSON.parse(output.join('\n'))).toEqual([expect.objectContaining({ id: 'diaconia-node', aliases: ['diaconia node', 'back'] })]);
    await expect(orc('repos', 'add', join(repo, 'missing'))).rejects.toThrow(/não existe/);
  });

  it('GET /api/repos returns the registry; POST /api/repos registers a git repository and refuses anything else', async () => {
    const repo = repoWithRemote('git@github.com:camargo/diaconia-node.git');
    const app = createApp({ env: env(), port: PORT, token: TOKEN });
    const call = (path: string, init: RequestInit = {}) =>
      app.request(`http://${HOST}${path}`, { ...init, headers: { host: HOST, 'x-orc-token': TOKEN, origin: `http://${HOST}`, 'content-type': 'application/json' } });
    const post = (body: unknown) => call('/api/repos', { method: 'POST', body: JSON.stringify(body) });

    expect(await (await call('/api/repos')).json()).toEqual([]);
    const created = await post({ path: repo });
    expect(created.status).toBe(201);
    expect(await created.json()).toMatchObject({ id: 'diaconia-node', path: realpathSync(repo) });
    expect((await post({ path: repo })).status).toBe(200);
    expect(((await (await call('/api/repos')).json()) as { id: string }[]).map((r) => r.id)).toEqual(['diaconia-node']);

    expect((await post({ path: 'relative/path' })).status).toBe(400);
    const missing = await post({ path: '/no/such/folder' });
    expect(missing.status).toBe(400);
    expect(((await missing.json()) as { error: string }).error).toMatch(/não existe/);
    expect((await post({ path: repo, extra: true })).status).toBe(400);
  });
});

describe('repository from a GitHub link (#44)', () => {
  let home: string;
  let projects: string;
  let origin: string;
  let calls: string[][];
  // Clones the local origin as gh would clone github.com/<owner>/<name>.
  const fakeGh = (cwd: string, args: string[]) => {
    calls.push([cwd, ...args]);
    const [, , slug, target] = args;
    execFileSync('git', ['clone', '-q', origin, target!], { stdio: 'ignore' });
    execFileSync('git', ['remote', 'set-url', 'origin', `https://github.com/${slug}.git`], { cwd: target });
    return '';
  };
  const fromUrl = (url: string, gh: (cwd: string, args: string[]) => string = fakeGh) => addRepoFromUrl(home, url, NOW, { projectsDir: projects, gh });

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'orc-link-home-'));
    projects = join(mkdtempSync(join(tmpdir(), 'orc-link-projects-')), 'projetos');
    origin = makeRepo({ 'package.json': '{}' });
    calls = [];
  });
  afterEach(() => {
    for (const dir of [home, join(projects, '..'), origin]) rmSync(dir, { recursive: true, force: true });
  });

  it('clones a new repository into projects_dir/<name> with gh and registers it; the same link again clones nothing', () => {
    const first = fromUrl('https://github.com/camargo/diaconia-node.git');
    const target = join(projects, 'diaconia-node');
    expect(calls).toEqual([[projects, 'repo', 'clone', 'camargo/diaconia-node', target]]);
    expect(first).toMatchObject({ added: true, cloned: true, repo: { id: 'diaconia-node', path: realpathSync(target), remote: 'github.com/camargo/diaconia-node' } });
    expect(fromUrl('git@github.com:Camargo/diaconia-node.git')).toEqual({ repo: first.repo, added: false, cloned: false });
    expect(calls).toHaveLength(1);
  });

  it('only registers a folder that is already a clone of the same remote', () => {
    const target = join(projects, 'loja');
    mkdirSync(projects, { recursive: true });
    execFileSync('git', ['clone', '-q', origin, target], { stdio: 'ignore' });
    execFileSync('git', ['remote', 'set-url', 'origin', 'git@github.com:camargo/loja.git'], { cwd: target });
    expect(fromUrl('https://github.com/camargo/loja')).toMatchObject({ added: true, cloned: false, repo: { path: realpathSync(target) } });
    expect(calls).toEqual([]);
  });

  it('refuses a folder taken by something else and deletes nothing', () => {
    mkdirSync(join(projects, 'app'), { recursive: true });
    writeFileSync(join(projects, 'app', 'keep.txt'), 'mine');
    expect(() => fromUrl('https://github.com/camargo/app')).toThrow(`A pasta ${join(projects, 'app')} já existe e não é um clone de github.com/camargo/app.`);
    const other = join(projects, 'site');
    execFileSync('git', ['clone', '-q', origin, other], { stdio: 'ignore' });
    expect(() => fromUrl('https://github.com/camargo/site')).toThrow(/não é um clone de github.com\/camargo\/site/);
    expect(readFileSync(join(projects, 'app', 'keep.txt'), 'utf8')).toBe('mine');
    expect(existsSync(join(other, 'package.json'))).toBe(true);
    expect(calls).toEqual([]);
    expect(loadRepos(home)).toEqual([]);
  });

  it('takes only GitHub links and says how to get gh when it is missing', () => {
    for (const url of ['https://gitlab.com/camargo/app', 'https://github.com/camargo', 'https://github.com/camargo/..']) {
      expect(() => fromUrl(url)).toThrow('Use o link do repositório no GitHub');
    }
    const missing = () => {
      throw new Error('spawnSync gh ENOENT');
    };
    expect(() => fromUrl('https://github.com/camargo/app', missing)).toThrow('Para clonar pelo link, instale o GitHub CLI (`gh`) e faça `gh auth login`.');
    expect(loadRepos(home)).toEqual([]);
  });

  it('clones next to the harness unless config.yaml names projects_dir, which must be absolute', () => {
    expect(projectsDir(ConfigSchema.parse({}), '/w/harness')).toBe('/w');
    expect(projectsDir(ConfigSchema.parse({ projects_dir: '/srv/code' }), '/w/harness')).toBe('/srv/code');
    expect(() => ConfigSchema.parse({ projects_dir: 'code' })).toThrow(/absolute/);
  });

  it('orc repos add <link> and POST /api/repos { url } clone and register', async () => {
    const output: string[] = [];
    const e: Env = {
      home,
      harnessRoot: realRoot,
      config: ConfigSchema.parse({ notifications: false, projects_dir: projects }),
      store: new RunStore(join(home, 'runs')),
      claude: async () => {
        throw new Error('no Claude in registry tests');
      },
      gh: fakeGh,
      print: (text: string) => void output.push(text),
      now: () => NOW,
    };
    await buildProgram({ run: () => Promise.resolve({ ok: true, stdout: '' }), nodeVersion: '24.0.0', print: e.print, env: () => e }).parseAsync([
      'node',
      'orc',
      'repos',
      'add',
      'https://github.com/camargo/diaconia-node',
    ]);
    expect(output).toEqual([`Repositório clonado e registrado: diaconia-node (${realpathSync(join(projects, 'diaconia-node'))})`]);

    const app = createApp({ env: e, port: PORT, token: TOKEN });
    const post = (body: unknown) =>
      app.request(`http://${HOST}/api/repos`, { method: 'POST', body: JSON.stringify(body), headers: { host: HOST, 'x-orc-token': TOKEN, 'content-type': 'application/json' } });
    const created = await post({ url: 'https://github.com/camargo/loja' });
    expect(created.status).toBe(201);
    expect(await created.json()).toMatchObject({ id: 'loja', remote: 'github.com/camargo/loja' });
    expect((await post({ url: 'git@github.com:camargo/loja.git' })).status).toBe(200);
    expect((await post({ url: 'https://github.com/camargo/loja', path: '/tmp' })).status).toBe(400);
    const refused = await post({ url: 'https://gitlab.com/camargo/loja' });
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { error: string }).error).toContain('Use o link do repositório no GitHub');
    expect(calls.map((call) => call[3])).toEqual(['camargo/diaconia-node', 'camargo/loja']);
  });
});
