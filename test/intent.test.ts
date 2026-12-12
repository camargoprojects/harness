import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Env } from '../src/cli/commands.js';
import { classifyIntent, proposeRequest } from '../src/cli/intent.js';
import { buildProgram } from '../src/cli/program.js';
import { ConfigSchema } from '../src/config/config.js';
import { addRepo } from '../src/config/repos.js';
import { RunStore } from '../src/maestro/run-store.js';
import { changedFiles, diffAgainstBase, diffStats, git, reviewTarget, worktreeDiff } from '../src/maestro/workspace.js';
import { makeRepo, testAuthor } from './helpers/git-repo.js';

const harnessRoot = fileURLToPath(new URL('..', import.meta.url));

describe('classifyIntent: the request type comes from rules, not a model', () => {
  it.each([
    ['preciso de uma revisão de código', 'review-only'],
    ['revisa meu PR antes de eu abrir', 'review-only'],
    ['pode avaliar o código da minha branch?', 'review-only'],
    ['dá uma olhada no meu código', 'review-only'],
    ['can you review my changes?', 'review-only'],
    ['implementa o endpoint /health', 'feature'],
    ['corrige o bug que a revisão apontou', 'feature'],
    ['adicionar paginação na listagem de usuários', 'feature'],
    ['a listagem de usuários está lenta', 'feature'],
    ['só o plano para migrar o banco, sem mexer no código', 'plan-only'],
    ['como eu faria para trocar o ORM?', 'plan-only'],
    ['quero um plano de refatoração do módulo de auth', 'plan-only'],
  ])('%s → %s', (prompt, pipeline) => {
    expect(classifyIntent(prompt).pipeline).toBe(pipeline);
  });
});

describe('working-tree review (read only)', () => {
  let repo: string;
  const g = (args: string[]) =>
    execFileSync('git', ['-c', `user.name=${testAuthor.name}`, '-c', `user.email=${testAuthor.email}`, ...args], { cwd: repo, stdio: 'ignore' });

  beforeEach(() => {
    repo = makeRepo({ 'package.json': '{}', 'src/a.js': 'export const a = 1;\n' });
  });
  afterEach(() => rmSync(repo, { recursive: true, force: true }));

  it('picks the target from the checkout: uncommitted work, else commits, else nothing', () => {
    expect(reviewTarget(repo, 'main')).toBeNull();
    g(['checkout', '-q', '-b', 'feat']);
    writeFileSync(join(repo, 'src', 'b.js'), 'export const b = 2;\n');
    g(['add', '-A']);
    g(['commit', '-q', '-m', 'b']);
    expect(reviewTarget(repo, 'main')).toBe('commits');
    writeFileSync(join(repo, 'src', 'a.js'), 'export const a = 3;\n');
    expect(reviewTarget(repo, 'main')).toBe('worktree');
  });

  it('diffs commits, modified files and new files together without touching the index', () => {
    g(['checkout', '-q', '-b', 'feat']);
    writeFileSync(join(repo, 'src', 'b.js'), 'export const b = 2;\n');
    g(['add', '-A']);
    g(['commit', '-q', '-m', 'b']);
    writeFileSync(join(repo, 'src', 'a.js'), 'export const a = 3;\n');
    writeFileSync(join(repo, 'src', 'c.js'), 'export const c = 4;\nexport const d = 5;\n');
    writeFileSync(join(repo, 'logo.png'), Buffer.from([0x89, 0x50, 0x00, 0x01]));
    const status = git(repo, ['status', '--porcelain']);

    const diff = diffAgainstBase(repo, 'main', 'worktree');
    expect(diff).toContain('+export const b = 2;');
    expect(diff).toContain('+export const a = 3;');
    expect(diff).toContain('diff --git a/src/c.js b/src/c.js\nnew file mode 100644\n--- /dev/null\n+++ b/src/c.js\n@@ -0,0 +1,2 @@\n+export const c = 4;\n+export const d = 5;');
    expect(diff).toContain('Binary files /dev/null and b/logo.png differ');
    expect(changedFiles(repo, 'main', 'worktree').sort()).toEqual(['logo.png', 'src/a.js', 'src/b.js', 'src/c.js']);
    expect(diffStats(repo, 'main', 'worktree')).toEqual({ files: ['src/a.js', 'src/b.js', 'logo.png', 'src/c.js'], lines: 5 });
    expect(diffAgainstBase(repo, 'main')).not.toContain('export const a = 3');
    expect(worktreeDiff(repo, 'main', 40)).toMatchObject({ truncated: true });
    expect(git(repo, ['status', '--porcelain'])).toBe(status);
  });
});

describe('proposeRequest and orc ask', () => {
  let repo: string;
  let home: string;
  const env = (): Env => ({
    home,
    harnessRoot,
    config: ConfigSchema.parse({}),
    store: new RunStore(join(home, 'runs')),
    claude: () => Promise.reject(new Error('no Claude in this test')),
    print: () => {},
    now: () => new Date('2026-12-11T12:00:00Z'),
  });

  beforeEach(() => {
    repo = makeRepo({ 'package.json': '{}', 'src/a.js': 'export const a = 1;\n' });
    home = mkdtempSync(join(tmpdir(), 'orc-home-'));
  });
  afterEach(() => {
    for (const dir of [repo, home]) rmSync(dir, { recursive: true, force: true });
  });

  it('proposes a review of the uncommitted work in one pt-BR line', () => {
    writeFileSync(join(repo, 'src', 'a.js'), 'export const a = 2;\n');
    const proposal = proposeRequest(env(), { prompt: 'preciso de uma revisão de código', repo });
    expect(proposal).toMatchObject({ pipeline: 'review-only', ready: true, target: 'worktree', base: 'main', files: 1, lines: 2 });
    expect(proposal.summary).toBe(
      'Revisar as mudanças não commitadas em `main` (1 arquivo, 2 linhas): checks do projeto e review independente, sem alterar nada.',
    );
  });

  it('says there is nothing to review instead of failing later', () => {
    const proposal = proposeRequest(env(), { prompt: 'revisa meu código', repo });
    expect(proposal).toMatchObject({ pipeline: 'review-only', ready: false });
    expect(proposal.summary).toContain('Nada para revisar');
  });

  it('takes the type chosen by the person over the rules', () => {
    const proposal = proposeRequest(env(), { prompt: 'revisa o fluxo de login', repo, pipeline: 'feature' });
    expect(proposal).toMatchObject({ pipeline: 'feature', ready: true, target: null });
  });

  it('orc ask prints the proposal and starts nothing without --yes', async () => {
    writeFileSync(join(repo, 'src', 'a.js'), 'export const a = 2;\n');
    let out = '';
    const e = { ...env(), print: (text: string) => (out += text) };
    const { id } = addRepo(e.home, repo, e.now()).repo;
    await buildProgram({ run: () => Promise.resolve({ ok: true, stdout: '' }), nodeVersion: '24.0.0', print: e.print, env: () => e })
      .exitOverride()
      .parseAsync(['node', 'orc', 'ask', 'preciso de uma revisão de código', '--chosen', id, '--json']);
    expect(JSON.parse(out)).toMatchObject({ pipeline: 'review-only', target: 'worktree', ready: true });
    expect(e.store.nextRunId()).toBe('0001');
  });
});
