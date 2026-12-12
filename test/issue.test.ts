import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRun, type Env } from '../src/cli/commands.js';
import { proposeRequest } from '../src/cli/intent.js';
import { issueAcceptance, issuePrompt, issueRef, readIssue } from '../src/cli/issue.js';
import { ConfigSchema } from '../src/config/config.js';
import type { PlanOutput, Run } from '../src/config/schemas.js';
import { prBody, prTitle, type GhFn } from '../src/gates/deliver.js';
import { RunStore } from '../src/maestro/run-store.js';
import { makeRepo } from './helpers/git-repo.js';

const harnessRoot = fileURLToPath(new URL('..', import.meta.url));

const BODY = `## Contexto
O painel precisa do catálogo de conhecimento.

## Tarefas
- [ ] Cliente da API
- [ ] Linha de resumo

## Critérios de aceite
- [ ] \`api.knowledge()\` chama \`GET /api/knowledge\`
- [x] "1 base no padrão" no singular
  - detalhe aninhado que não é critério
1. Sem rota nova

## Fora do escopo
- Tela do mapa
`;

const issueJson = (state = 'OPEN') =>
  JSON.stringify({ number: 12, title: 'Cliente da API do conhecimento', url: 'https://github.com/o/r/issues/12', body: BODY, state });

function fakeGh(state = 'OPEN', calls: string[][] = []): GhFn {
  return (_cwd, args) => {
    calls.push(args);
    if (args[0] === 'issue' && args[2] === '12') return issueJson(state);
    throw new Error('GraphQL: Could not resolve to an issue or pull request with the number of 99.');
  };
}

describe('issueRef: an issue named in the request', () => {
  it.each([
    ['faça a issue 12', 12],
    ['implementa a issue #7, por favor', 7],
    ['#3', 3],
    ['revisa a branch contra (#41)', 41],
    ['https://github.com/camargoprojects/harness/issues/15', 15],
  ])('%s → %s', (text, number) => {
    expect(issueRef(text)).toBe(number);
  });

  it.each(['implementa o endpoint /health', 'faça a tarefa R2', 'cor#12 no css', 'item 12 da lista'])('%s → nenhuma', (text) => {
    expect(issueRef(text)).toBeNull();
  });
});

describe('issueAcceptance: the criteria come from the issue, read by code', () => {
  it('reads the list under the acceptance heading, up to the next heading, without nested items', () => {
    expect(issueAcceptance(BODY)).toEqual(['`api.knowledge()` chama `GET /api/knowledge`', '"1 base no padrão" no singular', 'Sem rota nova']);
  });

  it('accepts the English heading and returns nothing without the section', () => {
    expect(issueAcceptance('### Acceptance criteria\n* works\n* is tested\n')).toEqual(['works', 'is tested']);
    expect(issueAcceptance('Só uma descrição.\n- item solto')).toEqual([]);
  });
});

describe('readIssue', () => {
  it('reads an open issue through gh in the repository', () => {
    const calls: string[][] = [];
    expect(readIssue('/repo', 12, fakeGh('OPEN', calls))).toEqual({
      number: 12,
      title: 'Cliente da API do conhecimento',
      url: 'https://github.com/o/r/issues/12',
      body: BODY,
    });
    expect(calls[0]).toEqual(['issue', 'view', '12', '--json', 'number,title,body,url,state']);
  });

  it('refuses a closed issue, a missing one and a missing gh, in pt-BR', () => {
    expect(() => readIssue('/repo', 12, fakeGh('CLOSED'))).toThrow('A issue #12 já está fechada.');
    expect(() => readIssue('/repo', 99, fakeGh())).toThrow(/Não consegui ler a issue #99.*Could not resolve/);
    const noGh: GhFn = () => {
      throw new Error('spawnSync gh ENOENT');
    };
    expect(() => readIssue('/repo', 12, noGh)).toThrow(/instale o GitHub CLI/);
  });

  it('keeps the developer words next to the issue in the prompt', () => {
    const issue = readIssue('/repo', 12, fakeGh());
    expect(issuePrompt(issue, 'faça a issue 12')).toBe(`GitHub issue #12: Cliente da API do conhecimento\n\n${BODY.trim()}\n\nThe developer's request: faça a issue 12`);
    expect(issuePrompt(issue, '')).not.toContain("developer's request");
  });
});

describe('a run from an issue', () => {
  let repo: string;
  let home: string;
  const env = (gh: GhFn): Env => ({
    home,
    harnessRoot,
    config: ConfigSchema.parse({}),
    store: new RunStore(join(home, 'runs')),
    claude: () => Promise.reject(new Error('no Claude in this test')),
    gh,
    print: () => {},
    now: () => new Date('2026-12-12T12:00:00Z'),
  });

  beforeEach(() => {
    repo = makeRepo({ 'package.json': '{}', 'src/a.js': 'export const a = 1;\n' });
    home = mkdtempSync(join(tmpdir(), 'orc-home-'));
  });
  afterEach(() => {
    for (const dir of [repo, home]) rmSync(dir, { recursive: true, force: true });
  });

  it('the proposal names the issue and its criteria before anything runs', () => {
    const proposal = proposeRequest(env(fakeGh()), { prompt: 'faça a issue 12', repo });
    expect(proposal).toMatchObject({ pipeline: 'feature', ready: true, issue: { number: 12, title: 'Cliente da API do conhecimento', criteria: 3 } });
    expect(proposal.summary).toContain('a issue #12 “Cliente da API do conhecimento” (3 critérios de aceite)');
  });

  it('a proposal for a closed issue is not ready and says why', () => {
    const proposal = proposeRequest(env(fakeGh('CLOSED')), { prompt: 'faça a issue 12', repo });
    expect(proposal).toMatchObject({ ready: false, summary: 'A issue #12 já está fechada.' });
  });

  it('the request keeps the issue, its body as the prompt and its criteria as acceptance', () => {
    const run = createRun(env(fakeGh()), { repo, prompt: 'faça a issue 12', issue: 12 });
    const request = JSON.parse(readFileSync(join(home, 'runs', run.run_id, 'artifacts', 'request.json'), 'utf8'));
    expect(request.issue).toEqual({ number: 12, title: 'Cliente da API do conhecimento', url: 'https://github.com/o/r/issues/12' });
    expect(request.prompt).toContain('## Critérios de aceite');
    expect(request.acceptance).toHaveLength(3);
    expect(run.branch.startsWith(`orc/${run.run_id}-issue-12-`)).toBe(true);
  });

  it('a closed issue refuses the request without leaving a run behind', () => {
    expect(() => createRun(env(fakeGh('CLOSED')), { repo, prompt: 'faça a issue 12', issue: 12 })).toThrow('já está fechada');
    expect(existsSync(join(home, 'runs', '0001'))).toBe(false);
  });
});

describe('a PR from an issue closes it on merge', () => {
  const run = { run_id: '0003', pipeline: 'feature@1', flavor: 'node@0.1.0', mode: 'standard', branch: 'orc/0003-issue-12-x', gates: {}, budget: { limit_usd: 2, spent_usd: 0 } } as unknown as Run;
  const plan = { summary: 'Wire the panel. Then test it.', acceptance_criteria: [], subtasks: [], risks: [] } as PlanOutput;
  const issue = { number: 12, title: 'Cliente da API do conhecimento', url: 'https://github.com/o/r/issues/12' };

  it('takes the issue title and puts "Closes #N" in the body', () => {
    expect(prTitle(plan, run, issue)).toBe('Cliente da API do conhecimento');
    expect(prBody(run, plan, undefined, undefined, undefined, issue)).toContain('Closes #12.');
  });

  it('without an issue nothing changes', () => {
    expect(prTitle(plan, run)).toBe('Wire the panel.');
    expect(prBody(run, plan)).not.toContain('Closes');
  });
});
