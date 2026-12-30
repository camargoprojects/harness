import { realpathSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { orchestratorHome } from '../config/config.js';
import { loadRepos } from '../config/repos.js';
import type { RepoEntry } from '../config/schemas.js';
import { runSource, type SourceAnswer, type SourceTool } from './sources.js';

// The server a conversation's session starts (`node dist/cockpit/mcp.js`): Model Context Protocol over
// stdin/stdout, one JSON message per line, with two tools that only read. It is written by hand because three
// methods are all it needs; the official SDK would bring an HTTP server and its dependencies along.
export const SERVER_NAME = 'sources';
export const SERVER_TOOLS: SourceTool[] = ['github', 'git'];

const PROTOCOL_VERSION = '2025-06-18';

const input = (description: string) => ({
  type: 'object',
  properties: {
    repo: { type: 'string', description: 'Id of a registered repository; the command runs in its folder.' },
    args: { type: 'array', items: { type: 'string' }, minItems: 1, description },
  },
  required: ['repo', 'args'],
  additionalProperties: false,
});

const TOOLS = [
  {
    name: 'github',
    description:
      'Runs a GitHub CLI (gh) command that only reads: issues, pull requests, checks, workflow runs, releases, labels, projects, searches, or `api` with a GET path. ' +
      'It applies to the repository\'s own GitHub remote unless you pass --repo. Prefer --json with the fields you need and a --limit high enough to see everything.',
    inputSchema: input('Arguments after `gh`, one per item, e.g. ["issue","list","--state","open","--limit","200","--json","number,title,labels,body"].'),
    annotations: { readOnlyHint: true },
  },
  {
    name: 'git',
    description: 'Runs a git command that only reads, in the repository\'s folder: history, diffs, blame, branches (for-each-ref), files at a revision.',
    inputSchema: input('Arguments after `git`, one per item, e.g. ["log","--oneline","-30"].'),
    annotations: { readOnlyHint: true },
  },
];

interface Request {
  id?: string | number | null;
  method?: string;
  params?: { protocolVersion?: unknown; name?: unknown; arguments?: { repo?: unknown; args?: unknown } };
}

export type RunSource = (tool: SourceTool, cwd: string, args: string[]) => Promise<SourceAnswer>;

async function callTool(params: Request['params'], registered: () => RepoEntry[], run: RunSource): Promise<SourceAnswer> {
  const { repo, args } = params?.arguments ?? {};
  const tool = SERVER_TOOLS.find((name) => name === params?.name);
  if (!tool) return { ok: false, text: `Unknown tool: ${String(params?.name)}` };
  if (!Array.isArray(args) || !args.every((arg): arg is string => typeof arg === 'string')) return { ok: false, text: '`args` must be a list of strings.' };
  const repos = registered();
  const entry = repos.find((r) => r.id === repo);
  if (!entry) return { ok: false, text: `No registered repository with id "${String(repo)}". Registered: ${repos.map((r) => r.id).join(', ') || 'none'}.` };
  return run(tool, entry.path, args);
}

// The answer to one message; null for a notification, which has none.
export async function answer(message: Request, repos: () => RepoEntry[], run: RunSource = runSource): Promise<object | null> {
  if (message.id === undefined || message.id === null) return null;
  const reply = (result: object) => ({ jsonrpc: '2.0', id: message.id, result });
  switch (message.method) {
    case 'initialize': {
      const asked = message.params?.protocolVersion;
      return reply({
        protocolVersion: typeof asked === 'string' ? asked : PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: `orchestrator-${SERVER_NAME}`, version: '1.0.0' },
      });
    }
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({ tools: TOOLS });
    case 'tools/call': {
      const { ok, text } = await callTool(message.params, repos, run).catch((error: unknown) => ({
        ok: false,
        text: error instanceof Error ? error.message : String(error),
      }));
      return reply({ content: [{ type: 'text', text }], isError: !ok });
    }
    default:
      return { jsonrpc: '2.0', id: message.id, error: { code: -32601, message: `Method not found: ${String(message.method)}` } };
  }
}

function serveStdio(): void {
  const home = orchestratorHome();
  createInterface({ input: process.stdin }).on('line', (line) => {
    if (!line.trim()) return;
    let message: Request;
    try {
      message = JSON.parse(line) as Request;
    } catch {
      return;
    }
    void answer(message, () => loadRepos(home)).then((response) => response && process.stdout.write(`${JSON.stringify(response)}\n`));
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) serveStdio();
