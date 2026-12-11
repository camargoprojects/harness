import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { git } from '../maestro/workspace.js';
import type { Flavor } from './flavor.js';
import { ProjectFileSchema, parseArtifact, type ProjectArtifact, type ProjectFile } from './schemas.js';

export const PROJECT_DIR = '.orchestrator';
export const PROJECT_FILE = '.orchestrator/flavor.yaml';
// A run must not change the project's own harness settings (verify blocks it like a modified test).
export const PROJECT_GLOB = '.orchestrator/**';

export interface ProjectSource {
  text: string;
  source: ProjectArtifact['source'];
  ref: string | null;
}

// Read once, when the run is created: the committed file at the run base, so a run never follows a
// change it made itself. A file kept out of git (.git/info/exclude) comes from the developer's
// checkout, never from a run worktree.
export function readProjectFile(repo: string, base: string): ProjectSource | null {
  try {
    const ref = git(repo, ['rev-parse', `${base}^{commit}`]);
    return { text: git(repo, ['show', `${ref}:${PROJECT_FILE}`]), source: 'base', ref };
  } catch {
    // no such base yet, or the file is not committed there
  }
  const path = join(repo, PROJECT_FILE);
  return existsSync(path) ? { text: readFileSync(path, 'utf8'), source: 'checkout', ref: null } : null;
}

const GRANTS: [string, (data: Record<string, unknown>) => boolean][] = [
  ['permissions.allow', (d) => typeof d.permissions === 'object' && d.permissions !== null && 'allow' in d.permissions],
  ['models', (d) => 'models' in d],
  ['budget', (d) => 'budget' in d],
  ['setup', (d) => 'setup' in d],
];

export function parseProjectFile(text: string): ProjectFile {
  const data: unknown = parse(text) ?? {};
  if (typeof data === 'object' && data !== null && !Array.isArray(data)) {
    const granted = GRANTS.filter(([, has]) => has(data as Record<string, unknown>)).map(([key]) => key);
    if (granted.length) {
      throw new Error(
        `${PROJECT_FILE}: ${granted.join(', ')} not accepted; the repository file only adds checks, commands, protected globs and denies (budget and models are machine settings in ~/.orchestrator/config.yaml)`,
      );
    }
  }
  return parseArtifact(ProjectFileSchema, data, PROJECT_FILE);
}

export function projectHash(text: string): string {
  return createHash('sha256').update(text.trim()).digest('hex');
}

function version(text: string): [number, number, number] {
  const [a, b, c] = text.split('.').map(Number);
  return [a!, b!, c!];
}

function compare(a: [number, number, number], b: [number, number, number]): number {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return 0;
}

// Every comparator in the range must hold, e.g. ">=0.1.0 <0.3.0". A bare version means "=".
export function satisfies(range: string, current: string): boolean {
  const now = version(current);
  return range.split(/ +/).every((part) => {
    const [, op = '=', ver] = /^(>=|<=|>|<|=)?(.+)$/.exec(part)!;
    const diff = compare(now, version(ver!));
    return { '>=': diff >= 0, '<=': diff <= 0, '>': diff > 0, '<': diff < 0, '=': diff === 0 }[op]!;
  });
}

export function engineVersion(harnessRoot: string): string {
  return (JSON.parse(readFileSync(join(harnessRoot, 'package.json'), 'utf8')) as { version: string }).version;
}

// The engine flavor with the project's additions. Nothing the engine forbids or requires is removed.
export function mergeFlavor(flavor: Flavor, project: ProjectFile | null): Flavor {
  const globs = [...flavor.test_globs, PROJECT_GLOB];
  if (!project) return { ...flavor, test_globs: globs };
  const taken = new Set(flavor.checks.map((c) => c.id));
  const clash = project.checks.find((c) => taken.has(c.id));
  if (clash) throw new Error(`${PROJECT_FILE}: check "${clash.id}" already exists in the ${flavor.id} flavor; give it another id`);
  return {
    ...flavor,
    checks: [...flavor.checks, ...project.checks],
    test_globs: [...globs, ...project.test_globs],
    permissions: { allow: flavor.permissions.allow, deny: [...flavor.permissions.deny, ...project.permissions.deny] },
    commands: project.commands,
  };
}

// Everything in the file that makes the harness or its agents run a command on this machine.
export function projectCommands(project: ProjectFile): string[] {
  const named = Object.entries(project.commands).flatMap(([name, argv]) => (argv ? [`${name}: ${argv.join(' ')}`] : []));
  return [...named, ...project.checks.map((c) => `check ${c.id}: ${c.run.join(' ')}`)];
}

// ---------- approval per machine ----------

interface Approved {
  hash: string;
  repo: string;
  approved_at: string;
}

const approvedFile = (home: string) => join(home, 'approved-projects.json');

function readApproved(home: string): Approved[] {
  const file = approvedFile(home);
  if (!existsSync(file)) return [];
  try {
    const data: unknown = JSON.parse(readFileSync(file, 'utf8'));
    return Array.isArray(data) ? (data as Approved[]).filter((a) => typeof a?.hash === 'string') : [];
  } catch {
    return [];
  }
}

// Approval is by content: any change to the file (a new command, an edited check) asks again.
export function isProjectApproved(home: string, hash: string): boolean {
  return readApproved(home).some((a) => a.hash === hash);
}

export function approveProject(home: string, hash: string, repo: string, now: Date): void {
  if (isProjectApproved(home, hash)) return;
  mkdirSync(home, { recursive: true });
  writeFileSync(approvedFile(home), `${JSON.stringify([...readApproved(home), { hash, repo, approved_at: now.toISOString() }], null, 2)}\n`);
}

// A file without commands or checks runs nothing new, so it needs no approval.
export function needsApproval(home: string, artifact: ProjectArtifact): boolean {
  return projectCommands(artifact.project).length > 0 && !isProjectApproved(home, artifact.hash);
}

export function approvalReason(project: ProjectFile): string {
  return `Approve the commands in ${PROJECT_FILE} for this machine: ${projectCommands(project).join('; ')}`;
}

// ---------- adopting the harness in a repository ----------

export function projectSkeleton(flavorId: string, version: string): string {
  return [
    '# Orchestrator settings for this repository. They only add to the engine flavor: no permission is',
    '# granted here, and budget and models stay machine settings. Each machine approves the commands once,',
    '# and again whenever this file changes.',
    `extends: ${flavorId}`,
    `requires: ">=${version}"`,
    '# commands:            # shown to the planner and the executor',
    '#   build: [npm, run, build]',
    '#   test_file: [npx, vitest, run, "{file}"]',
    '# checks:              # extra checks for verify (parsers: eslint-json, tsc, vitest-json, exit-code)',
    '#   - id: e2e',
    '#     run: [npm, run, e2e]',
    '#     parser: exit-code',
    '# test_globs: ["e2e/**"]',
    '# permissions:',
    '#   deny: ["Bash(rm *)"]',
    '',
  ].join('\n');
}

export type ProjectState = 'committed' | 'local' | 'absent';

// committed: in the current branch; local: only in this checkout (usually kept out with .git/info/exclude).
export function projectState(repo: string): ProjectState {
  const source = readProjectFile(repo, 'HEAD');
  return source ? (source.source === 'base' ? 'committed' : 'local') : 'absent';
}

// .git/info/exclude, not .gitignore: the team's ignore file stays untouched in repositories that do
// not adopt the harness. git-path also resolves it inside linked worktrees.
export function excludeProjectDir(repo: string): void {
  const file = join(repo, git(repo, ['rev-parse', '--git-path', 'info/exclude']));
  const current = existsSync(file) ? readFileSync(file, 'utf8') : '';
  if (current.split('\n').some((line) => line.trim() === `/${PROJECT_DIR}/`)) return;
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, `${current}${current && !current.endsWith('\n') ? '\n' : ''}/${PROJECT_DIR}/\n`);
}
