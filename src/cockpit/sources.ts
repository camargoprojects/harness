import { execFile } from 'node:child_process';

// What a conversation may run outside the file tools: any command of gh and git that only reads. The rule is
// by subcommand, never by subject, so a new kind of request needs no change here. Nothing goes through a shell.
export type SourceTool = 'github' | 'git';

const GITHUB: Record<string, string[]> = {
  issue: ['list', 'view', 'status'],
  pr: ['list', 'view', 'status', 'diff', 'checks'],
  repo: ['list', 'view'],
  release: ['list', 'view'],
  run: ['list', 'view'],
  workflow: ['list', 'view'],
  label: ['list'],
  project: ['list', 'view', 'item-list', 'field-list'],
  search: ['issues', 'prs', 'commits', 'code', 'repos'],
};
const API_FLAGS = ['--paginate', '--slurp'];
const API_FILTERS = ['--jq', '-q'];

const GIT = ['log', 'show', 'diff', 'status', 'blame', 'shortlog', 'ls-files', 'ls-tree', 'rev-list', 'rev-parse', 'merge-base', 'describe', 'for-each-ref'];
// They write a file, run another program or read files outside the repository. git takes any unambiguous
// abbreviation of a long option, so a prefix of one of these counts as it.
const GIT_REFUSED = ['--output', '--ext-diff', '--no-index', '--contents'];

const listed = (commands: Record<string, string[]>) => Object.entries(commands).map(([name, subs]) => `${name} ${subs.join('|')}`).join(', ');

// `gh api` sends a GET unless a flag gives it a method or a body: only the flags that do neither are taken.
function apiProblem(args: string[]): string | null {
  const [path, ...flags] = args;
  if (!path || !/^\/?(repos|search)\//.test(path)) return '`gh api` takes a path that starts with repos/ or search/, before any flag.';
  for (let i = 0; i < flags.length; i++) {
    const flag = flags[i]!;
    if (API_FILTERS.includes(flag)) i++;
    else if (!API_FLAGS.includes(flag) && !flag.startsWith('--jq=')) return `\`gh api\` only reads here: ${flag} is not accepted (use ${[...API_FLAGS, '--jq'].join(', ')}).`;
  }
  return null;
}

// Why these arguments are not run; null when they only read. The text goes back to the model.
export function githubProblem(args: string[]): string | null {
  const [command = '', sub = ''] = args;
  if (command === 'api') return apiProblem(args.slice(1));
  if (Object.hasOwn(GITHUB, command) && GITHUB[command]!.includes(sub)) return null;
  return `Only commands that read GitHub are available: ${listed(GITHUB)}, api <GET path>. Give the subcommand first, then its flags.`;
}

export function gitProblem(args: string[]): string | null {
  const [command = '', ...rest] = args;
  if (!GIT.includes(command)) return `Only git commands that read are available: ${GIT.join(', ')}. Give the subcommand first, then its flags.`;
  for (const arg of rest) {
    const [name = '', value] = arg.split(/=(.*)/s);
    if (name.length > 2 && GIT_REFUSED.some((flag) => flag.startsWith(name))) return `${name} is not accepted: git only reads the repository here.`;
    const path = arg.startsWith('-') ? (value ?? '') : arg;
    if (path.startsWith('/') || /(^|\/)\.\.(\/|$)/.test(path)) return `${arg}: use paths relative to the repository's top folder, inside it.`;
  }
  return null;
}

export interface SourceAnswer {
  ok: boolean;
  text: string;
}

const TIMEOUT_MS = 60_000;
const MAX_OUTPUT_BYTES = 20 * 1024 * 1024;
// About 20 thousand tokens: past it the answer would push out the rest of the conversation.
export const MAX_ANSWER_CHARS = 80_000;

function clipped(text: string): string {
  if (text.length <= MAX_ANSWER_CHARS) return text;
  return `${text.slice(0, MAX_ANSWER_CHARS)}\n\n[cut here: ${text.length - MAX_ANSWER_CHARS} more characters. Ask for less: fewer fields, a filter or a smaller limit.]`;
}

// No prompt, pager, browser or lock file: a command that would need one fails or prints instead.
const QUIET = {
  GH_PROMPT_DISABLED: '1',
  GH_PAGER: 'cat',
  GH_BROWSER: 'true',
  BROWSER: 'true',
  GH_NO_UPDATE_NOTIFIER: '1',
  NO_COLOR: '1',
  GIT_PAGER: 'cat',
  GIT_OPTIONAL_LOCKS: '0',
  GIT_TERMINAL_PROMPT: '0',
};

// A PATH inherited from an editor or a hook may lack the folders where gh is installed.
const searchPath = () => [process.env.PATH, '/opt/homebrew/bin', '/usr/local/bin'].filter(Boolean).join(':');

export function runSource(tool: SourceTool, cwd: string, args: string[]): Promise<SourceAnswer> {
  const problem = tool === 'github' ? githubProblem(args) : gitProblem(args);
  if (problem) return Promise.resolve({ ok: false, text: problem });
  const command = tool === 'github' ? 'gh' : 'git';
  return new Promise((resolve) => {
    const child = execFile(
      command,
      args,
      { cwd, env: { ...process.env, ...QUIET, PATH: searchPath() }, timeout: TIMEOUT_MS, maxBuffer: MAX_OUTPUT_BYTES, encoding: 'utf8' },
      (error, stdout, stderr) => {
        if (!error) return resolve({ ok: true, text: clipped(stdout.trim() || '(no output)') });
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'ENOENT') return resolve({ ok: false, text: `${command} is not installed on this machine.` });
        const why = error.killed ? `${command} took more than ${TIMEOUT_MS / 1000} seconds.` : stderr.trim() || error.message;
        // `gh pr checks` exits with an error when a check failed, and its output is still the answer.
        resolve({ ok: false, text: clipped([stdout.trim(), why].filter(Boolean).join('\n')) });
      },
    );
    child.stdin?.end();
  });
}
