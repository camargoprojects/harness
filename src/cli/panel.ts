import { fork } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import type { Run } from '../config/schemas.js';

const MAX_RECENT = 20;

interface RecentRepo {
  path: string;
  used_at: string;
}

function recentFile(home: string): string {
  return join(home, 'repos.json');
}

function readRecent(home: string): RecentRepo[] {
  const file = recentFile(home);
  if (!existsSync(file)) return [];
  try {
    const data: unknown = JSON.parse(readFileSync(file, 'utf8'));
    return Array.isArray(data) ? data.filter((r): r is RecentRepo => typeof r?.path === 'string' && typeof r?.used_at === 'string') : [];
  } catch {
    return [];
  }
}

export function isGitRepo(path: string): boolean {
  return existsSync(join(path, '.git'));
}

// Repositories the developer opened Claude Code in, so the always-on panel can offer them.
export function recordRepo(home: string, repo: string, now: Date): void {
  const path = resolve(repo);
  const rest = readRecent(home).filter((r) => r.path !== path);
  mkdirSync(home, { recursive: true });
  writeFileSync(recentFile(home), `${JSON.stringify([{ path, used_at: now.toISOString() }, ...rest].slice(0, MAX_RECENT), null, 2)}\n`);
}

export interface KnownRepo {
  path: string;
  name: string;
  used_at: string;
  // Where it was last seen: a Claude Code session opened in it, or a run.
  via: 'session' | 'run';
  run_id: string | null;
}

// Recent sessions and runs together, most recent first; gone repositories are left out.
export function knownRepoDetails(
  home: string,
  runs: Pick<Run, 'repo' | 'created_at' | 'run_id'>[],
  exists: (path: string) => boolean = isGitRepo,
): KnownRepo[] {
  const latest = new Map<string, KnownRepo>();
  const seen = (repo: KnownRepo) => {
    const current = latest.get(repo.path);
    if (!current || current.used_at < repo.used_at) latest.set(repo.path, repo);
  };
  for (const { path, used_at } of readRecent(home)) seen({ path, name: basename(path), used_at, via: 'session', run_id: null });
  for (const run of runs) seen({ path: run.repo, name: basename(run.repo), used_at: run.created_at, via: 'run', run_id: run.run_id });
  return [...latest.values()].sort((a, b) => b.used_at.localeCompare(a.used_at)).filter((r) => exists(r.path));
}

export function knownRepos(home: string, runs: Pick<Run, 'repo' | 'created_at' | 'run_id'>[], exists: (path: string) => boolean = isGitRepo): string[] {
  return knownRepoDetails(home, runs, exists).map((r) => r.path);
}

export function panelUrl(port: number): string {
  return `http://127.0.0.1:${port}/`;
}

// The commit the harness was built from (the plugin hook stamps it), else the package version.
export function harnessVersion(root: string): string {
  const stamp = join(root, 'dist', '.build-stamp');
  if (existsSync(stamp)) return readFileSync(stamp, 'utf8').trim().slice(0, 7);
  return (JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string }).version;
}

export interface PanelState {
  token: string;
  // Missing in servers from before the version meta tag: treated as outdated.
  version: string | null;
}

// Our server answers every page with the panel, which carries the session token (and its build) in meta tags.
export async function panelState(port: number, fetchFn: typeof fetch = fetch): Promise<PanelState | null> {
  try {
    const response = await fetchFn(panelUrl(port), { signal: AbortSignal.timeout(1_000) });
    if (!response.ok) return null;
    const html = await response.text();
    const token = /<meta name="orc-token" content="([^"]*)">/.exec(html)?.[1];
    if (token === undefined) return null;
    return { token, version: /<meta name="orc-version" content="([^"]*)">/.exec(html)?.[1] ?? null };
  } catch {
    return null;
  }
}

export async function panelUp(port: number, fetchFn: typeof fetch = fetch): Promise<boolean> {
  return (await panelState(port, fetchFn)) !== null;
}

// True when the server agreed to stop (it refuses while it drives a run).
export async function requestShutdown(port: number, token: string, fetchFn: typeof fetch = fetch): Promise<boolean> {
  try {
    const origin = panelUrl(port).slice(0, -1);
    const response = await fetchFn(`${origin}/api/shutdown`, { method: 'POST', headers: { 'x-orc-token': token, origin, 'content-type': 'application/json' }, body: '{}' });
    return response.status === 202;
  } catch {
    return false;
  }
}

// Starts `orc serve` detached from the caller (the session-start hook exits right after).
export function startDetachedServer(cli: string, port: number, logFile: string): void {
  const out = openSync(logFile, 'a');
  const child = fork(cli, ['serve', '--port', String(port)], { detached: true, stdio: ['ignore', out, out, 'ipc'], cwd: '/' });
  child.disconnect();
  child.unref();
}

export interface EnsurePanelDeps {
  port: number;
  isUp: (port: number) => Promise<boolean>;
  start: (port: number) => void;
  wait: (ms: number) => Promise<void>;
  // With these, a running server of another build is replaced (when it is not driving a run).
  version?: string;
  state?: (port: number) => Promise<PanelState | null>;
  shutdown?: (port: number, token: string) => Promise<boolean>;
}

export interface EnsuredPanel {
  url: string;
  started: boolean;
  up: boolean;
  // A server of an older build kept running because it is driving a run.
  outdated?: boolean;
}

export async function ensurePanel(deps: EnsurePanelDeps): Promise<EnsuredPanel> {
  const url = panelUrl(deps.port);
  const running = deps.state ? await deps.state(deps.port) : (await deps.isUp(deps.port)) ? { token: '', version: deps.version ?? null } : null;
  if (running && (!deps.version || running.version === deps.version)) return { url, started: false, up: true };
  if (running) {
    if (!deps.shutdown || !(await deps.shutdown(deps.port, running.token))) return { url, started: false, up: true, outdated: true };
    for (let i = 0; i < 20 && (await deps.isUp(deps.port)); i++) await deps.wait(250);
  }
  deps.start(deps.port);
  for (let i = 0; i < 20; i++) {
    await deps.wait(250);
    if (await deps.isUp(deps.port)) return { url, started: true, up: true };
  }
  return { url, started: true, up: false };
}
