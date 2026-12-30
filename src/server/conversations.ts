import type { Context, Hono } from 'hono';
import { z } from 'zod';
import type { Env } from '../cli/commands.js';
import { settled } from '../cockpit/actions.js';
import { ConversationStore, lastAnswer } from '../cockpit/conversations.js';
import { openTurn, runTurn, type TurnDeps } from '../cockpit/turn.js';
import { personalSkillNames } from '../config/assembler.js';
import type { Conversation, ConversationAction, ConversationAnswer } from '../config/schemas.js';

export type ConversationView = Conversation & { active: boolean };

// One line of the list in the panel's sidebar.
export interface ConversationSummary {
  id: string;
  title: string;
  updated_at: string;
  status: ConversationAnswer['status'];
  active: boolean;
  // Stopped until the developer allows or refuses something.
  waiting: boolean;
  cost_usd: number;
}

const CONVERSATION_ID = /^\d+$/;
const ACTION_ID = /^[\w-]{1,100}$/;
const MAX_MESSAGE_CHARS = 20_000;
const MessageSchema = z.strictObject({ text: z.string().trim().min(1).max(MAX_MESSAGE_CHARS) });
// allow_all: this one and whatever else the same answer needs, except what always asks.
const DecisionSchema = z.strictObject({ decision: z.enum(['allow', 'allow_all', 'refuse']) });
export type ActionDecision = z.infer<typeof DecisionSchema>['decision'];

interface ActiveTurn {
  controller: AbortController;
  allowAll: boolean;
  waiting: Map<string, { action: ConversationAction; answer: (allowed: boolean) => void }>;
}

export const conversationCost = (conversation: Conversation): number =>
  conversation.messages.reduce((sum, message) => sum + (message.role === 'assistant' ? (message.cost_usd ?? 0) : 0), 0);

// Answers in progress in this server: one per conversation, each stopped through its own signal.
export class Turns {
  readonly store: ConversationStore;
  private readonly active = new Map<string, ActiveTurn>();
  private readonly deps: TurnDeps;

  constructor(env: Env) {
    this.store = new ConversationStore(env.home, env.now);
    this.deps = {
      home: env.home,
      harnessRoot: env.harnessRoot,
      config: env.config,
      claude: env.claude,
      personalSkills: personalSkillNames(),
      conversations: this.store,
      now: env.now,
    };
  }

  activeId(): string | undefined {
    return this.active.keys().next().value;
  }

  isActive(id: string): boolean {
    return this.active.has(id);
  }

  start(conversation: Conversation, text?: string): void {
    const turn: ActiveTurn = { controller: new AbortController(), allowAll: false, waiting: new Map() };
    openTurn(this.deps, conversation, text);
    this.active.set(conversation.id, turn);
    const approve = (action: ConversationAction) =>
      turn.allowAll && !action.always_asks ? Promise.resolve(true) : new Promise<boolean>((answer) => turn.waiting.set(action.id, { action, answer }));
    runTurn(this.deps, conversation.id, turn.controller.signal, approve)
      .catch((error: unknown) => {
        // A failed answer is recorded in the conversation; what reaches here is its file being unreadable.
        console.error(`conversation ${conversation.id}: ${error instanceof Error ? error.message : String(error)}`);
      })
      .finally(() => this.active.delete(conversation.id));
  }

  stop(id: string): boolean {
    const turn = this.active.get(id);
    turn?.controller.abort();
    return !!turn;
  }

  // False when nothing waits under this id: it was decided already, or the answer ended.
  decide(id: string, actionId: string, decision: ActionDecision): boolean {
    const turn = this.active.get(id);
    const asked = turn?.waiting.get(actionId);
    if (!turn || !asked) return false;
    if (decision === 'allow_all') turn.allowAll = true;
    const covered = decision === 'allow_all' ? [...turn.waiting.values()].filter((w) => w === asked || !w.action.always_asks) : [asked];
    for (const { action, answer } of covered) {
      turn.waiting.delete(action.id);
      answer(decision !== 'refuse');
    }
    return true;
  }

  // An answer still "working" that nobody is writing was cut by a restart of the panel: it reads as stopped.
  view(conversation: Conversation): ConversationView {
    const active = this.isActive(conversation.id);
    if (active) return { ...conversation, active };
    return { ...conversation, active, messages: conversation.messages.map((m) => (m.role === 'assistant' && m.status === 'working' ? { ...m, status: 'stopped' as const, actions: settled(m.actions) } : m)) };
  }

  summary(conversation: Conversation): ConversationSummary {
    const view = this.view(conversation);
    return {
      id: view.id,
      title: view.title,
      updated_at: view.updated_at,
      status: lastAnswer(view)?.status ?? 'stopped',
      active: view.active,
      waiting: !!this.active.get(view.id)?.waiting.size,
      cost_usd: conversationCost(view),
    };
  }
}

// Mounted by createApp after its host, origin and token checks. No route here creates a run.
export function conversationRoutes(app: Hono, turns: Turns, body: <T>(c: Context, schema: z.ZodType<T>) => Promise<T | Response>): void {
  const known = (c: Context): Conversation | undefined => {
    const id = c.req.param('id') ?? '';
    return CONVERSATION_ID.test(id) && turns.store.has(id) ? turns.store.load(id) : undefined;
  };
  const missing = (c: Context) => c.json({ error: 'conversation not found' }, 404);

  app.get('/api/conversations', (c) => c.json(turns.store.list().map((conversation) => turns.summary(conversation))));

  app.get('/api/conversations/:id', (c) => {
    const conversation = known(c);
    return conversation ? c.json(turns.view(conversation)) : missing(c);
  });

  app.post('/api/conversations', async (c) => {
    const input = await body(c, MessageSchema);
    if (input instanceof Response) return input;
    const conversation = turns.store.create(input.text);
    turns.start(conversation);
    return c.json(turns.view(turns.store.load(conversation.id)), 202);
  });

  app.post('/api/conversations/:id/messages', async (c) => {
    const input = await body(c, MessageSchema);
    if (input instanceof Response) return input;
    const conversation = known(c);
    if (!conversation) return missing(c);
    if (turns.isActive(conversation.id)) return c.json({ error: 'A resposta anterior ainda está em andamento.' }, 409);
    turns.start(conversation, input.text);
    return c.json(turns.view(turns.store.load(conversation.id)), 202);
  });

  app.post('/api/conversations/:id/actions/:action', async (c) => {
    const input = await body(c, DecisionSchema);
    if (input instanceof Response) return input;
    const conversation = known(c);
    const action = c.req.param('action');
    if (!conversation || !ACTION_ID.test(action)) return missing(c);
    if (!turns.decide(conversation.id, action, input.decision)) return c.json({ error: 'Esta ação não está mais esperando uma resposta.' }, 409);
    // The decision reaches the conversation's file right after this handler yields.
    await new Promise((resolve) => setImmediate(resolve));
    return c.json(turns.view(turns.store.load(conversation.id)));
  });

  app.post('/api/conversations/:id/abort', (c) => {
    const conversation = known(c);
    if (!conversation) return missing(c);
    turns.stop(conversation.id);
    return c.json(turns.view(turns.store.load(conversation.id)), 202);
  });
}
