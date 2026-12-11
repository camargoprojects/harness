import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { ReviewTarget } from '../config/schemas.js';

export interface GitAuthor {
  name: string;
  email: string;
}

// git is always invoked without a shell; arguments never pass through shell parsing.
export function git(cwd: string, args: string[]): string {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  } catch (error) {
    const stderr = (error as { stderr?: Buffer | string }).stderr?.toString().trim();
    throw new Error(`git ${args.join(' ')} failed${stderr ? `: ${stderr}` : ''}`, { cause: error });
  }
}

export function slugify(text: string, maxLength = 32): string {
  const slug = text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (slug.length <= maxLength) return slug || 'task';
  // Cut at a word boundary so branch names stay readable.
  const cut = slug.slice(0, maxLength + 1);
  const boundary = cut.lastIndexOf('-');
  return (boundary > 0 ? cut.slice(0, boundary) : slug.slice(0, maxLength)) || 'task';
}

export function branchName(runId: string, prompt: string): string {
  return `orc/${runId}-${slugify(prompt)}`;
}

export function worktreePath(orchestratorHome: string, runId: string): string {
  return join(orchestratorHome, 'worktrees', runId);
}

export function createWorktree(repo: string, path: string, branch: string, base: string): void {
  mkdirSync(dirname(path), { recursive: true });
  git(repo, ['worktree', 'add', '-b', branch, path, base]);
}

export function removeWorktree(repo: string, path: string): void {
  if (existsSync(path)) git(repo, ['worktree', 'remove', '--force', path]);
  git(repo, ['worktree', 'prune']);
}

// Commits everything in the worktree. Returns the new sha, or null when there was nothing to commit.
export function commitAll(worktree: string, message: string, author: GitAuthor): string | null {
  git(worktree, ['add', '-A']);
  const staged = git(worktree, ['diff', '--cached', '--name-only']);
  if (!staged) return null;
  git(worktree, ['-c', `user.name=${author.name}`, '-c', `user.email=${author.email}`, 'commit', '-q', '-m', message]);
  return git(worktree, ['rev-parse', 'HEAD']);
}

// The git diff argument for a target. "worktree" diffs the merge-base against the files on disk, so it covers
// the branch's commits and the uncommitted changes together; new files are added separately (untrackedFiles).
function diffRange(worktree: string, base: string, target: ReviewTarget): string {
  return target === 'worktree' ? git(worktree, ['merge-base', base, 'HEAD']) : `${base}...HEAD`;
}

// New files that git does not ignore. Read only: the index is never touched.
export function untrackedFiles(worktree: string): string[] {
  return git(worktree, ['ls-files', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean);
}

export function hasUncommittedChanges(repo: string): boolean {
  return git(repo, ['status', '--porcelain']) !== '';
}

// What a review of this checkout should look at: uncommitted work (new files included) together with the
// branch's commits; otherwise the commits alone; null when there is nothing beyond base.
export function reviewTarget(repo: string, base: string): ReviewTarget | null {
  if (hasUncommittedChanges(repo)) return 'worktree';
  return git(repo, ['rev-list', '--count', `${base}..HEAD`]) === '0' ? null : 'commits';
}

function readNewFile(worktree: string, file: string): { binary: boolean; lines: string[] } {
  const content = readFileSync(join(worktree, file));
  if (content.includes(0)) return { binary: true, lines: [] };
  const text = content.toString('utf8');
  const lines = text.split('\n');
  if (text.endsWith('\n')) lines.pop();
  return { binary: false, lines: text ? lines : [] };
}

// A new file as git would print it with `git diff --no-index /dev/null <file>`.
function newFileDiff(worktree: string, file: string): string {
  const head = [`diff --git a/${file} b/${file}`, 'new file mode 100644'];
  const { binary, lines } = readNewFile(worktree, file);
  if (binary) return [...head, `Binary files /dev/null and b/${file} differ`].join('\n');
  if (!lines.length) return head.join('\n');
  return [...head, '--- /dev/null', `+++ b/${file}`, `@@ -0,0 +1,${lines.length} @@`, ...lines.map((l) => `+${l}`)].join('\n');
}

export function diffAgainstBase(worktree: string, base: string, target: ReviewTarget = 'commits'): string {
  const tracked = git(worktree, ['diff', '--no-color', '--no-ext-diff', diffRange(worktree, base, target)]);
  if (target === 'commits') return tracked;
  return [tracked, ...untrackedFiles(worktree).map((f) => newFileDiff(worktree, f))].filter(Boolean).join('\n');
}

// Files and added+deleted lines of the change against its base (binary files count 0 lines).
export function diffStats(worktree: string, base: string, target: ReviewTarget = 'commits'): { files: string[]; lines: number } {
  const out = git(worktree, ['diff', '--numstat', diffRange(worktree, base, target)]);
  const rows = out ? out.split('\n').map((line) => line.split('\t')) : [];
  const stats = {
    files: rows.map((cols) => cols[2] ?? ''),
    lines: rows.reduce((sum, [added = '0', deleted = '0']) => sum + (Number(added) || 0) + (Number(deleted) || 0), 0),
  };
  if (target === 'commits') return stats;
  for (const file of untrackedFiles(worktree)) {
    stats.files.push(file);
    stats.lines += readNewFile(worktree, file).lines.length;
  }
  return stats;
}

// The run branch against its base, for the panel; read from the repository, so it works after the worktree is gone.
// A diff over `maxBytes` comes back cut, with `truncated` set.
export function branchDiff(repo: string, base: string, branch: string, maxBytes: number): { diff: string; truncated: boolean } {
  try {
    const diff = execFileSync('git', ['diff', '--no-color', '--no-ext-diff', `${base}...${branch}`, '--'], {
      cwd: repo,
      encoding: 'utf8',
      maxBuffer: maxBytes,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { diff, truncated: false };
  } catch (error) {
    const e = error as { code?: string; stdout?: string; stderr?: Buffer | string };
    if (e.code === 'ENOBUFS') return { diff: (e.stdout ?? '').slice(0, maxBytes), truncated: true };
    throw new Error(`git diff failed${e.stderr ? `: ${e.stderr.toString().trim()}` : ''}`, { cause: error });
  }
}

// The uncommitted variant of branchDiff, for review-only runs of the working tree.
export function worktreeDiff(repo: string, base: string, maxBytes: number): { diff: string; truncated: boolean } {
  const diff = diffAgainstBase(repo, base, 'worktree');
  return diff.length > maxBytes ? { diff: diff.slice(0, maxBytes), truncated: true } : { diff, truncated: false };
}

export function changedFiles(worktree: string, base: string, target: ReviewTarget = 'commits'): string[] {
  const out = git(worktree, ['diff', '--name-only', diffRange(worktree, base, target)]);
  const files = out ? out.split('\n') : [];
  return target === 'worktree' ? [...files, ...untrackedFiles(worktree)] : files;
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// One run per repository at a time. The lock file holds the owner's pid; a dead owner's lock is reclaimed.
export class RepoLock {
  private constructor(private readonly path: string) {}

  static lockPath(orchestratorHome: string, repo: string): string {
    const id = createHash('sha256').update(resolve(repo)).digest('hex').slice(0, 16);
    return join(orchestratorHome, 'locks', `${id}.lock`);
  }

  static acquire(orchestratorHome: string, repo: string, runId: string): RepoLock {
    const path = RepoLock.lockPath(orchestratorHome, repo);
    mkdirSync(dirname(path), { recursive: true });
    const content = JSON.stringify({ pid: process.pid, run_id: runId });
    try {
      writeFileSync(path, content, { flag: 'wx' });
    } catch {
      const owner = JSON.parse(readFileSync(path, 'utf8')) as { pid: number; run_id: string };
      if (isAlive(owner.pid) && owner.pid !== process.pid) {
        throw new Error(`Repository ${repo} is busy with run ${owner.run_id} (pid ${owner.pid})`);
      }
      writeFileSync(path, content);
    }
    return new RepoLock(path);
  }

  release(): void {
    if (existsSync(this.path)) unlinkSync(this.path);
  }
}
