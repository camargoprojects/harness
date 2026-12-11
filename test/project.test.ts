import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { adoptProject, approve, createRun, drive, shareLesson, type Env } from '../src/cli/commands.js';
import { checkProjectFile } from '../src/cli/doctor.js';
import { readFileSync } from 'node:fs';
import { lessonText, listLessons, markLoaded, readRepoLessons, selectLessons, type Lesson } from '../src/lessons/lessons.js';
import { proposeRequest } from '../src/cli/intent.js';
import { ConfigSchema } from '../src/config/config.js';
import { loadFlavor } from '../src/config/flavor.js';
import {
  PROJECT_FILE,
  isProjectApproved,
  mergeFlavor,
  parseProjectFile,
  projectHash,
  readProjectFile,
  satisfies,
} from '../src/config/project.js';
import { changedProjectFiles, projectCommandsBlock } from '../src/gates/checks.js';
import { planPrompt } from '../src/gates/plan.js';
import { RunStore } from '../src/maestro/run-store.js';
import type { RunnerResult } from '../src/runner/gate-runner.js';
import { makeRepo, testAuthor } from './helpers/git-repo.js';

const realRoot = fileURLToPath(new URL('..', import.meta.url));
const node = loadFlavor(join(realRoot, 'flavors', 'node'));

const FILE = `extends: node
requires: ">=0.0.1"
commands:
  build: [npm, run, build]
  test_file: [npx, vitest, run, "{file}"]
checks:
  - id: e2e
    run: [npm, run, e2e]
    parser: exit-code
test_globs: ["e2e/**"]
permissions:
  deny: ["Bash(rm *)"]
`;

const gitIn = (repo: string, args: string[]) =>
  execFileSync('git', ['-c', `user.name=${testAuthor.name}`, '-c', `user.email=${testAuthor.email}`, ...args], { cwd: repo, encoding: 'utf8' });

function commitFile(repo: string, path: string, text: string): void {
  mkdirSync(join(repo, path, '..'), { recursive: true });
  writeFileSync(join(repo, path), text);
  gitIn(repo, ['add', '-A']);
  gitIn(repo, ['commit', '-q', '-m', `add ${path}`]);
}

describe('project file (.orchestrator/flavor.yaml)', () => {
  it('reads extends, requires, commands, extra checks, protected globs and denies', () => {
    const project = parseProjectFile(FILE);
    expect(project.extends).toBe('node');
    expect(project.commands.test_file).toEqual(['npx', 'vitest', 'run', '{file}']);
    expect(project.checks[0]).toMatchObject({ id: 'e2e', parser: 'exit-code', required: true });
    expect(parseProjectFile('')).toMatchObject({ commands: {}, checks: [], test_globs: [], permissions: { deny: [] } });
  });

  it('only extends the engine flavor: anything that would grant something is refused', () => {
    expect(() => parseProjectFile('permissions:\n  allow: ["Bash(curl *)"]\n')).toThrow(/permissions.allow not accepted/);
    expect(() => parseProjectFile('models:\n  plan: x\n')).toThrow(/models not accepted/);
    expect(() => parseProjectFile('budget: 9\n')).toThrow(/budget not accepted/);
    expect(() => parseProjectFile('setup: [[curl, x]]\n')).toThrow(/setup not accepted/);
    expect(() => parseProjectFile('unknown: 1\n')).toThrow();
    expect(() => parseProjectFile('checks:\n  - {id: x, run: [a], parser: my-parser}\n')).toThrow();
    expect(() => parseProjectFile('commands:\n  test_file: [npx, vitest]\n')).toThrow(/\{file\}/);
  });

  it('checks the engine version range', () => {
    expect(satisfies('>=0.1.0 <0.3.0', '0.2.9')).toBe(true);
    expect(satisfies('>=0.1.0 <0.3.0', '0.3.0')).toBe(false);
    expect(satisfies('0.0.1', '0.0.1')).toBe(true);
    expect(satisfies('>0.0.1', '0.0.1')).toBe(false);
  });

  it('adds to the engine flavor without removing anything, and always protects .orchestrator/', () => {
    const merged = mergeFlavor(node, parseProjectFile(FILE));
    expect(merged.checks.map((c) => c.id)).toEqual(['lint', 'types', 'test', 'secrets', 'e2e']);
    expect(merged.test_globs).toEqual([...node.test_globs, '.orchestrator/**', 'e2e/**']);
    expect(merged.permissions.allow).toEqual(node.permissions.allow);
    expect(merged.permissions.deny).toEqual([...node.permissions.deny, 'Bash(rm *)']);
    expect(merged.commands?.build).toEqual(['npm', 'run', 'build']);
    expect(mergeFlavor(node, null).test_globs).toContain('.orchestrator/**');
    expect(() => mergeFlavor(node, parseProjectFile('checks:\n  - {id: lint, run: [x], parser: exit-code}\n'))).toThrow(/already exists/);
  });

  it('tells the planner and the executor what verify will run and the project commands', () => {
    const block = projectCommandsBlock(mergeFlavor(node, parseProjectFile(FILE))).join('\n');
    expect(block).toContain('- lint: `npx eslint . --format json`');
    expect(block).toContain('- test: `npx vitest run --reporter=json`');
    expect(block).toContain('- e2e: `npm run e2e`');
    expect(block).toContain('- test_file: `npx vitest run {file}`');
    expect(planPrompt({ prompt: 'p', acceptance: [] }, 'node', false, [], projectCommandsBlock(node))).toContain('## Project commands');
  });
});

describe('reading the project file for a run', () => {
  let repo: string;
  beforeEach(() => {
    repo = makeRepo({ 'package.json': '{}' });
  });
  afterEach(() => rmSync(repo, { recursive: true, force: true }));

  it('reads the committed file at the base, never an edit in the checkout', () => {
    expect(readProjectFile(repo, 'main')).toBeNull();
    commitFile(repo, PROJECT_FILE, FILE);
    writeFileSync(join(repo, PROJECT_FILE), 'budget: 100\n');
    const read = readProjectFile(repo, 'main');
    expect(read).toMatchObject({ source: 'base', text: FILE.trim() });
    expect(read?.ref).toMatch(/^[a-f0-9]{40}$/);
  });

  it('reads a file kept out of git from the developer checkout', () => {
    mkdirSync(join(repo, '.orchestrator'));
    writeFileSync(join(repo, PROJECT_FILE), FILE);
    expect(readProjectFile(repo, 'main')).toMatchObject({ source: 'checkout', ref: null });
  });

  it('sees any run change under .orchestrator/, including new files', () => {
    gitIn(repo, ['checkout', '-q', '-b', 'run']);
    commitFile(repo, '.orchestrator/lessons/new.md', 'x');
    commitFile(repo, 'src/a.ts', 'x');
    expect(changedProjectFiles(repo, 'main')).toEqual(['.orchestrator/lessons/new.md']);
  });
});

describe('runs in a repository with a project file', () => {
  let home: string;
  let repo: string;
  let env: Env;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'orc-project-'));
    repo = makeRepo({ 'package.json': '{}', 'README.md': '# app\n' });
    env = {
      home,
      harnessRoot: realRoot,
      config: ConfigSchema.parse({ notifications: false }),
      store: new RunStore(join(home, 'runs')),
      claude: async (): Promise<RunnerResult> => {
        throw new Error('no Claude call expected');
      },
      print: () => {},
      now: () => new Date('2026-12-11T12:00:00Z'),
    };
  });
  afterEach(() => {
    for (const dir of [home, repo]) rmSync(dir, { recursive: true, force: true });
  });

  it('waits for this machine to approve the commands, once per file content', async () => {
    commitFile(repo, PROJECT_FILE, FILE);
    const run = createRun(env, { prompt: 'Document the app', repo, pipeline: 'plan-only' });
    expect(run).toMatchObject({ status: 'awaiting_approval', current_gate: 'intake', pause: { kind: 'approval' } });
    expect(run.pause?.reason).toContain('build: npm run build; test_file: npx vitest run {file}; check e2e: npm run e2e');
    expect(env.store.readArtifact(run.run_id, 'project.json')).toMatchObject({ source: 'base', hash: projectHash(FILE) });

    // Nothing runs while it waits, even if something drives it.
    expect((await drive(env, run.run_id)).status).toBe('awaiting_approval');

    expect(approve(env, run.run_id, 'approved').status).toBe('running');
    expect(isProjectApproved(home, projectHash(FILE))).toBe(true);
    expect(createRun(env, { prompt: 'Again', repo, pipeline: 'plan-only' }).status).toBe('queued');

    commitFile(repo, PROJECT_FILE, FILE.replace('npm, run, e2e', 'npm, run, e2e:ci'));
    expect(createRun(env, { prompt: 'Changed file', repo, pipeline: 'plan-only' }).status).toBe('awaiting_approval');
  });

  it('a rejected approval aborts the run and approves nothing', () => {
    commitFile(repo, PROJECT_FILE, FILE);
    const run = createRun(env, { prompt: 'x', repo, pipeline: 'plan-only' });
    expect(approve(env, run.run_id, 'rejected').status).toBe('aborted');
    expect(isProjectApproved(home, projectHash(FILE))).toBe(false);
  });

  it('a file with nothing to run needs no approval', () => {
    commitFile(repo, PROJECT_FILE, 'extends: node\ntest_globs: ["e2e/**"]\n');
    expect(createRun(env, { prompt: 'x', repo, pipeline: 'plan-only' }).status).toBe('queued');
  });

  it('refuses an unknown base flavor or a harness version outside the range', () => {
    commitFile(repo, PROJECT_FILE, 'extends: cobol\n');
    expect(() => createRun(env, { prompt: 'x', repo, pipeline: 'plan-only' })).toThrow(/extends "cobol"/);
    commitFile(repo, PROJECT_FILE, 'requires: ">=99.0.0"\n');
    expect(() => createRun(env, { prompt: 'x', repo, pipeline: 'plan-only' })).toThrow(/requires harness >=99.0.0/);
  });

  it('uses the declared base flavor even when detection would find none', () => {
    const bare = makeRepo({ 'README.md': '# no package.json\n' });
    try {
      expect(() => createRun(env, { prompt: 'x', repo: bare, pipeline: 'plan-only' })).toThrow(/No flavor matches/);
      commitFile(bare, PROJECT_FILE, 'extends: node\n');
      expect(createRun(env, { prompt: 'x', repo: bare, pipeline: 'plan-only' }).flavor).toMatch(/^node@/);
    } finally {
      rmSync(bare, { recursive: true, force: true });
    }
  });

  it('says in the confirmation when the commands still need approval, and stops on a broken file', () => {
    commitFile(repo, PROJECT_FILE, FILE);
    expect(proposeRequest(env, { prompt: 'adiciona paginação', repo }).summary).toContain('você aprova nesta máquina os comandos');
    commitFile(repo, PROJECT_FILE, 'budget: 5\n');
    expect(proposeRequest(env, { prompt: 'adiciona paginação', repo })).toMatchObject({ ready: false });
  });
});

describe('lessons in the repository (.orchestrator/lessons)', () => {
  let home: string;
  let repo: string;
  let env: Env;
  const lesson = (status: string, title = 'Wrap body reads') =>
    lessonText({
      meta: {
        title,
        scope: 'repo',
        gates: ['execute'],
        status: status as Lesson['meta']['status'],
        evidence: { runs: ['0001'] },
        counters: { loaded: 0, helpful: 0, harmful: 0 },
        created: '2026-12-11',
      },
      body: 'Wrap request body reads in try/catch.',
    });
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'orc-repo-lessons-'));
    repo = makeRepo({ 'package.json': '{}' });
    env = {
      home,
      harnessRoot: realRoot,
      config: ConfigSchema.parse({ notifications: false }),
      store: new RunStore(join(home, 'runs')),
      claude: async (): Promise<RunnerResult> => {
        throw new Error('no Claude call expected');
      },
      print: () => {},
      now: () => new Date('2026-12-11T12:00:00Z'),
    };
  });
  afterEach(() => {
    for (const dir of [home, repo]) rmSync(dir, { recursive: true, force: true });
  });

  it('reads only active lessons committed at the base, and snapshots them in the run', () => {
    commitFile(repo, '.orchestrator/lessons/body.md', lesson('active'));
    commitFile(repo, '.orchestrator/lessons/old.md', lesson('retired', 'Old'));
    writeFileSync(join(repo, '.orchestrator/lessons/body.md'), lesson('active', 'Edited in the checkout'));
    const read = readRepoLessons(repo, 'main');
    expect(read.map((l) => [l.id, l.meta.title, l.meta.scope])).toEqual([['body', 'Wrap body reads', 'repo']]);

    const run = createRun(env, { prompt: 'x', repo, pipeline: 'plan-only' });
    expect(env.store.readArtifact(run.run_id, 'repo-lessons.json')).toMatchObject({ lessons: [{ id: 'body', meta: { title: 'Wrap body reads' } }] });
    const empty = makeRepo();
    expect(readRepoLessons(empty, 'main')).toEqual([]);
    rmSync(empty, { recursive: true, force: true });
  });

  it('are selected like any lesson of the run, and their committed counters are never written', () => {
    commitFile(repo, '.orchestrator/lessons/body.md', lesson('active'));
    const [repoLesson] = readRepoLessons(repo, 'main');
    const q = { gate: 'execute', flavorId: 'node', repo: '/anywhere', files: [], text: '' };
    expect(selectLessons([repoLesson!], q).map((l) => l.id)).toEqual(['body']);
    expect(() => markLoaded([repoLesson!])).not.toThrow();
  });

  it('moves a lesson into the repository as a branch with one commit, never on the current branch', () => {
    const run = createRun(env, { prompt: 'x', repo, pipeline: 'plan-only' });
    const dir = join(home, 'lessons', 'candidates');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'body.md'), lesson('candidate').replace('scope: repo', `scope: project\nrepo: ${repo}`).replace("- \"0001\"", `- "${run.run_id}"`));
    const shared = shareLesson(env, 'body');
    expect(shared).toMatchObject({ branch: 'orchestrator/lesson-body', base: 'main', pushed: false, pr_url: null });
    expect(shared.note).toContain('origin');

    const committed = gitIn(repo, ['show', 'orchestrator/lesson-body:.orchestrator/lessons/body.md']);
    expect(committed).toContain('scope: repo');
    expect(committed).toContain('status: active');
    expect(committed).not.toContain(repo);
    expect(gitIn(repo, ['branch', '--show-current']).trim()).toBe('main');
    expect(gitIn(repo, ['status', '--porcelain']).trim()).toBe('');
    expect(readRepoLessons(repo, 'orchestrator/lesson-body').map((l) => l.id)).toEqual(['body']);
    expect(listLessons(home, 'retired')[0]?.meta.retired_reason).toContain('orchestrator/lesson-body');
  });
});

describe('adopting the harness in a repository', () => {
  let home: string;
  let repo: string;
  let env: Env;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'orc-adopt-'));
    repo = makeRepo({ 'package.json': '{}' });
    env = {
      home,
      harnessRoot: realRoot,
      config: ConfigSchema.parse({ notifications: false }),
      store: new RunStore(join(home, 'runs')),
      claude: async (): Promise<RunnerResult> => {
        throw new Error('no Claude call expected');
      },
      print: () => {},
      now: () => new Date('2026-12-11T12:00:00Z'),
    };
  });
  afterEach(() => {
    for (const dir of [home, repo]) rmSync(dir, { recursive: true, force: true });
  });

  it('for this machine only: writes the file and keeps .orchestrator/ out of git, not in .gitignore', () => {
    expect(checkProjectFile(repo)).toMatchObject({ ok: true, detail: 'não adotado' });
    adoptProject(env, repo, 'machine');
    expect(parseProjectFile(readFileSync(join(repo, PROJECT_FILE), 'utf8'))).toMatchObject({ extends: 'node', requires: '>=0.0.1' });
    expect(readFileSync(join(repo, '.git', 'info', 'exclude'), 'utf8')).toContain('/.orchestrator/');
    expect(gitIn(repo, ['status', '--porcelain']).trim()).toBe('');
    expect(checkProjectFile(repo)).toMatchObject({ ok: true, detail: 'só nesta máquina (fora do git)' });
    expect(() => adoptProject(env, repo, 'machine')).toThrow(/already exists/);
    // The skeleton has nothing to run, so runs start without an approval pause.
    expect(createRun(env, { prompt: 'x', repo, pipeline: 'plan-only' }).status).toBe('queued');
  });

  it('for the team: proposes the file on a branch and leaves the current branch alone', () => {
    const adoption = adoptProject(env, repo, 'team');
    expect(adoption).toMatchObject({ branch: 'orchestrator/adopt' });
    expect(gitIn(repo, ['show', `orchestrator/adopt:${PROJECT_FILE}`])).toContain('extends: node');
    expect(gitIn(repo, ['branch', '--show-current']).trim()).toBe('main');
    expect(checkProjectFile(repo).detail).toBe('não adotado');
    gitIn(repo, ['merge', '-q', 'orchestrator/adopt']);
    expect(checkProjectFile(repo).detail).toBe('commitado no repositório');
  });

  it('reports a broken file as a problem to fix', () => {
    commitFile(repo, PROJECT_FILE, 'budget: 3\n');
    expect(checkProjectFile(repo)).toMatchObject({ ok: false, fix: `corrija ${PROJECT_FILE}` });
  });
});
