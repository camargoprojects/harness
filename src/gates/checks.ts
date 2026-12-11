import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, matchesGlob, relative } from 'node:path';
import type { z } from 'zod';
import type { Check, Flavor } from '../config/flavor.js';
import type { CheckFailureSchema, CheckResultSchema, ReviewTarget } from '../config/schemas.js';
import { git } from '../maestro/workspace.js';

type CheckFailure = z.infer<typeof CheckFailureSchema>;
type CheckResult = z.infer<typeof CheckResultSchema>;

export interface CommandOutput {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  // Content of the {report} file, when the check writes one.
  report?: string;
  notFound: boolean;
}

interface Parsed {
  status: CheckResult['status'];
  failures: CheckFailure[];
}

const MAX_FAILURES = 20;
const tail = (text: string, lines = 15) => text.trim().split('\n').slice(-lines).join('\n');

function rel(cwd: string, file: string): string {
  return isAbsolute(file) ? relative(cwd, file) : file;
}

export function parseEslintJson(out: CommandOutput, cwd: string): Parsed {
  let files: { filePath: string; messages: { severity: number; ruleId: string | null; message: string; line?: number }[] }[];
  try {
    files = JSON.parse(out.stdout);
  } catch {
    return { status: 'error', failures: [{ message: tail(out.stderr || out.stdout) || 'eslint produced no JSON' }] };
  }
  const failures = files.flatMap((f) =>
    f.messages
      .filter((m) => m.severity === 2)
      .map((m) => ({
        file: rel(cwd, f.filePath),
        ...(m.line ? { line: m.line } : {}),
        message: `${m.ruleId ?? 'eslint'}: ${m.message}`,
      })),
  );
  return { status: failures.length ? 'fail' : 'pass', failures };
}

export function parseTsc(out: CommandOutput): Parsed {
  if (out.exitCode === 0) return { status: 'pass', failures: [] };
  const failures: CheckFailure[] = [];
  for (const line of `${out.stdout}\n${out.stderr}`.split('\n')) {
    const match = /^(.+?)\((\d+),\d+\): error (TS\d+): (.*)$/.exec(line.trim());
    if (match) failures.push({ file: match[1]!, line: Number(match[2]), message: `${match[3]}: ${match[4]}` });
  }
  if (failures.length === 0) return { status: 'error', failures: [{ message: tail(out.stdout || out.stderr) || 'tsc failed' }] };
  return { status: 'fail', failures };
}

export function parseVitestJson(out: CommandOutput, cwd: string): Parsed {
  if (!out.report) {
    return { status: 'error', failures: [{ message: tail(out.stderr || out.stdout) || 'vitest wrote no report' }] };
  }
  const report = JSON.parse(out.report) as {
    success: boolean;
    testResults: {
      name: string;
      status: string;
      message?: string;
      assertionResults: { fullName: string; status: string; failureMessages: string[] }[];
    }[];
  };
  const failures: CheckFailure[] = [];
  for (const file of report.testResults) {
    const failed = file.assertionResults.filter((a) => a.status === 'failed');
    for (const assertion of failed) {
      const first = (assertion.failureMessages[0] ?? 'failed').split('\n')[0]!;
      failures.push({ file: rel(cwd, file.name), message: `${assertion.fullName}: ${first}` });
    }
    // A file that fails to load (syntax/import error) has no assertions but a message.
    if (file.status === 'failed' && failed.length === 0) {
      failures.push({ file: rel(cwd, file.name), message: (file.message || 'test file failed').split('\n')[0]! });
    }
  }
  const ok = report.success && failures.length === 0 && out.exitCode === 0;
  if (!ok && failures.length === 0) failures.push({ message: tail(out.stderr || out.stdout) || 'vitest failed' });
  return { status: ok ? 'pass' : 'fail', failures };
}

export function parseExitCode(out: CommandOutput): Parsed {
  if (out.exitCode === 0) return { status: 'pass', failures: [] };
  return { status: 'fail', failures: [{ message: tail(`${out.stdout}\n${out.stderr}`) || `exit code ${out.exitCode}` }] };
}

export function parseCheck(check: Check, out: CommandOutput, cwd: string): Parsed {
  if (out.notFound) return { status: 'error', failures: [{ message: `command not found: ${check.run[0]}` }] };
  switch (check.parser) {
    case 'eslint-json':
      return parseEslintJson(out, cwd);
    case 'tsc':
      return parseTsc(out);
    case 'vitest-json':
      return parseVitestJson(out, cwd);
    case 'exit-code':
      return parseExitCode(out);
  }
}

export function runCommandIn(cwd: string, argv: string[], timeoutMs: number): Promise<Omit<CommandOutput, 'report'>> {
  const [command, ...args] = argv;
  return new Promise((resolve) => {
    execFile(command!, args, { cwd, timeout: timeoutMs, maxBuffer: 50 * 1024 * 1024 }, (error, stdout, stderr) => {
      // execFile reports the exit code as a number, and spawn failures as a string code (e.g. ENOENT).
      const code = (error as { code?: number | string } | null)?.code;
      resolve({
        exitCode: !error ? 0 : typeof code === 'number' ? code : 1,
        stdout: stdout.toString(),
        stderr: stderr.toString(),
        notFound: code === 'ENOENT',
      });
    });
  });
}

export async function runCheck(check: Check, cwd: string, timeoutMs = 10 * 60_000): Promise<CheckResult> {
  const reportDir = mkdtempSync(join(tmpdir(), 'orc-check-'));
  const reportPath = join(reportDir, 'report.json');
  const argv = check.run.map((arg) => arg.replaceAll('{report}', reportPath));
  const started = Date.now();
  try {
    const out = await runCommandIn(cwd, argv, timeoutMs);
    const report = existsSync(reportPath) ? readFileSync(reportPath, 'utf8') : undefined;
    const parsed = parseCheck(check, { ...out, ...(report !== undefined ? { report } : {}) }, cwd);
    return {
      id: check.id,
      command: check.run.join(' '),
      status: parsed.status,
      duration_ms: Date.now() - started,
      failures: parsed.failures.slice(0, MAX_FAILURES),
    };
  } finally {
    rmSync(reportDir, { recursive: true, force: true });
  }
}

// Existing test files that the change modified or deleted. New test files are allowed.
// Existing test files whose lines were changed or removed since base. Appending new tests to an existing
// file is allowed (eval M2-11: a "write the missing tests" task was blocked for adding cases).
// For a working-tree review the range is the merge-base against the files on disk.
export function modifiedExistingTests(worktree: string, base: string, testGlobs: string[], target: ReviewTarget = 'commits'): string[] {
  const range = target === 'worktree' ? git(worktree, ['merge-base', base, 'HEAD']) : `${base}...HEAD`;
  const out = git(worktree, ['diff', '--numstat', '--no-renames', '--diff-filter=MD', range]);
  if (!out) return [];
  return out
    .split('\n')
    .map((line) => line.split('\t'))
    // numstat: added, deleted, path ("-" for binary files, which count as changed).
    .filter(([, deleted]) => deleted !== '0')
    .map(([, , path]) => path!)
    .filter((path) => testGlobs.some((glob) => matchesGlob(path, glob)));
}

// Any change under .orchestrator/ (added, changed or deleted): the project's harness settings and
// lessons change only through the developer, never inside a run.
export function changedProjectFiles(worktree: string, base: string, target: ReviewTarget = 'commits'): string[] {
  const range = target === 'worktree' ? git(worktree, ['merge-base', base, 'HEAD']) : `${base}...HEAD`;
  const out = git(worktree, ['diff', '--name-only', '--no-renames', range, '--', '.orchestrator']);
  return out ? out.split('\n') : [];
}

// What the executor should know before it starts: the checks verify will run after it (all must pass)
// and the project's own commands from .orchestrator/flavor.yaml.
export function projectCommandsBlock(flavor: Pick<Flavor, 'checks' | 'commands'>): string[] {
  const shown = (argv: string[]) => `\`${argv.filter((part) => !part.includes('{report}')).join(' ')}\``;
  const lines = ['', '## Project commands', 'The verify gate runs these after you; every required one must pass:'];
  lines.push(...flavor.checks.map((c) => `- ${c.id}: ${shown(c.run)}${c.required ? '' : ' (optional)'}`));
  const own = Object.entries(flavor.commands ?? {}).flatMap(([name, argv]) => (argv ? [[name, argv] as const] : []));
  if (own.length) lines.push('Commands of this project (`{file}` is a path relative to the repository root):', ...own.map(([name, argv]) => `- ${name}: ${shown([...argv])}`));
  return lines;
}
