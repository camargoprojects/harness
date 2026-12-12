import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Env } from '../src/cli/commands.js';
import { formatNextIssues, nextIssues } from '../src/cli/issue.js';
import { buildProgram } from '../src/cli/program.js';
import { ConfigSchema } from '../src/config/config.js';
import { addRepo } from '../src/config/repos.js';
import type { GhFn } from '../src/gates/deliver.js';
import { RunStore } from '../src/maestro/run-store.js';
import { makeRepo } from './helpers/git-repo.js';

const realRoot = fileURLToPath(new URL('..', import.meta.url));
const C1 = { title: 'C1 — Fundação: modelo e CLAUDE.md' };
const C2 = { title: 'C2 — Cockpit: entender qualquer pedido' };
const M5 = { title: 'M5 — Produto e conhecimento' };

const issue = (number: number, title: string, labels: string[], milestone: { title: string } | null, body = '') => ({
  number,
  title,
  url: `https://github.com/o/r/issues/${number}`,
  body,
  labels: labels.map((name) => ({ name })),
  milestone,
});

function fakeGh(issues: unknown[], calls: { cwd: string; args: string[] }[] = []): GhFn {
  return (cwd, args) => {
    calls.push({ cwd, args });
    if (args[0] === 'issue' && args[1] === 'list') return JSON.stringify(issues);
    throw new Error(`unexpected gh ${args.join(' ')}`);
  };
}

describe('nextIssues: the next issue is decided by code', () => {
  it('orders by milestone, then number, puts issues without milestone last and suggests at most 3', () => {
    const open = [
      issue(50, 'Mapa de conhecimento', ['pronta'], M5),
      issue(41, 'Botões do repositório', ['pronta'], C2),
      issue(37, 'CLAUDE.md nos 5 blocos', ['pronta'], C1),
      issue(36, 'VISION', ['pronta'], C1),
      issue(60, 'Sem milestone', ['pronta'], null),
    ];
    expect(nextIssues('/h', fakeGh(open)).map((i) => i.number)).toEqual([36, 37, 41]);
    expect(nextIssues('/h', fakeGh([issue(60, 'Sem milestone', ['pronta'], null), issue(50, 'Mapa', ['pronta'], M5)])).map((i) => i.number)).toEqual([50, 60]);
  });

  it('leaves out épicos, issues without a ready label and issues that depend on an open one', () => {
    const blockedBody = '## Dependências\n- Depende de #40\n- Depende de #42\n';
    const open = [
      issue(55, 'Harness como cérebro', ['épico', 'pronta'], null),
      issue(10, 'Sem label', ['motor'], C2),
      issue(45, 'Skill do cockpit', ['pronta', 'chat'], C2, blockedBody),
      issue(42, 'Próxima issue', ['pronta'], C2),
    ];
    expect(nextIssues('/h', fakeGh(open)).map((i) => i.number)).toEqual([42]);
    // Once #42 closes (and #40 was never open here), #45 comes in.
    expect(nextIssues('/h', fakeGh(open.filter((i) => i.number !== 42))).map((i) => i.number)).toEqual([45]);
  });

  it('says how to work each one and words it in pt-BR', () => {
    const next = nextIssues('/h', fakeGh([issue(40, 'Resolver o repositório alvo', ['interativa', 'motor'], C2), issue(36, 'VISION', ['pronta'], C1)]));
    expect(next).toEqual([
      { number: 36, title: 'VISION', milestone: C1.title, url: 'https://github.com/o/r/issues/36', how: 'harness' },
      { number: 40, title: 'Resolver o repositório alvo', milestone: C2.title, url: 'https://github.com/o/r/issues/40', how: 'interactive' },
    ]);
    expect(formatNextIssues(next)).toBe('Próxima: #36 VISION (C1), pelo harness\nDepois: #40 Resolver o repositório alvo (C2), numa sessão interativa');
    expect(formatNextIssues([])).toMatch(/^Nenhuma issue pronta agora/);
  });

  it('explains a missing gh in pt-BR', () => {
    const missing: GhFn = () => {
      throw new Error('spawnSync gh ENOENT');
    };
    expect(() => nextIssues('/h', missing)).toThrow(/instale o GitHub CLI/);
  });
});

describe('orc issues next', () => {
  let home: string;
  let repo: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'orc-next-'));
    repo = makeRepo();
  });
  afterEach(() => {
    for (const dir of [home, repo]) rmSync(dir, { recursive: true, force: true });
  });

  it('asks gh in the harness by default and in a registered repository with --repo <id>', async () => {
    const calls: { cwd: string; args: string[] }[] = [];
    const output: string[] = [];
    const env: Env = {
      home,
      harnessRoot: realRoot,
      config: ConfigSchema.parse({ notifications: false }),
      store: new RunStore(join(home, 'runs')),
      claude: async () => {
        throw new Error('no Claude here');
      },
      gh: fakeGh([issue(42, 'Próxima issue', ['pronta'], C2)], calls),
      print: (text) => output.push(text),
      now: () => new Date('2026-12-12T10:00:00Z'),
    };
    const orc = (...args: string[]) =>
      buildProgram({ run: () => Promise.resolve({ ok: true, stdout: '' }), nodeVersion: '24.0.0', print: env.print, env: () => env }).parseAsync(['node', 'orc', ...args]);

    await orc('issues', 'next', '--json');
    expect(JSON.parse(output.pop()!)).toEqual([expect.objectContaining({ number: 42, how: 'harness' })]);
    const id = addRepo(home, repo, env.now()).repo.id;
    await orc('issues', 'next', '--repo', id);
    expect(output.pop()).toBe('Próxima: #42 Próxima issue (C2), pelo harness');
    expect(calls.map((c) => c.cwd)).toEqual([realRoot, realpathSync(repo)]);
    await expect(orc('issues', 'next', '--repo', 'nope')).rejects.toThrow(/Nenhum repositório registrado com o id nope/);
  });
});
