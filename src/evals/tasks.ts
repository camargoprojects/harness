import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';
import { parseArtifact } from '../config/schemas.js';
import { runCommandIn } from '../gates/checks.js';

const MutantSchema = z.object({
  file: z.string().min(1),
  find: z.string().min(1),
  replace: z.string(),
});

// What "done" means for a golden task, checked after the run on the code it left behind.
// The agent never sees these files: they live in the harness, not in the fixture.
const GraderSchema = z
  .object({
    // Test files in evals/tasks/<id>/hidden/, copied into the repo's test/ folder only to grade.
    hidden_tests: z.array(z.string().regex(/^[\w.-]+\.test\.ts$/)).default([]),
    // Bugs the repo's own tests must catch: grades "write the missing test" tasks.
    mutants: z.array(MutantSchema).default([]),
  })
  .refine((grader) => grader.hidden_tests.length + grader.mutants.length > 0, 'a grader needs hidden tests or mutants');

const TaskSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  fixture: z.string(),
  intent: z.enum(['feature', 'bugfix', 'refactor', 'test', 'validation']),
  prompt: z.string(),
  acceptance: z.array(z.string()).default([]),
  grader: GraderSchema,
});
export type Task = z.infer<typeof TaskSchema>;

const tasksDir = (root: string) => join(root, 'evals', 'tasks');

export function loadTask(root: string, id: string): Task {
  const path = join(tasksDir(root), `${id}.yaml`);
  if (!existsSync(path)) throw new Error(`Unknown task "${id}" (expected ${path})`);
  return parseArtifact(TaskSchema, parse(readFileSync(path, 'utf8')), path);
}

export function listTasks(root: string): Task[] {
  return readdirSync(tasksDir(root))
    .filter((file) => file.endsWith('.yaml'))
    .sort()
    .map((file) => loadTask(root, basename(file, '.yaml')));
}

// Files that solve the task, laid out like the repo; the eval tests use them to prove each grader can pass.
export function referenceDir(root: string, id: string): string {
  return join(tasksDir(root), id, 'reference');
}

export interface GradeCheck {
  name: string;
  passed: boolean;
  detail: string;
}

export interface Grade {
  passed: boolean;
  checks: GradeCheck[];
  // Hidden tests that passed, out of all of them: a finer accuracy than pass/fail. Null without hidden tests
  // or when vitest produced no report (e.g. the code does not compile).
  hidden: { passed: number; total: number } | null;
}

const GRADER_DIR = join('test', '__grader__');
const TIMEOUT_MS = 5 * 60_000;
const tail = (text: string) => text.trim().split('\n').slice(-20).join('\n');

async function vitest(repo: string): Promise<{ ok: boolean; output: string }> {
  const out = await runCommandIn(repo, ['npx', '--no-install', 'vitest', 'run'], TIMEOUT_MS);
  return { ok: out.exitCode === 0, output: tail(`${out.stdout}\n${out.stderr}`) };
}

interface VitestReport {
  testResults?: { name?: string; assertionResults?: { status?: string; fullName?: string }[] }[];
}

// The suite run with the JSON reporter (vitest 5 writes it only to a file): exit status plus per-test results.
async function vitestWithReport(repo: string): Promise<{ ok: boolean; output: string; report: VitestReport | null }> {
  const dir = mkdtempSync(join(tmpdir(), 'orc-grade-'));
  const file = join(dir, 'report.json');
  try {
    const out = await runCommandIn(repo, ['npx', '--no-install', 'vitest', 'run', '--reporter=json', `--outputFile=${file}`], TIMEOUT_MS);
    const report = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as VitestReport) : null;
    const failed = (report?.testResults ?? []).flatMap((r) => (r.assertionResults ?? []).filter((a) => a.status === 'failed').map((a) => `failed: ${a.fullName ?? ''}`));
    return { ok: out.exitCode === 0, output: tail([...failed, out.stdout, out.stderr].join('\n')), report };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function hiddenScore(report: VitestReport | null): Grade['hidden'] {
  const results = (report?.testResults ?? []).filter((r) => (r.name ?? '').includes(`${GRADER_DIR}/`)).flatMap((r) => r.assertionResults ?? []);
  return results.length ? { passed: results.filter((a) => a.status === 'passed').length, total: results.length } : null;
}

// Grades the repo as the run left it. Needs the repo's dependencies installed (the run's setup does it).
// Leaves the repo as it found it: hidden tests are removed and mutated files restored.
export async function gradeTask(root: string, task: Task, repo: string): Promise<Grade> {
  const checks: GradeCheck[] = [];
  let hidden: Grade['hidden'] = null;
  const graderDir = join(repo, GRADER_DIR);
  rmSync(graderDir, { recursive: true, force: true });
  try {
    if (task.grader.hidden_tests.length > 0) {
      mkdirSync(graderDir, { recursive: true });
      for (const file of task.grader.hidden_tests) {
        cpSync(join(tasksDir(root), task.id, 'hidden', file), join(graderDir, file));
      }
    }
    // One run covers the repo's own tests and the hidden ones: the task must not break what worked.
    const suite = await vitestWithReport(repo);
    if (task.grader.hidden_tests.length > 0) hidden = hiddenScore(suite.report);
    checks.push({ name: task.grader.hidden_tests.length > 0 ? 'tests + hidden tests' : 'tests', passed: suite.ok, detail: suite.ok ? '' : suite.output });
  } finally {
    rmSync(graderDir, { recursive: true, force: true });
  }

  for (const [index, mutant] of task.grader.mutants.entries()) {
    const name = `mutant ${index + 1} (${mutant.file})`;
    const path = join(repo, mutant.file);
    const original = existsSync(path) ? readFileSync(path, 'utf8') : '';
    if (original.split(mutant.find).length !== 2) {
      checks.push({ name, passed: false, detail: `"${mutant.find}" must appear exactly once in ${mutant.file}` });
      continue;
    }
    writeFileSync(path, original.replace(mutant.find, mutant.replace));
    try {
      const run = await vitest(repo);
      checks.push({ name, passed: !run.ok, detail: run.ok ? 'the tests still pass with this bug' : '' });
    } finally {
      writeFileSync(path, original);
    }
  }
  return { passed: checks.every((check) => check.passed), checks, hidden };
}
