#!/usr/bin/env node
// Claude Code Stop hook: blocks the end of a turn while typecheck, lint or tests are red.
// Exit 2 + stderr = Claude keeps working with the message. Exit 0 = let it stop.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const stamp = join(root, 'node_modules', '.cache', 'orchestrator', 'stop-check');
const watched = ['src', 'test', 'plugins', 'flavors', 'pipelines', 'schemas', 'package.json', 'tsconfig.json'];

// Inside an Orchestrator gate the verify gate owns these checks.
if (process.env.ORCHESTRATOR_GATE) process.exit(0);

let input = {};
try {
  input = JSON.parse(readFileSync(0, 'utf8') || '{}');
} catch {
  // No or malformed input: still run the checks.
}
// Already blocked once in this turn: let Claude stop and report instead of looping.
if (input.stop_hook_active) process.exit(0);

function newest(path) {
  if (!existsSync(path)) return 0;
  const stat = statSync(path);
  if (!stat.isDirectory()) return stat.mtimeMs;
  let max = stat.mtimeMs;
  for (const entry of readdirSync(path)) max = Math.max(max, newest(join(path, entry)));
  return max;
}

const lastChange = Math.max(...watched.map((p) => newest(join(root, p))));
const lastGreen = existsSync(stamp) ? statSync(stamp).mtimeMs : 0;
if (lastChange <= lastGreen) process.exit(0);

const checks = [
  ['typecheck', ['run', '-s', 'typecheck']],
  ['lint', ['run', '-s', 'lint']],
  ['test', ['run', '-s', 'test']],
];
for (const [name, args] of checks) {
  try {
    execFileSync('npm', args, { cwd: root, stdio: 'pipe', encoding: 'utf8' });
  } catch (error) {
    const output = `${error.stdout ?? ''}${error.stderr ?? ''}`.trim().split('\n').slice(-40).join('\n');
    process.stderr.write(`Stop check failed: npm run ${name}. Fix it before finishing.\n${output}\n`);
    process.exit(2);
  }
}

mkdirSync(dirname(stamp), { recursive: true });
writeFileSync(stamp, new Date().toISOString());
process.exit(0);
