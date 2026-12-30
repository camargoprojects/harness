import type { Conversation, ConversationAction, ConversationAnswer, ConversationMessage, ConversationSource } from '../../../src/config/schemas.js';
import type { Proposal } from '../../../src/cli/intent.js';
import type { ConversationSummary } from '../../../src/server/conversations.js';
import type { Tone } from './format.js';

// Different kinds of request on purpose: the harness takes any, these only show the range.
export const REQUEST_EXAMPLES = [
  'O que eu deveria fazer primeiro esta semana?',
  'Por que o último run falhou?',
  'Monta um plano para lançar a primeira versão',
  'Vale a pena trocar o Hono pelo Fastify?',
];

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const COUNTED: [ConversationSource['kind'], string, string][] = [
  ['github', 'consulta ao GitHub', 'consultas ao GitHub'],
  ['git', 'consulta ao git', 'consultas ao git'],
  ['file', 'arquivo', 'arquivos'],
  ['search', 'busca no código', 'buscas no código'],
  ['web', 'consulta à internet', 'consultas à internet'],
];

// "Consultou 2 consultas ao GitHub..." reads badly, so the line is a list after "Fontes:". Only what was really
// read counts; null when nothing was.
export function sourcesLine(sources: ConversationSource[]): string | null {
  const parts = COUNTED.flatMap(([kind, one, many]) => {
    const n = sources.filter((s) => s.kind === kind && s.ok === true).length;
    return n ? [plural(n, one, many)] : [];
  });
  return parts.length ? `Fontes: ${parts.join(', ')}` : null;
}

// What the answer in progress is doing right now.
export function workingLine(sources: ConversationSource[], actions: ConversationAction[] = []): string {
  if (actions.some((a) => a.status === 'waiting')) return 'Esperando a sua decisão';
  const running = actions.findLast((a) => a.status === 'running' && a.kind !== 'look');
  if (running) return running.title;
  const current = sources.findLast((s) => s.ok === null);
  if (!current) return sources.length || actions.length ? 'Pensando no que encontrou' : 'Entendendo o pedido';
  return { file: 'Lendo arquivos', search: 'Procurando no código', github: 'Consultando o GitHub', git: 'Consultando o histórico do git', web: 'Consultando a internet' }[current.kind];
}

const ACTION_STATUS: Record<ConversationAction['status'], { tone: Tone; label: string }> = {
  waiting: { tone: 'waiting', label: 'esperando você' },
  running: { tone: 'active', label: 'rodando' },
  done: { tone: 'good', label: 'feito' },
  failed: { tone: 'bad', label: 'falhou' },
  refused: { tone: 'neutral', label: 'você não permitiu' },
  skipped: { tone: 'neutral', label: 'não chegou a rodar' },
  stopped: { tone: 'waiting', label: 'interrompido no meio' },
};
export const actionStatus = (status: ConversationAction['status']) => ACTION_STATUS[status];

// What the answer did or tried to do. A look outside the repositories is already among the sources.
export const actionsTaken = (actions: ConversationAction[]) => actions.filter((a) => a.kind !== 'look' && a.status !== 'waiting');

// "Ações: 2 feitas, 1 com falha"; null when the answer only read.
export function actionsLine(actions: ConversationAction[]): string | null {
  const taken = actionsTaken(actions);
  const count = (wanted: ConversationAction['status'][]) => taken.filter((a) => wanted.includes(a.status)).length;
  const parts = [
    plural(count(['done']), 'feita', 'feitas'),
    plural(count(['failed']), 'com falha', 'com falha'),
    plural(count(['stopped']), 'interrompida', 'interrompidas'),
    plural(count(['refused', 'skipped']), 'não executada', 'não executadas'),
  ].filter((part) => !part.startsWith('0 '));
  return parts.length ? `Ações: ${parts.join(', ')}` : null;
}

// True when no answer up to this one read anything: it rests only on what the model already knew.
export function ungrounded(messages: ConversationMessage[], index: number): boolean {
  const answer = messages[index];
  if (answer?.role !== 'assistant' || answer.status !== 'done') return false;
  return !messages.slice(0, index + 1).some((m) => m.role === 'assistant' && (m.sources.some((s) => s.ok === true) || m.actions.some((a) => a.status === 'done')));
}

export interface AnswerNote {
  tone: Tone;
  text: string;
  // Sends this text as the next message.
  action: { label: string; text: string };
}

// An answer that did not finish says why and how to go on with one click; null for a finished one.
export function answerNote(messages: ConversationMessage[], index: number): AnswerNote | null {
  const answer = messages[index];
  if (answer?.role !== 'assistant') return null;
  const asked = messages[index - 1]?.text ?? '';
  const again = { label: 'Tentar de novo', text: asked };
  const goOn = { label: 'Continuar', text: 'Continue de onde você parou.' };
  switch (answer.status) {
    case 'working':
    case 'done':
      return null;
    case 'limit':
      return { tone: 'waiting', text: answer.error ?? 'A resposta chegou ao limite de custo por mensagem.', action: goOn };
    case 'stopped':
      return { tone: 'neutral', text: 'A resposta foi interrompida.', action: answer.sources.length || answer.actions.length ? goOn : again };
    case 'failed':
      return { tone: 'bad', text: answer.error ?? 'A resposta falhou.', action: again };
  }
}

export const conversationCost = (conversation: Pick<Conversation, 'messages'>): number =>
  conversation.messages.reduce((sum, m) => sum + (m.role === 'assistant' ? (m.cost_usd ?? 0) : 0), 0);

const STATUS: Record<ConversationSummary['status'], { tone: Tone; label: string }> = {
  working: { tone: 'active', label: 'respondendo' },
  done: { tone: 'good', label: 'respondida' },
  limit: { tone: 'waiting', label: 'parou no limite' },
  stopped: { tone: 'neutral', label: 'interrompida' },
  failed: { tone: 'bad', label: 'falhou' },
};
export const conversationStatus = ({ status, waiting }: Pick<ConversationSummary, 'status' | 'waiting'>) =>
  waiting ? { tone: 'waiting' as const, label: 'esperando a sua decisão' } : STATUS[status];

export const answerSeconds = (answer: Pick<ConversationAnswer, 'at' | 'ended_at'>, now: number): number =>
  Math.max(0, Math.round(((answer.ended_at ? Date.parse(answer.ended_at) : now) - Date.parse(answer.at)) / 1000));

// The confirmation names the change by its title: its full request is already on the card above.
export function titledSummary(proposal: Pick<Proposal, 'summary'>, change: { title: string; request: string }): string {
  return proposal.summary.replace(`“${change.request.trim()}”`, `“${change.title}”`);
}

// A name for the downloaded answer: "conversa-0004.md", or with the message when it is not the first answer.
export const answerFile = (id: string, index: number) => `conversa-${id}${index > 1 ? `-${(index + 1) / 2}` : ''}.md`;
