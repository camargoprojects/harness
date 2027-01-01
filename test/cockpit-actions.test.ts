import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Env } from '../src/cli/commands.js';
import { actionOf, settled } from '../src/cockpit/actions.js';
import { ConversationStore } from '../src/cockpit/conversations.js';
import { openTurn, runTurn, type Approve, type TurnDeps } from '../src/cockpit/turn.js';
import { ConfigSchema } from '../src/config/config.js';
import { addRepo } from '../src/config/repos.js';
import { ConversationSchema, type ConversationAction, type ConversationAnswer, type RepoEntry } from '../src/config/schemas.js';
import { RunStore } from '../src/maestro/run-store.js';
import { buildArgs, runClaude, type PermissionRequest, type RunnerOptions, type RunnerResult } from '../src/runner/gate-runner.js';
import { createApp } from '../src/server/app.js';
import type { ConversationSummary, ConversationView } from '../src/server/conversations.js';
import { makeRepo } from './helpers/git-repo.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const REPOS = [{ id: 'loja', path: '/r/loja' }] as RepoEntry[];
const act = (tool: string, input: Record<string, unknown>) => actionOf({ id: 't1', tool, input }, REPOS, '/h');
const bash = (command: string) => act('Bash', { command });

describe('what the developer decides on', () => {
  it('shows a command whole, and never only what the model says about it', () => {
    const command = `git -C /r/loja commit -m "${'x'.repeat(30_000)}" && echo fim`;
    expect(act('Bash', { command, description: 'Commit das alterações' })).toMatchObject({ kind: 'command', title: 'Commit das alterações', detail: command, status: 'waiting' });
    expect(bash('ls').title).toBe('Rodar um comando');
  });

  it('shows characters that would disguise the text', () => {
    expect(bash('echo \u202egnp.exe\u200b').detail).toBe('echo \\u202egnp.exe\\u200b');
  });

  it('shows the lines a file change removes and adds, by the repository it is in', () => {
    expect(act('Edit', { file_path: '/r/loja/a.ts', old_string: 'um\ndois\n', new_string: 'três\n' })).toMatchObject({ kind: 'change', title: 'Editar loja/a.ts', detail: '-um\n-dois\n+três' });
    expect(act('Write', { file_path: '/etc/x', content: 'a\n' })).toMatchObject({ kind: 'change', title: 'Escrever /etc/x', detail: '+a' });
    expect(act('Write', { file_path: '/etc/x', content: 'a'.repeat(50_000) }).detail).toMatch(/\[mais \d+ caracteres que não cabem aqui\]$/);
  });

  it('tells a look outside the repositories from an action, and shows any other tool as it was called', () => {
    expect(act('WebFetch', { url: 'https://a.com/x', prompt: 'p' })).toMatchObject({ kind: 'look', detail: 'https://a.com/x' });
    expect(act('Read', { file_path: '/etc/hosts' })).toMatchObject({ kind: 'look', detail: '/etc/hosts' });
    expect(act('Novo', { a: 1 })).toMatchObject({ kind: 'other', title: 'Usar Novo', detail: '{\n  "a": 1\n}' });
  });

  it('always asks for what leaves the machine or cannot be undone', () => {
    for (const command of ['git push', 'git -C /r/loja push origin main', 'cd /r && git push -f', 'npm publish', 'gh pr merge 3', 'rm -rf dist', 'git reset --hard HEAD~1', 'git clean -fd', 'git checkout -- .', 'git restore .', 'sudo ls']) {
      expect(bash(command).always_asks, command).toBe(true);
    }
    for (const command of ['git add -A', 'git commit -m "ajuste"', 'npm test', 'git checkout -b nova', 'gh issue close 46', 'git reset HEAD a.ts', 'rm a.txt']) {
      expect(bash(command).always_asks, command).toBe(false);
    }
  });

  it('closes what nobody will decide or finish, telling what never ran from what was cut', () => {
    const of = (status: ConversationAction['status']) => ({ ...bash('ls'), status });
    expect(settled([of('waiting'), of('running'), of('done'), of('refused')]).map((a) => a.status)).toEqual(['skipped', 'stopped', 'done', 'refused']);
  });
});

describe('session that asks (runner)', () => {
  const options: RunnerOptions = { cwd: tmpdir(), prompt: 'commita', model: 'm', maxBudgetUsd: 1 };
  const binary: [string, string] = ['node', fileURLToPath(new URL('./fixtures/fake-claude-asks.mjs', import.meta.url))];

  it('only a session with someone to ask gets the channel; a gate session is unchanged', () => {
    expect(buildArgs(options)).not.toContain('--permission-prompt-tool');
    expect(buildArgs({ ...options, onPermission: async () => ({ allow: true }) })).toEqual(expect.arrayContaining(['--input-format', 'stream-json', '--permission-prompt-tool', 'stdio']));
  });

  it('answers each question with the decision, and does not count the wait as session time', async () => {
    const asked: PermissionRequest[] = [];
    const run = (allow: boolean) =>
      runClaude(
        {
          ...options,
          timeoutMs: 1_500,
          onPermission: async (request) => {
            asked.push(request);
            await new Promise((resolve) => setTimeout(resolve, allow ? 2_000 : 0));
            return allow ? { allow: true } : { allow: false, reason: 'não' };
          },
        },
        binary,
      );
    const [allowed, refused] = await Promise.all([run(true), run(false)]);
    expect(asked[0]).toEqual({ id: 't1', tool: 'Bash', input: { command: 'git commit' } });
    expect(allowed).toMatchObject({ ok: true, timedOut: false });
    const said = (result: RunnerResult) => JSON.parse(result.text) as { response?: unknown; message?: unknown }[];
    expect(said(allowed)[0]).toMatchObject({ type: 'user', message: { role: 'user', content: 'commita' } });
    expect(said(allowed)[1]).toMatchObject({ response: { request_id: 'r0', subtype: 'error' } });
    expect(said(allowed)[2]).toMatchObject({ response: { request_id: 'r1', response: { behavior: 'allow', updatedInput: { command: 'git commit' } } } });
    expect(said(refused)[2]).toMatchObject({ response: { response: { behavior: 'deny', message: 'não' } } });
  });

  it('a decision that fails refuses', async () => {
    const result = await runClaude({ ...options, onPermission: () => Promise.reject(new Error('sem painel')) }, binary);
    expect(result.text).toContain('"behavior":"deny","message":"sem painel"');
  });
});

// A session that wants to run these commands, one after the other, and answers what came of each.
const acting = (...commands: string[]) => async (options: RunnerOptions): Promise<RunnerResult> => {
  options.onMessage?.({ type: 'system', subtype: 'init', session_id: 's1', tools: [...(options.tools ?? []), 'StructuredOutput'], mcp_servers: [], plugins: [], skills: [] });
  const outcome: string[] = [];
  for (const [i, command] of commands.entries()) {
    const id = `t${i}`;
    options.onMessage?.({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] } });
    const stopped = new Promise<null>((resolve) => options.signal?.addEventListener('abort', () => resolve(null)));
    const answer = await Promise.race([options.onPermission!({ id, tool: 'Bash', input: { command } }), stopped]);
    if (!answer) return { ok: false, subtype: 'aborted', costUsd: 0, numTurns: 1, durationMs: 1, text: '', errors: [], exitCode: null, timedOut: false, aborted: true };
    options.onMessage?.({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: !answer.allow || command === 'falha' }] } });
    outcome.push(`${command}: ${answer.allow ? 'ok' : answer.reason}`);
  }
  const structuredOutput = { missing: [], changes: [], suggestions: [], reply: outcome.join('\n') };
  return { ok: true, subtype: 'success', sessionId: 's1', costUsd: 0.1, numTurns: 1, durationMs: 1, text: '', structuredOutput, errors: [], exitCode: 0, timedOut: false, aborted: false };
};

describe('acting in a conversation', () => {
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'orc-actions-'));
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  const say = async (claude: TurnDeps['claude'], approve?: Approve) => {
    const deps: TurnDeps = { home, harnessRoot: root, config: ConfigSchema.parse({}), personalSkills: [], claude, conversations: new ConversationStore(home), now: () => new Date() };
    const opened = openTurn(deps, deps.conversations.create('commita'));
    const done = await runTurn(deps, opened.id, undefined, approve);
    return done.messages.at(-1) as ConversationAnswer;
  };

  it('runs what the developer allows, and records how each one ended', async () => {
    const answer = await say(acting('git commit', 'falha', 'git push'), async (action) => action.detail !== 'git push');
    expect(answer.actions.map((a) => [a.detail, a.status])).toEqual([['git commit', 'done'], ['falha', 'failed'], ['git push', 'refused']]);
    expect(answer.text).toContain('git push: The developer did not allow this.');
  });

  it('does nothing when there is nobody to ask', async () => {
    expect((await say(acting('git commit'))).actions).toMatchObject([{ status: 'refused' }]);
  });

  it('opens a conversation from before it could act', () => {
    const old = { role: 'assistant', at: '2026-12-29T12:00:00Z', ended_at: null, status: 'done', text: 'x', error: null, sources: [], missing: [], suggestions: [], changes: [], model: 'm', cost_usd: 0 };
    const parsed = ConversationSchema.parse({ id: '1', title: 't', created_at: old.at, updated_at: old.at, session_id: null, messages: [old] });
    expect(parsed.messages[0]).toMatchObject({ actions: [] });
  });
});

describe('deciding in the panel', () => {
  const HOST = '127.0.0.1:4317';
  const TOKEN = 'c'.repeat(32);
  let home: string;
  let repo: string;
  let env: Env;
  let app: ReturnType<typeof createApp>;

  const call = (path: string, body?: unknown, token = TOKEN) =>
    app.request(`http://${HOST}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      headers: { host: HOST, 'x-orc-token': token, 'content-type': 'application/json' },
    });
  const view = async (id: string) => (await (await call(`/api/conversations/${id}`)).json()) as ConversationView;
  const statuses = async (id: string) => ((await view(id)).messages.at(-1) as ConversationAnswer).actions.map((a) => a.status);
  const until = async (check: () => Promise<boolean>) => {
    for (let i = 0; i < 300; i++) {
      if (await check()) return;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error('it never happened');
  };
  const start = async (...commands: string[]) => {
    env.claude = acting(...commands);
    app = createApp({ env, port: 4317, token: TOKEN });
    const { id } = (await (await call('/api/conversations', { text: 'commita' })).json()) as ConversationView;
    await until(async () => (await statuses(id)).includes('waiting'));
    return id;
  };
  const decide = (id: string, action: string, decision: string) => call(`/api/conversations/${id}/actions/${action}`, { decision });

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'orc-actions-server-'));
    addRepo(home, (repo = makeRepo({ 'README.md': '# app\n' })), new Date('2026-12-01T00:00:00Z'));
    env = { home, harnessRoot: root, config: ConfigSchema.parse({ notifications: false }), store: new RunStore(join(home, 'runs')), claude: acting(), print: () => {}, now: () => new Date('2026-12-30T12:00:00Z') };
  });
  afterEach(() => {
    for (const dir of [home, repo]) rmSync(dir, { recursive: true, force: true });
  });

  it('holds the answer until the click, one action at a time', async () => {
    const id = await start('git add -A', 'git commit');
    expect(await (await call('/api/conversations')).json() as ConversationSummary[]).toMatchObject([{ active: true, waiting: true }]);
    expect((await decide(id, 't0', 'allow')).status).toBe(200);
    await until(async () => (await statuses(id)).length === 2);
    expect(await statuses(id)).toEqual(['done', 'waiting']);
    expect((await decide(id, 't0', 'allow')).status).toBe(409);
    await decide(id, 't1', 'refuse');
    await until(async () => !(await view(id)).active);
    expect(await statuses(id)).toEqual(['done', 'refused']);
  });

  it('"everything until it finishes" covers this answer, but still asks for a push', async () => {
    const id = await start('git add -A', 'git commit', 'git push');
    await decide(id, 't0', 'allow_all');
    await until(async () => (await statuses(id)).length === 3);
    expect(await statuses(id)).toEqual(['done', 'done', 'waiting']);
    await decide(id, 't2', 'allow');
    await until(async () => !(await view(id)).active);
    await call(`/api/conversations/${id}/messages`, { text: 'de novo' });
    await until(async () => (await statuses(id)).includes('waiting'));
    expect(await statuses(id)).toEqual(['waiting']);
  });

  it('stopping the answer runs nothing that was waiting', async () => {
    const id = await start('git commit');
    await call(`/api/conversations/${id}/abort`, {});
    await until(async () => !(await view(id)).active);
    expect(await statuses(id)).toEqual(['skipped']);
    expect((await decide(id, 't0', 'allow')).status).toBe(409);
  });

  it('refuses a decision without the token, of another kind, or with a path as id', async () => {
    const id = await start('git commit');
    expect((await call(`/api/conversations/${id}/actions/t0`, { decision: 'allow' }, 'x')).status).toBe(401);
    expect((await decide(id, 't0', 'yes')).status).toBe(400);
    expect((await decide(id, '..%2Ft0', 'allow')).status).toBe(404);
    expect((await decide('0099', 't0', 'allow')).status).toBe(404);
    expect(await statuses(id)).toEqual(['waiting']);
    await call(`/api/conversations/${id}/abort`, {});
    await until(async () => !(await view(id)).active);
  });
});

describe('a conversation that goes on', () => {
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'orc-goes-on-'));
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  // Claude Code reports, for a resumed session, the total since it began.
  const talk = async (totals: (number | null)[]) => {
    const seen: RunnerOptions[] = [];
    const claude: TurnDeps['claude'] = async (options) => {
      const total = totals[seen.length] ?? null;
      seen.push(options);
      const result = await acting()(options);
      return total === null ? { ...result, ok: false, subtype: 'aborted', aborted: true, costUsd: 0 } : { ...result, costUsd: total };
    };
    const deps: TurnDeps = { home, harnessRoot: root, config: ConfigSchema.parse({}), personalSkills: [], claude, conversations: new ConversationStore(home), now: () => new Date() };
    let conversation = deps.conversations.create('oi');
    for (const index of totals.keys()) {
      conversation = openTurn(deps, conversation, index ? 'e agora?' : undefined);
      conversation = await runTurn(deps, conversation.id);
    }
    return { seen, costs: conversation.messages.flatMap((m) => (m.role === 'assistant' ? [m.cost_usd] : [])) };
  };

  it('sends the current instructions on every message, not those of the first one', async () => {
    const { seen } = await talk([0.4, 0.5]);
    expect(seen[1]?.resume).toBe('s1');
    for (const options of seen) expect(buildArgs(options).join(' ')).toContain('--system-prompt-snapshot off');
    expect(buildArgs({ cwd: '/', prompt: 'x', model: 'm', maxBudgetUsd: 1, resume: 's1' })).not.toContain('--system-prompt-snapshot');
  });

  it('charges each message only its own cost, and a stopped one to the next', async () => {
    const { costs } = await talk([0.4, 0.5, null, 0.9]);
    expect(costs[0]).toBeCloseTo(0.4);
    expect(costs[1]).toBeCloseTo(0.1);
    expect(costs[2]).toBeNull();
    expect(costs[3]).toBeCloseTo(0.4);
  });
});
