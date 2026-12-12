import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addRepo } from '../src/config/repos.js';
import { makeRepo } from './helpers/git-repo.js';

const realRoot = fileURLToPath(new URL('..', import.meta.url));
const HOOK = join(realRoot, 'plugins/orchestrator/hooks/pre-tool-use.mjs');

interface Repo {
  id: string;
  name: string;
  path: string;
}
type Decision = { hookSpecificOutput: { hookEventName: string; permissionDecision: string; permissionDecisionReason: string } } | null;
interface Hook {
  decide: (input: unknown, repos: Repo[], projectDir: string, real?: (path: string) => string) => Decision;
}
const load = async () => (await import(pathToFileURL(HOOK).href)) as Hook;

const harness = { id: 'harness', name: 'harness', path: '/w/harness' };
const node = { id: 'diaconia-node', name: 'diaconia-node', path: '/w/diaconia-node' };
const repos = [harness, node];
const edit = (file_path: string, extra: Record<string, unknown> = {}) => ({ hook_event_name: 'PreToolUse', tool_name: 'Edit', cwd: '/w/harness', tool_input: { file_path }, ...extra });

describe('cockpit hook: no writes in a registered repository', () => {
  it('denies an edit in a registered repository that is not the session project, with the pt-BR reason', async () => {
    const { decide } = await load();
    expect(decide(edit('/w/diaconia-node/src/app.ts'), repos, '/w/harness')).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: "Mudança em diaconia-node só por um run do harness. Peça, por exemplo: 'faça <o pedido> no repo diaconia-node'.",
      },
    });
    const notebook = { tool_name: 'NotebookEdit', cwd: '/w/harness', tool_input: { notebook_path: '/w/diaconia-node/a.ipynb' } };
    expect(decide(notebook, repos, '/w/harness')?.hookSpecificOutput.permissionDecision).toBe('deny');
    // A relative path is read from the session folder.
    expect(decide(edit('../diaconia-node/x.ts'), repos, '/w/harness')?.hookSpecificOutput.permissionDecision).toBe('deny');
  });

  it('allows the harness itself, anything outside the registry, and a session opened in the repository', async () => {
    const { decide } = await load();
    expect(decide(edit('/w/harness/src/cli/program.ts'), repos, '/w/harness')).toBeNull();
    expect(decide(edit('/w/harness/src/x.ts'), repos, '/w/harness/src')).toBeNull();
    expect(decide(edit('/w/other/x.ts'), repos, '/w/harness')).toBeNull();
    expect(decide(edit('/w/diaconia-node-old/x.ts'), repos, '/w/harness')).toBeNull();
    expect(decide(edit('/w/diaconia-node/x.ts'), repos, '/w/diaconia-node')).toBeNull();
    expect(decide({ tool_name: 'Write', tool_input: {} }, repos, '/w/harness')).toBeNull();
    expect(decide(edit('/w/diaconia-node/x.ts'), [], '/w/harness')).toBeNull();
  });

  it('a repository inside the harness is still guarded', async () => {
    const { decide } = await load();
    const vendored = { id: 'lib', name: 'lib', path: '/w/harness/vendor/lib' };
    expect(decide(edit('/w/harness/vendor/lib/x.ts'), [...repos, vendored], '/w/harness')?.hookSpecificOutput.permissionDecisionReason).toContain('Mudança em lib');
  });
});

describe('cockpit hook as Claude Code runs it', () => {
  let home: string;
  let target: string;
  let project: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'orc-hook-home-'));
    target = makeRepo();
    project = makeRepo();
  });
  afterEach(() => {
    for (const dir of [home, target, project]) rmSync(dir, { recursive: true, force: true });
  });

  const run = (input: unknown, env: Record<string, string> = {}) =>
    execFileSync(process.execPath, [HOOK], {
      input: JSON.stringify(input),
      encoding: 'utf8',
      env: { PATH: process.env.PATH ?? '', ORCHESTRATOR_HOME: home, CLAUDE_PROJECT_DIR: project, ...env },
    });

  it('prints the deny decision for a new file in a registered repository, by its real path', () => {
    addRepo(home, project, new Date('2026-12-12T10:00:00Z'));
    const { name } = addRepo(home, target, new Date('2026-12-12T10:00:00Z')).repo;
    // The tmp folder is a symlink on macOS: the registry keeps the real path, the model may use the other.
    const out = run({ tool_name: 'Write', cwd: project, tool_input: { file_path: join(target, 'src', 'new.ts'), content: 'x' } });
    expect(JSON.parse(out)).toMatchObject({ hookSpecificOutput: { permissionDecision: 'deny', permissionDecisionReason: expect.stringContaining(`Mudança em ${name}`) } });
    expect(run({ tool_name: 'Edit', cwd: project, tool_input: { file_path: join(realpathSync(project), 'README.md') } })).toBe('');
  });

  it('allows everything in gate and baseline sessions, and without repos.yaml', () => {
    const input = { tool_name: 'Edit', cwd: project, tool_input: { file_path: join(target, 'README.md') } };
    expect(run(input)).toBe('');
    addRepo(home, target, new Date('2026-12-12T10:00:00Z'));
    expect(run(input, { ORCHESTRATOR_GATE: '1' })).toBe('');
    expect(run(input, { ORCHESTRATOR_BASELINE: '1' })).toBe('');
    expect(run(input)).not.toBe('');
  });

  it('is registered for the four writing tools only', () => {
    const hooks = JSON.parse(readFileSync(join(realRoot, 'plugins/orchestrator/hooks/hooks.json'), 'utf8')) as {
      hooks: { PreToolUse: { matcher: string; hooks: { command: string }[] }[] };
    };
    expect(hooks.hooks.PreToolUse).toEqual([
      { matcher: 'Edit|Write|MultiEdit|NotebookEdit', hooks: [expect.objectContaining({ command: 'node "${CLAUDE_PLUGIN_ROOT}/hooks/pre-tool-use.mjs"' })] },
    ]);
  });
});
