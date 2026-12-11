// Runs when a developer's Claude Code session starts: builds the harness on first use and after each
// update, then makes sure the panel runs in the background and offers this session's repository first.
// Whatever happens, the session starts: failures become one line of context, never an error.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const STAMP = join('dist', '.build-stamp');

// The commit the build came from; outside a git checkout, the package version.
export function buildStamp(root, run = execFileSync) {
  try {
    return run('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
  }
}

export function needsBuild(root, stamp) {
  if (!existsSync(join(root, 'dist', 'cli', 'index.js'))) return true;
  const file = join(root, STAMP);
  return !existsSync(file) || readFileSync(file, 'utf8').trim() !== stamp;
}

// Gate and baseline sessions are the harness's own `claude -p` processes, not a developer's session.
export function isHarnessSession(env) {
  return Boolean(env.ORCHESTRATOR_GATE || env.ORCHESTRATOR_BASELINE);
}

function sessionCwd() {
  try {
    const input = JSON.parse(readFileSync(0, 'utf8') || '{}');
    return typeof input.cwd === 'string' ? input.cwd : process.cwd();
  } catch {
    return process.cwd();
  }
}

function main() {
  if (isHarnessSession(process.env)) return;
  const cwd = sessionCwd();
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
  const logs = join(process.env.ORCHESTRATOR_HOME ?? join(homedir(), '.orchestrator'), 'logs');
  mkdirSync(logs, { recursive: true });
  const stamp = buildStamp(root);
  if (needsBuild(root, stamp)) {
    const log = join(logs, 'build.log');
    const out = openSync(log, 'a');
    try {
      if (!existsSync(join(root, 'node_modules'))) execFileSync('npm', ['ci'], { cwd: root, stdio: ['ignore', out, out] });
      execFileSync('npm', ['run', 'build'], { cwd: root, stdio: ['ignore', out, out] });
      writeFileSync(join(root, STAMP), `${stamp}\n`);
    } catch {
      console.log(`Orchestrator: o build do harness falhou; detalhes em ${log}`);
      return;
    }
  }
  try {
    execFileSync(process.execPath, [join(root, 'dist', 'cli', 'index.js'), 'panel', '--repo', cwd], {
      stdio: ['ignore', 'inherit', 'ignore'],
      timeout: 30_000,
    });
  } catch {
    console.log(`Orchestrator: o painel não subiu; detalhes em ${join(logs, 'panel.log')}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
