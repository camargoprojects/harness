import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Env } from '../src/cli/commands.js';
import { ConversationStore, titleOf } from '../src/cockpit/conversations.js';
import { answer as mcpAnswer } from '../src/cockpit/mcp.js';
import { MAX_ANSWER_CHARS, gitProblem, githubProblem, runSource } from '../src/cockpit/sources.js';
import { openTurn, readAnswer, runTurn, sourceOf, sourcesBlock, type TurnDeps } from '../src/cockpit/turn.js';
import { assembleCockpit } from '../src/config/assembler.js';
import { ConfigSchema } from '../src/config/config.js';
import { addRepo } from '../src/config/repos.js';
import type { Conversation, ConversationAnswer, RepoEntry, Run } from '../src/config/schemas.js';
import { RunStore } from '../src/maestro/run-store.js';
import type { RunnerOptions, RunnerResult } from '../src/runner/gate-runner.js';
import { buildArgs } from '../src/runner/gate-runner.js';
import { createApp } from '../src/server/app.js';
import { costSummary, type CostSummary } from '../src/server/costs.js';
import type { ConversationSummary, ConversationView } from '../src/server/conversations.js';
import { makeRepo } from './helpers/git-repo.js';

const root = fileURLToPath(new URL('..', import.meta.url));

describe('conversation sources: only commands that read', () => {
  it.each([
    [['issue', 'list', '--state', 'open', '--limit', '200', '--json', 'number,title']],
    [['pr', 'diff', '12']],
    [['run', 'view', '99', '--log-failed']],
    [['search', 'issues', 'paginação', '--repo', 'a/b']],
    [['api', 'repos/a/b/milestones', '--paginate', '--jq', '.[].title']],
    [['api', 'search/issues?q=repo:a/b', '-q', '.items']],
  ])('gh %j runs', (args) => expect(githubProblem(args)).toBeNull());

  it.each([
    [['issue', 'create', '--title', 'x']],
    [['issue', 'close', '1']],
    [['pr', 'merge', '1']],
    [['pr', 'checkout', '1']],
    [['repo', 'delete', 'a/b']],
    [['run', 'rerun', '1']],
    [['auth', 'token']],
    [['--repo', 'a/b', 'issue', 'list']],
    [['constructor', 'list']],
    [[]],
    [['api', 'repos/a/b/issues', '-f', 'title=x']],
    [['api', 'repos/a/b/issues/1', '-X', 'DELETE']],
    [['api', 'repos/a/b/issues', '--input', 'x.json']],
    [['api', '--method=POST', 'repos/a/b/issues']],
    [['api', 'graphql']],
    [['api', 'https://example.com/']],
    [['api', 'repos/a/b', '--jq', '.x', '--method', 'PATCH']],
  ])('gh %j is refused', (args) => expect(githubProblem(args)).not.toBeNull());

  it.each([
    [['log', '--oneline', '-30', 'main..HEAD']],
    [['log', '-S', 'nome', '--', 'src/a.ts']],
    [['show', 'HEAD~2:src/a.ts']],
    [['diff', 'main...feat/x', '--stat']],
    [['for-each-ref', '--contains', 'HEAD', '--format=%(refname:short)']],
  ])('git %j runs', (args) => expect(gitProblem(args)).toBeNull());

  it.each([
    [['commit', '-m', 'x']],
    [['push']],
    [['checkout', 'main']],
    [['branch', '-D', 'x']],
    [['config', 'user.name', 'x']],
    [['-c', 'core.pager=x', 'log']],
    [['log', '--output=/tmp/x']],
    [['log', '--output', 'x']],
    [['shortlog', '--outp=x']],
    [['diff', '--no-index', 'a', 'b']],
    [['diff', '--no-ind', 'a', 'b']],
    [['diff', '/etc/hosts', 'README.md']],
    [['diff', '../outra/a.ts', 'README.md']],
    [['blame', '--contents', 'x', 'README.md']],
    [['log', '-p', '--ext-diff']],
  ])('git %j is refused', (args) => expect(gitProblem(args)).not.toBeNull());

  it('runs without a shell and returns what the command printed, or why it was refused', async () => {
    const repo = makeRepo({ 'README.md': '# app\n' });
    try {
      expect(await runSource('git', repo, ['log', '--format=%s'])).toEqual({ ok: true, text: 'initial' });
      const target = join(repo, 'criado');
      expect((await runSource('git', repo, ['log', `--format=format:$(touch ${target})`])).ok).toBe(true);
      expect((await runSource('git', repo, ['commit', '--allow-empty', '-m', 'x'])).ok).toBe(false);
      expect((await runSource('git', repo, ['show', 'nao-existe'])).ok).toBe(false);
      expect(existsSync(target)).toBe(false);
      writeFileSync(join(repo, 'README.md'), 'x'.repeat(MAX_ANSWER_CHARS + 500));
      const long = await runSource('git', repo, ['diff']);
      expect(long.text).toContain('[cut here:');
      expect(long.text.length).toBeLessThan(MAX_ANSWER_CHARS + 300);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});

describe('conversation sources server (MCP)', () => {
  const repo: RepoEntry = { id: 'loja', name: 'loja', aliases: [], path: '/r/loja', remote: null, added_at: '2026-12-01T00:00:00Z' };
  const ran: unknown[] = [];
  const say = (message: object) =>
    mcpAnswer(
      message,
      () => [repo],
      (tool, cwd, args) => {
        ran.push([tool, cwd, args]);
        if (args[0] === 'boom') throw new Error('quebrou');
        return Promise.resolve({ ok: true, text: 'saída' });
      },
    );
  const callTool = (name: string, args: unknown) => say({ id: 1, method: 'tools/call', params: { name, arguments: args } }) as Promise<{ result: { isError: boolean; content: { text: string }[] } }>;

  it('answers the handshake, lists two read-only tools and stays silent on notifications', async () => {
    expect(await say({ id: 0, method: 'initialize', params: { protocolVersion: '2025-03-26' } })).toMatchObject({ id: 0, result: { protocolVersion: '2025-03-26', capabilities: { tools: {} } } });
    expect(await say({ method: 'notifications/initialized' })).toBeNull();
    const list = (await say({ id: 1, method: 'tools/list' })) as { result: { tools: { name: string; annotations: object }[] } };
    expect(list.result.tools.map((t) => [t.name, t.annotations])).toEqual([
      ['github', { readOnlyHint: true }],
      ['git', { readOnlyHint: true }],
    ]);
    expect(await say({ id: 2, method: 'resources/list' })).toMatchObject({ error: { code: -32601 } });
  });

  it('runs a tool in the folder of a registered repository only', async () => {
    ran.length = 0;
    expect((await callTool('git', { repo: 'loja', args: ['log'] })).result).toEqual({ content: [{ type: 'text', text: 'saída' }], isError: false });
    expect((await callTool('git', { repo: '/etc', args: ['log'] })).result.isError).toBe(true);
    expect((await callTool('git', { repo: 'loja', args: 'log' })).result.isError).toBe(true);
    expect((await callTool('rm', { repo: 'loja', args: ['log'] })).result.isError).toBe(true);
    expect(ran).toEqual([['git', '/r/loja', ['log']]]);
    expect((await callTool('git', { repo: 'loja', args: ['boom'] })).result).toEqual({ content: [{ type: 'text', text: 'quebrou' }], isError: true });
  });
});

// A session that answers with `output` after the given tool calls; `seen` keeps the options of every session.
interface Script {
  output?: unknown;
  tools?: { name: string; input: object; ok?: boolean }[];
  result?: Partial<RunnerResult>;
  extraTool?: string;
}
function fakeClaude(script: (options: RunnerOptions, call: number) => Script, seen: RunnerOptions[] = []) {
  return async (options: RunnerOptions): Promise<RunnerResult> => {
    seen.push(options);
    const { output, tools = [], result = {}, extraTool } = script(options, seen.length);
    options.onMessage?.({
      type: 'system',
      subtype: 'init',
      session_id: `s${seen.length}`,
      tools: [...(options.tools ?? []), ...(options.mcpConfig ? (options.allowedTools ?? []) : []), 'StructuredOutput', ...(extraTool ? [extraTool] : [])],
      mcp_servers: options.mcpConfig ? [{ name: 'sources', status: 'connected' }] : [],
      plugins: (options.pluginDirs ?? []).map((dir) => ({ name: dir.endsWith('orchestrator-core') ? 'orchestrator-core' : 'flavor-node' })),
      skills: [],
    });
    tools.forEach((tool, i) => {
      options.onMessage?.({ type: 'assistant', message: { content: [{ type: 'tool_use', id: `t${i}`, name: tool.name, input: tool.input }] } });
      options.onMessage?.({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: `t${i}`, is_error: tool.ok === false }] } });
    });
    await new Promise((resolve) => setImmediate(resolve));
    const aborted = !!options.signal?.aborted;
    return {
      ok: !aborted,
      subtype: aborted ? 'aborted' : 'success',
      sessionId: `s${seen.length}`,
      costUsd: aborted ? 0 : 0.2,
      numTurns: 1,
      durationMs: 1,
      text: '',
      ...(output === undefined ? {} : { structuredOutput: output }),
      errors: [],
      exitCode: 0,
      timedOut: false,
      aborted,
      ...result,
    };
  };
}

const reply = (text: string, over: object = {}) => ({ missing: [], changes: [], suggestions: [], reply: text, ...over });

describe('conversation turn', () => {
  let home: string;
  let repo: string;
  let id: string;
  let path: string;
  const seen: RunnerOptions[] = [];
  const deps = (script: Parameters<typeof fakeClaude>[0], now = '2026-12-29T15:00:00Z'): TurnDeps => ({
    home,
    harnessRoot: root,
    config: ConfigSchema.parse({}),
    personalSkills: [],
    claude: fakeClaude(script, seen),
    conversations: new ConversationStore(home, () => new Date(now)),
    now: () => new Date(now),
  });
  const say = async (d: TurnDeps, text: string, conversation?: string): Promise<Conversation> => {
    const current = conversation ? d.conversations.load(conversation) : d.conversations.create(text);
    openTurn(d, current, conversation ? text : undefined);
    return runTurn(d, current.id);
  };
  const last = (conversation: Conversation) => conversation.messages.at(-1) as ConversationAnswer;

  beforeEach(() => {
    seen.length = 0;
    home = mkdtempSync(join(tmpdir(), 'orc-cockpit-'));
    const added = addRepo(home, (repo = makeRepo({ 'src/a.ts': 'x\n' })), new Date('2026-12-01T00:00:00Z')).repo;
    id = added.id;
    // The registry keeps the real path, which is what the session is told (macOS links /var to /private/var).
    path = added.path;
  });
  afterEach(() => {
    for (const dir of [home, repo]) rmSync(dir, { recursive: true, force: true });
  });

  it('answers any request without a run and records what it consulted', async () => {
    const done = await say(
      deps(() => ({
        output: reply('1. Primeiro o login', { missing: ['O quadro do projeto: sem acesso.'], suggestions: [{ label: 'Só uma semana', text: 'e se eu tiver só uma semana?' }] }),
        tools: [
          { name: 'mcp__sources__github', input: { repo: id, args: ['issue', 'list', '--limit', '100'] } },
          { name: 'Read', input: { file_path: join(path, 'src/a.ts') } },
          { name: 'Read', input: { file_path: join(path, 'src/a.ts') } },
          { name: 'mcp__sources__github', input: { repo: id, args: ['issue', 'close', '1'] }, ok: false },
        ],
      })),
      'monta um roteiro para lançar a v1',
    );
    expect(last(done)).toMatchObject({ status: 'done', text: '1. Primeiro o login', cost_usd: 0.2, missing: ['O quadro do projeto: sem acesso.'], changes: [] });
    expect(last(done).sources.map((s) => [s.kind, s.label.replace(id, 'loja'), s.ok])).toEqual([
      ['github', 'gh issue list --limit 100 (loja)', true],
      ['file', 'loja/src/a.ts', true],
      ['github', 'gh issue close 1 (loja)', false],
    ]);
    expect(new RunStore(join(home, 'runs')).nextRunId()).toBe('0001');
  });

  it('reads freely only in the registered repositories and runs; everything that acts goes through a question', async () => {
    await say(deps(() => ({ output: reply('ok') })), 'como está o projeto?');
    const [options] = seen;
    expect(options?.tools).toEqual(['Read', 'Edit', 'Write', 'Grep', 'Glob', 'Bash', 'WebSearch', 'WebFetch']);
    expect(options?.allowedTools).toEqual(['mcp__sources__github', 'mcp__sources__git', 'WebSearch']);
    expect(options?.permissionMode).toBe('default');
    expect(options?.settings).toMatchObject({ permissions: { ask: ['Bash'] } });
    expect(options?.onPermission).toBeTypeOf('function');
    expect(options?.addDirs).toHaveLength(2);
    expect(options?.addDirs?.[1]).toBe(join(home, 'runs'));
    expect(options?.disallowedTools).toContain('Read(//**/.env)');
    expect(options?.cwd).toBe(join(home, 'cockpit'));
    expect(options?.maxBudgetUsd).toBe(1);
    expect(buildArgs(options!)).toEqual(expect.arrayContaining(['--strict-mcp-config', '--add-dir', join(home, 'runs')]));
  });

  it('continues the same session, without repeating the conversation', async () => {
    const d = deps((_, call) => ({ output: reply(call === 1 ? 'Plano A' : 'Plano B') }));
    const first = await say(d, 'plano de estudo para o time');
    const second = await say(d, 'tira o segundo item', first.id);
    expect(seen[1]?.resume).toBe('s1');
    expect(seen[1]?.prompt).toMatch(/^tira o segundo item\n/);
    expect(seen[1]?.prompt).not.toContain('Plano A');
    expect(second.messages.map((m) => m.text)).toEqual(['plano de estudo para o time', 'Plano A', 'tira o segundo item', 'Plano B']);
    expect(second.session_id).toBe('s2');
  });

  it('starts over with the transcript when the session is gone, so nothing is repeated by the developer', async () => {
    const d = deps((options) =>
      options.resume
        ? { result: { ok: false, subtype: 'no_result', costUsd: 0, errors: ['No conversation found with session ID: s1'] } }
        : { output: reply('Plano A') },
    );
    const first = await say(d, 'plano de estudo para o time');
    const second = await say(d, 'tira o segundo item', first.id);
    expect(seen).toHaveLength(3);
    expect(seen[2]?.prompt).toContain('### You\nPlano A');
    expect(seen[2]?.prompt).toContain('tira o segundo item');
    expect(last(second).status).toBe('done');
  });

  it('says so when it reaches the cap of a message, and keeps the session to go on', async () => {
    const done = await say(deps(() => ({ result: { ok: false, subtype: 'error_max_budget_usd', costUsd: 1.02 } })), 'compare tudo');
    expect(last(done)).toMatchObject({ status: 'limit', cost_usd: 1.02 });
    expect(last(done).error).toContain('US$ 1,00');
    expect(done.session_id).toBe('s1');
  });

  it('records a stop, a failure and an isolation violation in the conversation, never throwing', async () => {
    const d = deps(() => ({ output: reply('tarde demais') }));
    const conversation = openTurn(d, d.conversations.create('oi'));
    const stopped = await runTurn(d, conversation.id, AbortSignal.abort());
    expect(last(stopped)).toMatchObject({ status: 'stopped', cost_usd: null });

    const failed = await say(deps(() => ({ result: { ok: false, subtype: 'success', errors: ['usage limit reached'] } })), 'oi');
    expect(last(failed)).toMatchObject({ status: 'failed' });
    expect(last(failed).error).toContain('usage limit reached');

    const leaked = await say(deps(() => ({ output: reply('x'), extraTool: 'CronCreate' })), 'oi');
    expect(last(leaked)).toMatchObject({ status: 'failed', text: '' });
    expect(last(leaked).error).toContain('unexpected tool: CronCreate');
  });

  it('closes an answer the panel left halfway before asking again', async () => {
    const d = deps(() => ({ output: reply('agora sim') }));
    const cut = openTurn(d, d.conversations.create('oi'));
    const done = await say(d, 'continua', cut.id);
    expect(done.messages.map((m) => (m.role === 'assistant' ? m.status : m.text))).toEqual(['oi', 'stopped', 'continua', 'done']);
  });
});

describe('conversation answer and sources', () => {
  const repos: RepoEntry[] = [
    { id: 'loja', name: 'loja', aliases: ['ecommerce'], path: '/r/loja', remote: 'github.com/a/loja', added_at: '2026-12-01T00:00:00Z' },
    { id: 'loja-app', name: 'loja-app', aliases: [], path: '/r/loja/app', remote: null, added_at: '2026-12-01T00:00:00Z' },
  ];

  it('drops only what is invalid: a bad item, too many items, a repository that is not registered', () => {
    const change = { repo: 'loja', kind: 'feature', title: 'Paginação', request: 'Adicionar paginação em /users' };
    const answered = readAnswer(
      {
        text: '',
        structuredOutput: reply('Resposta', {
          changes: [change, { ...change, repo: 'outra' }, { ...change, kind: 'apagar' }],
          suggestions: [1, 2, 3, 4].map((n) => ({ label: `L${n}`, text: `T${n}` })),
          missing: 'nada',
        }),
      },
      repos,
    );
    expect(answered.text).toBe('Resposta');
    expect(answered.changes).toEqual([{ ...change, run_id: null }]);
    expect(answered.suggestions).toHaveLength(3);
    expect(answered.missing).toEqual([expect.stringContaining('“outra”')]);
  });

  it('hears a model that answered in plain text', () => {
    expect(readAnswer({ text: 'Só texto' }, repos)).toEqual({ text: 'Só texto', missing: [], suggestions: [], changes: [] });
  });

  it('names a source by the deepest repository, a run or the command', () => {
    const of = (name: string, input: object) => sourceOf(name, input, repos, '/h')?.label;
    expect(of('Read', { file_path: '/r/loja/app/x.ts' })).toBe('loja-app/x.ts');
    expect(of('Read', { file_path: '/h/runs/0004/run.json' })).toBe('runs/0004/run.json');
    expect(of('Grep', { pattern: 'rota', path: '/r/loja/src' })).toBe('rota em loja/src');
    expect(of('mcp__sources__git', { repo: 'loja', args: ['log', '-5'] })).toBe('git log -5 (loja)');
    expect(of('StructuredOutput', {})).toBeUndefined();
  });

  it('tells the session where to look, with the product and aliases, and never what to do', () => {
    const block = sourcesBlock(repos, '/h', root);
    expect(block).toContain('`loja`: folder /r/loja; GitHub github.com/a/loja; also called ecommerce');
    expect(block).toContain('/h/runs/<number>/');
    expect(sourcesBlock([], '/h', root)).toContain('none yet');
  });

  it('titles a conversation by its first line', () => {
    expect(titleOf('  monta um plano\ncom detalhes')).toBe('monta um plano');
    expect(titleOf('a'.repeat(200))).toHaveLength(80);
  });

  it('uses the model and the cap of config.yaml', () => {
    const config = ConfigSchema.parse({ cockpit_model: 'outro-modelo', budget: { message_usd: 0.5 } });
    const server = { name: 'sources', command: 'node', args: ['x'], env: {}, tools: ['github'] };
    const { options } = assembleCockpit({ cwd: '/c', prompt: 'p', sources: 's', readDirs: [], server, jsonSchema: {} }, { config, harnessRoot: root, personalSkills: [] });
    expect([options.model, options.maxBudgetUsd]).toEqual(['outro-modelo', 0.5]);
    expect(options.appendSystemPrompt).toMatch(/^You are the engineer the developer talks to/);
  });
});

describe('conversations in the panel server', () => {
  const HOST = '127.0.0.1:4317';
  const TOKEN = 'b'.repeat(32);
  let home: string;
  let repo: string;
  let env: Env;
  let release: () => void;

  const call = (app: ReturnType<typeof createApp>, path: string, body?: unknown) =>
    app.request(`http://${HOST}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      headers: { host: HOST, 'x-orc-token': TOKEN, 'content-type': 'application/json' },
    });
  const read = async <T,>(response: Response | Promise<Response>) => (await (await response).json()) as T;
  const until = async (check: () => boolean | Promise<boolean>) => {
    for (let i = 0; i < 300; i++) {
      if (await check()) return;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error('it never happened');
  };
  const settled = (app: ReturnType<typeof createApp>, id: string) => until(async () => !(await read<ConversationView>(call(app, `/api/conversations/${id}`))).active);

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'orc-cockpit-server-'));
    repo = makeRepo({ 'package.json': '{}', 'README.md': '# app\n' });
    execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/a/loja.git'], { cwd: repo });
    addRepo(home, repo, new Date('2026-12-01T00:00:00Z'));
    release = () => {};
    env = {
      home,
      harnessRoot: root,
      config: ConfigSchema.parse({ notifications: false }),
      store: new RunStore(join(home, 'runs')),
      claude: fakeClaude(() => ({ output: reply('Resposta', { changes: [{ repo: 'loja', kind: 'feature', title: 'Paginação', request: 'Adicionar paginação' }] }) })),
      print: () => {},
      now: () => new Date('2026-12-29T12:00:00Z'),
    };
  });
  afterEach(() => {
    release();
    for (const dir of [home, repo]) rmSync(dir, { recursive: true, force: true });
  });

  it('answers in the background, lists it and counts its cost, creating no run', async () => {
    const app = createApp({ env, port: 4317, token: TOKEN });
    const created = await call(app, '/api/conversations', { text: 'o que fazer primeiro?' });
    expect(created.status).toBe(202);
    const { id, active } = await read<ConversationView>(created);
    expect(active).toBe(true);
    await settled(app, id);
    expect(await read<ConversationSummary[]>(call(app, '/api/conversations'))).toMatchObject([{ id, title: 'o que fazer primeiro?', status: 'done', active: false, cost_usd: 0.2 }]);
    expect(await read<Run[]>(call(app, '/api/runs'))).toEqual([]);
    expect(await read<CostSummary>(call(app, '/api/costs'))).toMatchObject({ month_usd: 0.2, runs_this_month: 0, conversations: { messages: 1, usd: 0.2 } });
  });

  it('refuses what it cannot take: no token, no text, an unknown id, a path as id', async () => {
    const app = createApp({ env, port: 4317, token: TOKEN });
    expect((await app.request(`http://${HOST}/api/conversations`, { headers: { host: HOST } })).status).toBe(401);
    expect((await call(app, '/api/conversations', { text: '  ' })).status).toBe(400);
    expect((await call(app, '/api/conversations/0099')).status).toBe(404);
    expect((await call(app, '/api/conversations/..%2Frepos')).status).toBe(404);
    expect((await call(app, '/api/conversations/0099/messages', { text: 'oi' })).status).toBe(404);
  });

  it('takes one message at a time, stops on request and holds the shutdown meanwhile', async () => {
    const waiting = new Promise<void>((resolve) => (release = resolve));
    const quick = env.claude;
    env.claude = async (options) => {
      await Promise.race([waiting, new Promise<void>((resolve) => options.signal?.addEventListener('abort', () => resolve()))]);
      return quick(options);
    };
    const app = createApp({ env, port: 4317, token: TOKEN, shutdown: () => {} });
    const { id } = await read<ConversationView>(call(app, '/api/conversations', { text: 'oi' }));
    expect((await call(app, `/api/conversations/${id}/messages`, { text: 'e aí?' })).status).toBe(409);
    expect((await call(app, '/api/shutdown', {})).status).toBe(409);
    expect((await call(app, `/api/conversations/${id}/abort`, {})).status).toBe(202);
    await settled(app, id);
    const view = await read<ConversationView>(call(app, `/api/conversations/${id}`));
    expect(view.messages.at(-1)).toMatchObject({ status: 'stopped' });
    expect((await call(app, '/api/shutdown', {})).status).toBe(202);
  });

  it('shows an answer cut by a restart as stopped', async () => {
    const store = new ConversationStore(home, env.now);
    const cut = openTurn({ conversations: store, config: env.config, now: env.now }, store.create('oi'));
    const view = await read<ConversationView>(call(createApp({ env, port: 4317, token: TOKEN }), `/api/conversations/${cut.id}`));
    expect(view).toMatchObject({ active: false, messages: [{ role: 'user' }, { status: 'stopped' }] });
  });

  it('links the run a confirmed change became', async () => {
    const app = createApp({ env, port: 4317, token: TOKEN, driveFn: async (_, runId) => env.store.load(runId) });
    const { id } = await read<ConversationView>(call(app, '/api/conversations', { text: 'adiciona paginação' }));
    await settled(app, id);
    const run = await read<Run>(call(app, '/api/runs', { prompt: 'Adicionar paginação', chosen: 'loja', pipeline: 'feature', from: { conversation: id, message: 1, change: 0 } }));
    expect(run.run_id).toBe('0001');
    const view = await read<ConversationView>(call(app, `/api/conversations/${id}`));
    expect(view.messages[1]).toMatchObject({ changes: [{ repo: 'loja', run_id: '0001' }] });
  });

  it('a plan run whose request is not a code change stops with the reason and writes no plan', async () => {
    env.claude = fakeClaude((options) => ({
      output: options.appendSystemPrompt?.startsWith('You are the request classifier')
        ? { mode: 'quick', reason: 'small' }
        : { not_a_change: 'O pedido é uma pergunta sobre prioridades.', summary: '', acceptance_criteria: [], subtasks: [], risks: [] },
    }));
    const app = createApp({ env, port: 4317, token: TOKEN });
    const { run_id } = await read<Run>(call(app, '/api/runs', { prompt: 'quais issues fazer primeiro?', chosen: 'loja', pipeline: 'plan-only' }));
    await until(() => env.store.load(run_id).status !== 'running' && env.store.load(run_id).status !== 'queued');
    expect(env.store.load(run_id)).toMatchObject({ status: 'awaiting_human', pause: { kind: 'not_a_change', reason: 'O pedido é uma pergunta sobre prioridades.' } });
    expect(env.store.listArtifacts(run_id)).not.toContain('plan.json');
  });
});

describe('cost of conversations', () => {
  it('counts the messages of the month by when they were answered', () => {
    const message = (at: string, cost_usd: number | null) =>
      ({ role: 'assistant', at, ended_at: at, status: 'done', text: 'x', error: null, sources: [], missing: [], suggestions: [], changes: [], model: 'forte', cost_usd }) as const;
    const conversation = { messages: [message('2026-11-30T10:00:00Z', 5), message('2026-12-02T10:00:00Z', 0.3), message('2026-12-03T10:00:00Z', null)] } as unknown as Conversation;
    const summary = costSummary([], new Date('2026-12-10T00:00:00Z'), [conversation]);
    expect(summary.conversations).toEqual({ messages: 2, usd: 0.3 });
    expect(summary.month_usd).toBeCloseTo(0.3);
    expect(summary.by_model).toEqual({ forte: 0.3 });
  });
});

describe('cockpit prompt', () => {
  it('holds no recipe for a kind of request', () => {
    const text = readFileSync(join(root, 'plugins/orchestrator-core/agents/cockpit.md'), 'utf8');
    expect(text).not.toMatch(/gh issue|--label|milestone/i);
    expect(text).toContain('There is no list of supported requests');
  });
});
