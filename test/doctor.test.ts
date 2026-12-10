import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkClaudeMd, isAtLeast, parseVersion, runChecks, type RunCommand } from '../src/cli/doctor.js';
import { buildProgram } from '../src/cli/program.js';

type Responses = Record<string, { ok: boolean; stdout: string }>;

function fakeRun(responses: Responses): RunCommand {
  return async (cmd, args) => responses[[cmd, ...args].join(' ')] ?? { ok: false, stdout: '' };
}

const healthy: Responses = {
  'claude --version': { ok: true, stdout: '2.1.341 (Claude Code)\n' },
  'gh --version': { ok: true, stdout: 'gh version 2.80.0\n' },
  'gh auth status': { ok: true, stdout: 'Logged in to github.com\n' },
  'gitleaks version': { ok: true, stdout: '8.28.0\n' },
};

describe('parseVersion / isAtLeast', () => {
  it('parses the version out of claude --version output', () => {
    expect(parseVersion('2.1.148 (Claude Code)')).toEqual([2, 1, 148]);
    expect(parseVersion('no version here')).toBeNull();
  });

  it('compares versions numerically, not as strings', () => {
    expect(isAtLeast([2, 1, 293], [2, 1, 293])).toBe(true);
    expect(isAtLeast([2, 1, 1000], [2, 1, 293])).toBe(true);
    expect(isAtLeast([2, 1, 148], [2, 1, 293])).toBe(false);
    expect(isAtLeast([3, 0, 0], [2, 1, 293])).toBe(true);
  });
});

describe('runChecks', () => {
  it('passes every check on a healthy machine', async () => {
    const results = await runChecks(fakeRun(healthy), '24.16.0');
    expect(results.every((r) => r.ok)).toBe(true);
  });

  it('reports each missing or outdated item with a fix', async () => {
    const results = await runChecks(
      fakeRun({ 'claude --version': { ok: true, stdout: '2.1.148 (Claude Code)' } }),
      '22.1.0',
    );
    const byName = Object.fromEntries(results.map((r) => [r.name, r]));
    expect(byName.node).toMatchObject({ ok: false });
    expect(byName.claude).toMatchObject({ ok: false, fix: 'claude update' });
    expect(byName.gh).toMatchObject({ ok: false, fix: 'brew install gh' });
    expect(byName.gitleaks).toMatchObject({ ok: false, fix: 'brew install gitleaks' });
  });

  it('flags gh installed but not authenticated', async () => {
    const results = await runChecks(
      fakeRun({ ...healthy, 'gh auth status': { ok: false, stdout: 'not logged in' } }),
      '24.16.0',
    );
    expect(results.find((r) => r.name === 'gh')).toMatchObject({ ok: false, fix: 'gh auth login' });
  });
});

describe('orc doctor', () => {
  afterEach(() => {
    process.exitCode = undefined;
  });

  it('sets a non-zero exit code when something is missing', async () => {
    let output = '';
    const program = buildProgram({ run: fakeRun({}), nodeVersion: '24.16.0', print: (t) => (output += t) });
    await program.parseAsync(['node', 'orc', 'doctor']);
    expect(process.exitCode).toBe(1);
    expect(output).toContain('FALHA');
  });

  it('exits cleanly when the environment is ready', async () => {
    let output = '';
    const program = buildProgram({ run: fakeRun(healthy), nodeVersion: '24.16.0', print: (t) => (output += t) });
    await program.parseAsync(['node', 'orc', 'doctor']);
    expect(process.exitCode).toBeUndefined();
    expect(output).toContain('Ambiente pronto.');
  });
});

describe('checkClaudeMd', () => {
  let repo: string;
  afterEach(() => rmSync(repo, { recursive: true, force: true }));
  const make = (files: Record<string, string>) => {
    repo = mkdtempSync(join(tmpdir(), 'orc-claudemd-'));
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(join(repo, path, '..'), { recursive: true });
      writeFileSync(join(repo, path), text);
    }
    return repo;
  };

  it('passes without a CLAUDE.md', () => {
    expect(checkClaudeMd(make({})).ok).toBe(true);
  });

  it('sums every always-loaded memory file and flags @imports', () => {
    const r = checkClaudeMd(make({ 'CLAUDE.md': 'a'.repeat(400) + '\n@docs/x.md\n', '.claude/CLAUDE.md': 'b'.repeat(400) }));
    expect(r.ok).toBe(true);
    expect(r.detail).toContain('CLAUDE.md + .claude/CLAUDE.md: ~203 tokens');
    expect(r.detail).toContain('@imports');
  });

  it('fails above the token budget or the line limit', () => {
    expect(checkClaudeMd(make({ 'CLAUDE.md': 'x'.repeat(6004) })).ok).toBe(false);
    rmSync(repo, { recursive: true, force: true });
    const long = checkClaudeMd(make({ 'CLAUDE.md': 'x\n'.repeat(201) }));
    expect(long.ok).toBe(false);
    expect(long.fix).toContain('.claude/rules/');
  });

  it('the harness own CLAUDE.md fits the budget', () => {
    repo = mkdtempSync(join(tmpdir(), 'orc-claudemd-'));
    expect(checkClaudeMd(join(import.meta.dirname, '..')).ok).toBe(true);
  });
});
