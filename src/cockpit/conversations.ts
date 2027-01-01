import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ConversationSchema, parseArtifact, type Conversation, type ConversationAnswer } from '../config/schemas.js';
import { writeFileAtomic } from '../maestro/run-store.js';

const FILE = /^(\d+)\.json$/;
const TITLE_CHARS = 80;

export function titleOf(text: string): string {
  const line = text.trim().split('\n')[0]!.replace(/\s+/g, ' ').trim();
  return line.length <= TITLE_CHARS ? line : `${line.slice(0, TITLE_CHARS - 1).trimEnd()}…`;
}

export const lastAnswer = (conversation: Conversation): ConversationAnswer | undefined =>
  conversation.messages.findLast((message): message is ConversationAnswer => message.role === 'assistant');

// One file per conversation, on this machine only: ~/.orchestrator/conversations/<id>.json.
export class ConversationStore {
  private readonly dir: string;

  constructor(
    home: string,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.dir = join(home, 'conversations');
  }

  private ids(): string[] {
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir).flatMap((name) => FILE.exec(name)?.[1] ?? []);
  }

  private path(id: string): string {
    return join(this.dir, `${id}.json`);
  }

  has(id: string): boolean {
    return /^\d+$/.test(id) && existsSync(this.path(id));
  }

  load(id: string): Conversation {
    return parseArtifact(ConversationSchema, JSON.parse(readFileSync(this.path(id), 'utf8')), `conversations/${id}.json`);
  }

  save(conversation: Conversation): Conversation {
    const next = parseArtifact(ConversationSchema, { ...conversation, updated_at: this.now().toISOString() }, `conversations/${conversation.id}.json`);
    mkdirSync(this.dir, { recursive: true });
    writeFileAtomic(this.path(next.id), `${JSON.stringify(next, null, 2)}\n`);
    return next;
  }

  // Newest first. A damaged file is left out instead of hiding every other conversation.
  list(): Conversation[] {
    return this.ids()
      .flatMap((id) => {
        try {
          return [this.load(id)];
        } catch {
          return [];
        }
      })
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  }

  create(text: string): Conversation {
    const id = String(Math.max(0, ...this.ids().map(Number)) + 1).padStart(4, '0');
    const at = this.now().toISOString();
    return this.save({ id, title: titleOf(text), created_at: at, updated_at: at, session_id: null, session_cost_usd: 0, messages: [{ role: 'user', at, text }] });
  }

  // The run a suggested change became, so the conversation links to it. False when there is no such change.
  linkRun(id: string, message: number, change: number, runId: string): boolean {
    const conversation = this.load(id);
    const answer = conversation.messages[message];
    const target = answer?.role === 'assistant' ? answer.changes[change] : undefined;
    if (!target) return false;
    target.run_id = runId;
    this.save(conversation);
    return true;
  }
}
