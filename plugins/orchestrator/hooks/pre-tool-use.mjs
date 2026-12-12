// Runs before Edit, Write, MultiEdit and NotebookEdit in a developer's Claude Code session: the cockpit
// reads the registered repositories but never changes them; their code changes only through a run.
// Known limit: a write made through Bash (`sed -i`, `>`, `tee`) is not covered by this hook.
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isHarnessSession } from './session-start.mjs';

// The deepest registered repository that contains path (a repository may live inside another).
function containing(path, repos) {
  return repos.filter((r) => path === r.path || path.startsWith(`${r.path}/`)).sort((a, b) => b.path.length - a.path.length)[0];
}

// Denies a write inside a registered repository, unless that repository is the session's own project (the
// harness, where the developer keeps developing it). `real` turns a path into the one the registry keeps.
export function decide(input, repos, projectDir, real = (path) => path) {
  const tool = input?.tool_input ?? {};
  const target = typeof tool.file_path === 'string' ? tool.file_path : typeof tool.notebook_path === 'string' ? tool.notebook_path : null;
  if (!target) return null;
  const file = real(resolve(typeof input.cwd === 'string' ? input.cwd : projectDir, target));
  const repo = containing(file, repos);
  if (!repo) return null;
  const project = real(resolve(projectDir));
  if (project === repo.path || project.startsWith(`${repo.path}/`)) return null;
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: `Mudança em ${repo.name} só por um run do harness. Peça, por exemplo: 'faça <o pedido> no repo ${repo.name}'.`,
    },
  };
}

// The real path of a file that may not exist yet: its nearest existing folder, resolved, plus the rest.
function realish(path) {
  const rest = [];
  let head = path;
  while (!existsSync(head)) {
    if (dirname(head) === head) return path;
    rest.unshift(basename(head));
    head = dirname(head);
  }
  try {
    return join(realpathSync(head), ...rest);
  } catch {
    return path;
  }
}

// The registry as written by `orc repos`; no file (or no yaml package yet, before the first build) allows everything.
async function registered(home) {
  const file = join(home, 'repos.yaml');
  if (!existsSync(file)) return [];
  try {
    const { parse } = await import('yaml');
    const data = parse(readFileSync(file, 'utf8'));
    return Array.isArray(data) ? data.filter((r) => typeof r?.path === 'string' && typeof r?.name === 'string') : [];
  } catch {
    return [];
  }
}

async function main() {
  if (isHarnessSession(process.env)) return;
  let input;
  try {
    input = JSON.parse(readFileSync(0, 'utf8') || '{}');
  } catch {
    return;
  }
  const repos = await registered(process.env.ORCHESTRATOR_HOME ?? join(homedir(), '.orchestrator'));
  if (!repos.length) return;
  const projectDir = process.env.CLAUDE_PROJECT_DIR ?? (typeof input.cwd === 'string' ? input.cwd : process.cwd());
  const decision = decide(input, repos, projectDir, realish);
  if (decision) console.log(JSON.stringify(decision));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
