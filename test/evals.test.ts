import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { gradeTask, listTasks, loadTask, referenceDir } from '../src/evals/tasks.js';
import { runCommandIn } from '../src/gates/checks.js';

const root = new URL('..', import.meta.url).pathname;
const tasks = listTasks(root);
const scratch = mkdtempSync(join(tmpdir(), 'orc-evals-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

// A copy of the fixture that borrows the harness's node_modules (same vitest/typescript), so no npm ci.
function fixtureCopy(name: string, label: string): string {
  const repo = join(scratch, label);
  cpSync(join(root, 'evals', 'fixtures', name), repo, { recursive: true, filter: (path) => !path.includes('node_modules') });
  symlinkSync(join(root, 'node_modules'), join(repo, 'node_modules'), 'dir');
  return repo;
}

describe('golden tasks', () => {
  it('cover the five kinds of work, each with a grader and a reference solution', () => {
    expect(tasks.length).toBeGreaterThanOrEqual(5);
    expect(new Set(tasks.map((task) => task.intent))).toEqual(new Set(['feature', 'bugfix', 'refactor', 'test', 'validation']));
    for (const task of tasks) {
      expect(task.acceptance.length, task.id).toBeGreaterThan(0);
      expect(existsSync(referenceDir(root, task.id)), task.id).toBe(true);
      for (const file of task.grader.hidden_tests) {
        expect(existsSync(join(root, 'evals', 'tasks', task.id, 'hidden', file)), `${task.id}/${file}`).toBe(true);
      }
    }
  });

  it('reject a grader with nothing to check', () => {
    expect(() => loadTask(join(root, 'test', 'fixtures', 'evals'), 'empty-grader')).toThrow(/hidden tests or mutants/);
  });

  it.concurrent.each(tasks.map((task) => [task.id, task] as const))(
    '%s: the grader fails on the fixture and passes on the reference solution',
    async (id, task) => {
      const repo = fixtureCopy(task.fixture, id);
      const before = await gradeTask(root, task, repo);
      expect(before.passed, JSON.stringify(before.checks)).toBe(false);

      cpSync(referenceDir(root, id), repo, { recursive: true });
      const snapshot = task.grader.mutants.map((mutant) => readFileSync(join(repo, mutant.file), 'utf8'));
      const after = await gradeTask(root, task, repo);
      expect(after.checks.filter((check) => !check.passed)).toEqual([]);
      expect(after.passed).toBe(true);

      // Grading leaves the repo as it was: no hidden tests behind, mutated files restored.
      expect(existsSync(join(repo, 'test', '__grader__'))).toBe(false);
      expect(task.grader.mutants.map((mutant) => readFileSync(join(repo, mutant.file), 'utf8'))).toEqual(snapshot);

      const types = await runCommandIn(repo, ['npx', '--no-install', 'tsc', '--noEmit'], 120_000);
      expect(types.exitCode, types.stdout).toBe(0);
    },
    180_000,
  );
});
