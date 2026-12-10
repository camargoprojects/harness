import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  RepoLock,
  branchName,
  changedFiles,
  commitAll,
  createWorktree,
  diffAgainstBase,
  diffStats,
  git,
  removeWorktree,
  slugify,
  worktreePath,
} from '../src/maestro/workspace.js';
import { makeRepo, testAuthor } from './helpers/git-repo.js';

describe('naming', () => {
  it('slugifies prompts, including accents', () => {
    expect(slugify('Adicionar endpoint /health com validação!')).toBe('adicionar-endpoint-health-com');
    expect(slugify('!!!')).toBe('task');
    expect(branchName('0042', 'Add GET /health')).toBe('orc/0042-add-get-health');
  });
});

describe('worktree lifecycle', () => {
  let repo: string;
  let home: string;

  beforeEach(() => {
    repo = makeRepo();
    home = mkdtempSync(join(tmpdir(), 'orc-home-'));
  });

  afterEach(() => {
    rmSync(repo, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  });

  it('creates a branch in an isolated worktree, commits per subtask and leaves main untouched', () => {
    const path = worktreePath(home, '0001');
    createWorktree(repo, path, 'orc/0001-x', 'main');
    expect(git(path, ['branch', '--show-current'])).toBe('orc/0001-x');

    writeFileSync(join(path, 'a.ts'), 'export const a = 1;\n');
    const sha1 = commitAll(path, 'S1: add a', testAuthor);
    writeFileSync(join(path, 'b.ts'), 'export const b = 2;\n');
    const sha2 = commitAll(path, 'S2: add b', testAuthor);

    expect(sha1).toMatch(/^[0-9a-f]{40}$/);
    expect(sha2).not.toBe(sha1);
    expect(changedFiles(path, 'main')).toEqual(['a.ts', 'b.ts']);
    expect(diffAgainstBase(path, 'main')).toContain('+export const b = 2;');
    expect(diffStats(path, 'main')).toEqual({ files: ['a.ts', 'b.ts'], lines: 2 });
    expect(git(repo, ['rev-list', '--count', 'main'])).toBe('1');
    expect(existsSync(join(repo, 'a.ts'))).toBe(false);
    expect(git(path, ['log', '-1', '--format=%an <%ae>'])).toBe('Test <test@example.com>');
  });

  it('returns null when there is nothing to commit', () => {
    const path = worktreePath(home, '0001');
    createWorktree(repo, path, 'orc/0001-x', 'main');
    expect(commitAll(path, 'nothing', testAuthor)).toBeNull();
  });

  it('removes the worktree', () => {
    const path = worktreePath(home, '0001');
    createWorktree(repo, path, 'orc/0001-x', 'main');
    removeWorktree(repo, path);
    expect(existsSync(path)).toBe(false);
    expect(git(repo, ['worktree', 'list'])).not.toContain(path);
  });

  it('surfaces git errors with stderr', () => {
    expect(() => createWorktree(repo, worktreePath(home, '0002'), 'orc/x', 'no-such-branch')).toThrow(/git worktree add/);
  });
});

describe('RepoLock', () => {
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'orc-home-'));
  });
  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
  });

  it('blocks a second run on the same repo while the owner is alive', () => {
    const lockPath = RepoLock.lockPath(home, '/repo/a');
    const lock = RepoLock.acquire(home, '/repo/a', '0001');
    // Pretend another live process (our parent) holds it.
    writeFileSync(lockPath, JSON.stringify({ pid: process.ppid, run_id: '0001' }));
    expect(() => RepoLock.acquire(home, '/repo/a', '0002')).toThrow(/busy with run 0001/);
    lock.release();
    expect(existsSync(lockPath)).toBe(false);
  });

  it('reclaims a lock left by a dead process', () => {
    const lockPath = RepoLock.lockPath(home, '/repo/a');
    RepoLock.acquire(home, '/repo/a', '0001');
    writeFileSync(lockPath, JSON.stringify({ pid: 999_999, run_id: '0001' }));
    RepoLock.acquire(home, '/repo/a', '0002');
    expect(JSON.parse(readFileSync(lockPath, 'utf8'))).toMatchObject({ run_id: '0002' });
  });

  it('allows different repos at the same time', () => {
    const a = RepoLock.acquire(home, '/repo/a', '0001');
    const b = RepoLock.acquire(home, '/repo/b', '0002');
    a.release();
    b.release();
  });
});
