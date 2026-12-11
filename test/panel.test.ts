import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ensurePanel, knownRepoDetails, knownRepos, panelState, panelUp, recordRepo } from '../src/cli/panel.js';

const realRoot = fileURLToPath(new URL('..', import.meta.url));

describe('known repositories', () => {
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'orc-panel-'));
  });
  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
  });

  it('merges sessions and runs, most recent first, without duplicates or gone repositories', () => {
    recordRepo(home, '/w/a', new Date('2026-12-10T09:00:00Z'));
    recordRepo(home, '/w/b', new Date('2026-12-10T10:00:00Z'));
    recordRepo(home, '/w/a', new Date('2026-12-10T11:00:00Z'));
    const runs = [
      { repo: '/w/c', created_at: '2026-12-10T10:30:00.000Z', run_id: '0002' },
      { repo: '/w/b', created_at: '2026-12-10T08:00:00.000Z', run_id: '0001' },
      { repo: '/w/gone', created_at: '2026-12-10T12:00:00.000Z', run_id: '0003' },
    ];
    expect(knownRepos(home, runs, (path) => path !== '/w/gone')).toEqual(['/w/a', '/w/c', '/w/b']);
    expect(knownRepoDetails(home, runs, () => true).slice(0, 2)).toEqual([
      { path: '/w/gone', name: 'gone', used_at: '2026-12-10T12:00:00.000Z', via: 'run', run_id: '0003' },
      { path: '/w/a', name: 'a', used_at: '2026-12-10T11:00:00.000Z', via: 'session', run_id: null },
    ]);
  });

  it('ignores a damaged list instead of failing', () => {
    writeFileSync(join(home, 'repos.json'), '{not json');
    expect(knownRepos(home, [], () => true)).toEqual([]);
    recordRepo(home, '/w/a', new Date('2026-12-10T09:00:00Z'));
    expect(knownRepos(home, [], () => true)).toEqual(['/w/a']);
  });
});

describe('ensurePanel', () => {
  const wait = async () => {};

  it('leaves a running panel alone, starts one that is down, and reports one that never comes up', async () => {
    const starts: number[] = [];
    const start = (port: number) => void starts.push(port);

    expect(await ensurePanel({ port: 4317, isUp: async () => true, start, wait })).toEqual({ url: 'http://127.0.0.1:4317/', started: false, up: true });
    expect(starts).toEqual([]);

    let checks = 0;
    expect(await ensurePanel({ port: 4317, isUp: async () => ++checks > 2, start, wait })).toMatchObject({ started: true, up: true });
    expect(starts).toEqual([4317]);

    expect(await ensurePanel({ port: 4317, isUp: async () => false, start, wait })).toMatchObject({ started: true, up: false });
  });

  it('replaces a running panel of another build, unless it is driving a run', async () => {
    const wait = async () => {};
    let up = true;
    const starts: number[] = [];
    const start = () => void (starts.push(1), (up = true));
    const base = { port: 4317, isUp: async () => up, start, wait, version: 'new1234' };

    const same = await ensurePanel({ ...base, state: async () => ({ token: 't', version: 'new1234' }), shutdown: async () => true });
    expect(same).toMatchObject({ started: false, up: true });

    const asked: string[] = [];
    const replaced = await ensurePanel({
      ...base,
      state: async () => ({ token: 'tok', version: null }),
      shutdown: async (_port, token) => (asked.push(token), (up = false), true),
    });
    expect(asked).toEqual(['tok']);
    expect(replaced).toMatchObject({ started: true, up: true });
    expect(starts).toHaveLength(1);

    const busy = await ensurePanel({ ...base, state: async () => ({ token: 't', version: 'old0000' }), shutdown: async () => false });
    expect(busy).toMatchObject({ started: false, up: true, outdated: true });
    expect(starts).toHaveLength(1);
  });

  it('reads the token and build of a running panel', async () => {
    const answer = (body: string) => (async () => new Response(body)) as unknown as typeof fetch;
    expect(await panelState(4317, answer('<meta name="orc-token" content="abc"><meta name="orc-version" content="d109932">'))).toEqual({ token: 'abc', version: 'd109932' });
    expect(await panelState(4317, answer('<meta name="orc-token" content="abc">'))).toEqual({ token: 'abc', version: null });
  });

  it('recognizes the panel by its token meta tag, not by any server on the port', async () => {
    const answer = (body: string, status = 200) => (async () => new Response(body, { status })) as unknown as typeof fetch;
    expect(await panelUp(4317, answer('<head><meta name="orc-token" content="x"></head>'))).toBe(true);
    expect(await panelUp(4317, answer('<html>other app</html>'))).toBe(false);
    expect(await panelUp(4317, answer('', 500))).toBe(false);
    expect(await panelUp(4317, (async () => Promise.reject(new Error('ECONNREFUSED'))) as unknown as typeof fetch)).toBe(false);
  });
});

describe('plugin session hook', () => {
  interface Hook {
    STAMP: string;
    buildStamp: (root: string, run?: (cmd: string, args: string[]) => string) => string;
    needsBuild: (root: string, stamp: string) => boolean;
    isHarnessSession: (env: Record<string, string | undefined>) => boolean;
  }
  const load = async () => (await import(pathToFileURL(join(realRoot, 'plugins/orchestrator/hooks/session-start.mjs')).href)) as Hook;
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'orc-hook-'));
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('builds on first use and again when the checkout moved to another commit', async () => {
    const hook = await load();
    expect(hook.needsBuild(root, 'abc')).toBe(true);
    mkdirSync(join(root, 'dist', 'cli'), { recursive: true });
    writeFileSync(join(root, 'dist', 'cli', 'index.js'), '');
    expect(hook.needsBuild(root, 'abc')).toBe(true);
    writeFileSync(join(root, hook.STAMP), 'abc\n');
    expect(hook.needsBuild(root, 'abc')).toBe(false);
    expect(hook.needsBuild(root, 'def')).toBe(true);
  });

  it('stamps with the commit, or the package version outside a git checkout', async () => {
    const hook = await load();
    expect(hook.buildStamp(root, () => 'abc123\n')).toBe('abc123');
    writeFileSync(join(root, 'package.json'), '{"version":"1.2.3"}');
    expect(
      hook.buildStamp(root, () => {
        throw new Error('not a git repository');
      }),
    ).toBe('1.2.3');
  });

  it('stays out of the harness own gate and baseline sessions', async () => {
    const hook = await load();
    expect(hook.isHarnessSession({ ORCHESTRATOR_GATE: '1' })).toBe(true);
    expect(hook.isHarnessSession({ ORCHESTRATOR_BASELINE: '1' })).toBe(true);
    expect(hook.isHarnessSession({})).toBe(false);
  });
});
