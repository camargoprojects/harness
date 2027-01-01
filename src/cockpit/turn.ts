import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { z } from 'zod';
import { listProducts, productOfRemote } from '../config/products.js';
import { loadRepos } from '../config/repos.js';
import {
  CockpitChangeSchema,
  CockpitOutputSchema,
  CockpitSuggestionSchema,
  MAX_CHANGES,
  MAX_MISSING,
  MAX_SUGGESTIONS,
  toJsonSchema,
  type Conversation,
  type ConversationAction,
  type ConversationAnswer,
  type ConversationSource,
  type RepoEntry,
} from '../config/schemas.js';
import { callCockpit, type CockpitDeps } from '../gates/llm.js';
import type { PermissionAnswer, PermissionRequest, RunnerResult } from '../runner/gate-runner.js';
import { actionOf, placeOf, runsDir, settled } from './actions.js';
import type { ConversationStore } from './conversations.js';
import { SERVER_NAME, SERVER_TOOLS } from './mcp.js';

export interface TurnDeps extends CockpitDeps {
  home: string;
  conversations: ConversationStore;
  now: () => Date;
}

// The developer's decision on one action; true lets it run.
export type Approve = (action: ConversationAction) => Promise<boolean>;

const REFUSED = 'The developer did not allow this. Do not try to get the same result another way: go on without it, and say in the reply what was left undone.';

// Where the session may look. It names places, never what to do with them: that depends on the request.
export function sourcesBlock(repos: RepoEntry[], home: string, harnessRoot: string): string {
  const products = listProducts(harnessRoot);
  const describe = (repo: RepoEntry) => {
    const product = repo.remote ? productOfRemote(products, repo.remote) : undefined;
    const facts = [
      `folder ${repo.path}`,
      repo.remote ? `GitHub ${repo.remote}` : 'no GitHub remote',
      ...(repo.aliases.length ? [`also called ${repo.aliases.join(', ')}`] : []),
      ...(product ? [`product ${product.name}`] : []),
      ...(repo.path === harnessRoot.replace(/\/+$/, '') ? ['this is the harness itself, the program you are part of'] : []),
    ];
    return `- \`${repo.id}\`: ${facts.join('; ')}`;
  };
  return [
    '## Where you can look',
    '',
    'Registered repositories (the id is what the `github` and `git` tools and `changes[].repo` take):',
    ...(repos.length ? repos.map(describe) : ['- none yet: say so if the request needs one']),
    '',
    `Earlier runs of the harness: ${runsDir(home)}/<number>/, the highest number being the latest. \`run.json\` has the status, the cost and why it stopped; \`events.jsonl\` has what happened; \`artifacts/\` has the request, the plan, the checks and the review.`,
  ].join('\n');
}

const today = (now: Date) => `Today is ${now.toLocaleDateString('sv-SE')}.`;

// A session that no longer exists on this machine starts over with what was said, so the developer repeats nothing.
export function transcript(conversation: Conversation): string {
  const said = conversation.messages
    .slice(0, -1)
    .flatMap((message) => (message.text ? [`### ${message.role === 'user' ? 'Developer' : 'You'}\n${message.text}`] : []));
  return said.length ? `## The conversation so far\n\n${said.join('\n\n')}\n\n## The developer now says\n\n` : '';
}

const shown = (value: unknown) => (typeof value === 'string' ? value : '');

// What a tool call looked at, as the panel names it: a path from the repository's id, or the command that ran.
export function sourceOf(name: string, input: unknown, repos: RepoEntry[], home: string): Omit<ConversationSource, 'ok'> | null {
  const given = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const place = (path: string) => placeOf(path, repos, home);
  if (name === 'Read' && shown(given.file_path)) return { kind: 'file', label: place(shown(given.file_path)) };
  if (name === 'Grep' || name === 'Glob') {
    const where = shown(given.path) ? ` em ${place(shown(given.path))}` : '';
    return shown(given.pattern) ? { kind: 'search', label: `${shown(given.pattern)}${where}` } : null;
  }
  if (name === 'WebSearch' && shown(given.query)) return { kind: 'web', label: shown(given.query) };
  if (name === 'WebFetch' && shown(given.url)) return { kind: 'web', label: shown(given.url) };
  const tool = SERVER_TOOLS.find((t) => name === `mcp__${SERVER_NAME}__${t}`);
  if (!tool || !Array.isArray(given.args)) return null;
  const command = `${tool === 'github' ? 'gh' : 'git'} ${given.args.map(String).join(' ')}`.slice(0, 300);
  return { kind: tool, label: shown(given.repo) ? `${command} (${shown(given.repo)})` : command };
}

const valid = <T>(schema: z.ZodType<T>, list: unknown, max: number): T[] =>
  (Array.isArray(list) ? list : [])
    .flatMap((item) => {
      const parsed = schema.safeParse(item);
      return parsed.success ? [parsed.data] : [];
    })
    .slice(0, max);

type Answered = Pick<ConversationAnswer, 'text' | 'missing' | 'suggestions' | 'changes'>;

// The session's answer. The reply is what matters: one bad item in a list drops that item, not the answer, and a
// model that answered in plain text is still heard. A change to an unregistered repository cannot become a run.
export function readAnswer(result: Pick<RunnerResult, 'structuredOutput' | 'text'>, repos: RepoEntry[]): Answered {
  const output = (result.structuredOutput && typeof result.structuredOutput === 'object' ? result.structuredOutput : {}) as Record<string, unknown>;
  const proposed = valid(CockpitChangeSchema, output.changes, MAX_CHANGES);
  const known = proposed.filter((change) => repos.some((repo) => repo.id === change.repo));
  const unknown = [...new Set(proposed.filter((change) => !known.includes(change)).map((change) => change.repo))];
  return {
    text: (shown(output.reply) || result.text).trim(),
    missing: [
      ...valid(CockpitOutputSchema.shape.missing.element, output.missing, MAX_MISSING),
      ...unknown.map((repo) => `O repositório “${repo}” não está registrado no harness, então a mudança nele ficou de fora.`),
    ],
    suggestions: valid(CockpitSuggestionSchema, output.suggestions, MAX_SUGGESTIONS),
    changes: known.map((change) => ({ ...change, run_id: null })),
  };
}

const usd = (value: number) => `US$ ${value.toFixed(2).replace('.', ',')}`;

function ending(result: RunnerResult, answered: Answered, cap: number): Pick<ConversationAnswer, 'status' | 'error'> {
  if (result.subtype === 'error_max_budget_usd') {
    return { status: 'limit', error: `A resposta chegou ao limite de ${usd(cap)} por mensagem antes de terminar. O que já foi lido continua na conversa.` };
  }
  if (result.aborted) return { status: 'stopped', error: null };
  if (result.timedOut) return { status: 'failed', error: 'A resposta demorou demais e foi interrompida.' };
  if (!result.ok) return { status: 'failed', error: `O Claude encerrou com erro: ${result.errors.join('; ') || result.subtype}` };
  return answered.text ? { status: 'done', error: null } : { status: 'failed', error: 'O Claude terminou sem escrever uma resposta.' };
}

// Appends the developer's message and an answer in progress. The turn itself runs in runTurn, so the panel can
// show the message at once. An answer the server left halfway (it was restarted) is closed first.
export function openTurn(deps: Pick<TurnDeps, 'conversations' | 'config' | 'now'>, conversation: Conversation, text?: string): Conversation {
  const at = deps.now().toISOString();
  const messages = conversation.messages.map((m) => (m.role === 'assistant' && m.status === 'working' ? { ...m, status: 'stopped' as const, ended_at: at, actions: settled(m.actions) } : m));
  if (text !== undefined) messages.push({ role: 'user', at, text });
  messages.push({
    role: 'assistant',
    at,
    ended_at: null,
    status: 'working',
    text: '',
    error: null,
    sources: [],
    actions: [],
    missing: [],
    suggestions: [],
    changes: [],
    model: deps.config.cockpit_model,
    cost_usd: null,
  });
  return deps.conversations.save({ ...conversation, messages });
}

// Answers the last message of the conversation: it reads whatever it needs, and does only what `approve` lets
// through. It never throws: a failure is part of the conversation.
export async function runTurn(deps: TurnDeps, id: string, signal?: AbortSignal, approve: Approve = () => Promise.resolve(false)): Promise<Conversation> {
  const { home, conversations } = deps;
  // The file is the only copy: a run linked to an earlier answer meanwhile must not be lost.
  const update = (change: (answer: ConversationAnswer, conversation: Conversation) => void): Conversation => {
    const current = conversations.load(id);
    const answer = current.messages.at(-1);
    if (answer?.role !== 'assistant') throw new Error(`Conversation ${id} has no answer in progress`);
    change(answer, current);
    return conversations.save(current);
  };
  const close = (change: Partial<ConversationAnswer>, session?: { id: string | undefined; costUsd: number | undefined }) =>
    update((answer, conversation) => {
      Object.assign(answer, change, { ended_at: deps.now().toISOString(), actions: settled(answer.actions) });
      if (session?.id) conversation.session_id = session.id;
      if (session?.costUsd !== undefined) conversation.session_cost_usd = session.costUsd;
    });

  try {
    const conversation = conversations.load(id);
    const asked = { ...conversation, messages: conversation.messages.slice(0, -1) };
    const text = asked.messages.at(-1)!.text;
    const repos = loadRepos(home);
    // Constant and empty: no repository's instructions steer the answer, and --resume finds the session again.
    const cwd = join(home, 'cockpit');
    mkdirSync(cwd, { recursive: true });
    mkdirSync(runsDir(home), { recursive: true });

    const calls = new Map<string, string>();
    const mark = (call: string, from: ConversationAction['status'], to: ConversationAction['status']) =>
      update((answer) => {
        for (const action of answer.actions) if (action.id === call && action.status === from) action.status = to;
      });
    const watch = {
      ...(signal ? { signal } : {}),
      onToolUse: (use: { id: string; name: string; input: unknown }) => {
        const source = sourceOf(use.name, use.input, repos, home);
        if (!source) return;
        calls.set(use.id, source.label);
        update((answer) => {
          if (!answer.sources.some((s) => s.label === source.label)) answer.sources.push({ ...source, ok: null });
        });
      },
      onPermission: async (request: PermissionRequest): Promise<PermissionAnswer> => {
        const action = actionOf(request, repos, home);
        update((answer) => answer.actions.push(action));
        const allowed = await approve(action);
        mark(action.id, 'waiting', allowed ? 'running' : 'refused');
        return allowed ? { allow: true } : { allow: false, reason: REFUSED };
      },
      onToolResult: ({ id: call, ok }: { id: string; ok: boolean }) => {
        mark(call, 'running', ok ? 'done' : 'failed');
        const label = calls.get(call);
        if (!label) return;
        update((answer) => {
          // Seen once is seen, even if a second try of the same thing failed.
          for (const source of answer.sources) if (source.label === label) source.ok = source.ok === true || ok;
        });
      },
    };
    const ask = (prompt: string, resume?: string) =>
      callCockpit(
        deps,
        {
          cwd,
          prompt: `${prompt}\n\n${today(deps.now())}`,
          sources: sourcesBlock(repos, home, deps.harnessRoot),
          readDirs: [...repos.map((repo) => repo.path), runsDir(home)],
          server: {
            name: SERVER_NAME,
            command: process.execPath,
            args: [join(deps.harnessRoot, 'dist', 'cockpit', 'mcp.js')],
            env: { ORCHESTRATOR_HOME: home },
            tools: SERVER_TOOLS,
          },
          jsonSchema: toJsonSchema(CockpitOutputSchema),
          ...(resume ? { resume } : {}),
        },
        watch,
      );

    // The session's cost before this message: Claude Code reports the total since the session began.
    let before = conversation.session_id ? conversation.session_cost_usd : 0;
    let call = await ask(conversation.session_id ? text : `${transcript(asked)}${text}`, conversation.session_id ?? undefined);
    if (conversation.session_id && call.result.errors.some((error) => /No conversation found/i.test(error))) {
      before = 0;
      call = await ask(`${transcript(asked)}${text}`);
    }
    const { result, model } = call;
    const answered = readAnswer(result, repos);
    // Without a result line the session was cut before it reported what it spent.
    const measured = !['aborted', 'timeout', 'no_result'].includes(result.subtype);
    const total = measured ? result.costUsd : undefined;
    const cost_usd = total === undefined ? null : total >= before ? total - before : total;
    return close({ ...answered, ...ending(result, answered, deps.config.budget.message_usd), model, cost_usd }, { id: result.sessionId, costUsd: total });
  } catch (error) {
    return close({ status: 'failed', error: error instanceof Error ? error.message : String(error) });
  }
}
