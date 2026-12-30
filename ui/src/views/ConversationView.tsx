import { useEffect, useRef, useState } from 'react';
import type { ConversationAnswer, ConversationMessage, ConversationSource } from '../../../src/config/schemas.js';
import type { ActionDecision } from '../../../src/server/conversations.js';
import { api } from '../api';
import { Button, Dot, Empty, ErrorNote } from '../components';
import { usePolling } from '../hooks';
import { clock } from '../lib/answer';
import { actionsLine, actionsTaken, answerFile, answerNote, answerSeconds, conversationCost, sourcesLine, ungrounded, workingLine } from '../lib/cockpit';
import { money, shortModel, TONE_TEXT } from '../lib/format';
import { ActionCard, ActionList } from './ActionCard';
import { ChangeCard } from './ChangeCard';
import { Composer } from './Composer';
import { download } from './DocPanel';
import { Markdown } from './Markdown';
import { Request } from './Request';

const LIVE_SOURCES = 4;
const quiet = 'text-[12px] text-fg-subtle hover:text-fg';

function SourceList({ sources }: { sources: ConversationSource[] }) {
  return (
    <ul className="overflow-hidden rounded-lg border border-line bg-surface font-mono text-[12px]">
      {sources.map((source) => (
        <li key={source.label} title={source.label} className="flex items-center gap-2 border-b border-line/60 px-2.5 py-1 last:border-b-0">
          <span className={`min-w-0 flex-1 truncate ${source.ok === false ? 'text-fg-subtle line-through' : 'text-fg-muted'}`}>{source.label}</span>
          {source.ok === false && <span className="shrink-0 font-sans text-fg-subtle">sem acesso</span>}
        </li>
      ))}
    </ul>
  );
}

// The seconds tick here so the rest of the conversation does not render every second.
function Working({ answer, onDecide }: { answer: ConversationAnswer; onDecide: (action: string, decision: ActionDecision) => Promise<void> }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const waiting = answer.actions.filter((a) => a.status === 'waiting');
  const taken = actionsTaken(answer.actions);
  return (
    <div className="space-y-2">
      <p role="status" className="flex items-center gap-2 text-[14px] text-fg-muted">
        <Dot tone={waiting.length ? 'waiting' : 'active'} pulse /> {workingLine(answer.sources, answer.actions)}
        <span className="font-mono text-[12px] text-fg-subtle">{clock(answerSeconds(answer, now))}</span>
      </p>
      {answer.sources.length > 0 && !waiting.length && <SourceList sources={answer.sources.slice(-LIVE_SOURCES)} />}
      {taken.length > 0 && <ActionList actions={taken} />}
      {waiting.map((action) => (
        <ActionCard key={action.id} action={action} onDecide={(decision) => onDecide(action.id, decision)} />
      ))}
    </div>
  );
}

function Answer({ id, messages, index, last, onSay, onDecide }: {
  id: string;
  messages: ConversationMessage[];
  index: number;
  last: boolean;
  onSay: (text: string) => Promise<void>;
  onDecide: (action: string, decision: ActionDecision) => Promise<void>;
}) {
  const answer = messages[index] as ConversationAnswer;
  const [error, setError] = useState<string>();
  const [copied, setCopied] = useState(false);
  if (answer.status === 'working') return <Working answer={answer} onDecide={onDecide} />;
  const say = (text: string) => {
    setError(undefined);
    onSay(text).catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  };
  const copy = () =>
    navigator.clipboard.writeText(answer.text).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      },
      () => setError('O navegador não deixou copiar.'),
    );
  const note = answerNote(messages, index);
  const read = sourcesLine(answer.sources);
  const did = actionsLine(answer.actions);
  return (
    <div className="space-y-4">
      {answer.sources.length > 0 && (
        <details className="text-[13px] text-fg-muted">
          <summary className="cursor-pointer hover:text-fg">{read ?? 'Nenhuma fonte pôde ser lida'}</summary>
          <div className="mt-2">
            <SourceList sources={answer.sources} />
          </div>
        </details>
      )}
      {did && (
        <details className="text-[13px] text-fg-muted">
          <summary className="cursor-pointer hover:text-fg">{did}</summary>
          <div className="mt-2">
            <ActionList actions={actionsTaken(answer.actions)} />
          </div>
        </details>
      )}
      {answer.text && <Markdown className="text-[15px]">{answer.text}</Markdown>}
      {ungrounded(messages, index) && <p className="text-[13px] text-warn">Esta resposta não consultou nenhuma fonte dos seus projetos.</p>}
      {answer.missing.length > 0 && (
        <div className="border-l-2 border-warn/60 pl-3 text-[13px] text-fg-muted">
          <p className="font-medium text-fg">O que não deu para ver</p>
          <ul className="mt-1 space-y-0.5">
            {answer.missing.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </div>
      )}
      {answer.changes.map((change, i) => (
        <ChangeCard key={`${i}-${change.title}`} change={change} from={{ conversation: id, message: index, change: i }} />
      ))}
      {note && (
        <div className="flex flex-wrap items-center gap-3">
          <p className={`text-[14px] ${TONE_TEXT[note.tone]}`}>{note.text}</p>
          {last && <Button onClick={() => say(note.action.text)}>{note.action.label}</Button>}
        </div>
      )}
      {last && answer.suggestions.length > 0 && (
        <div role="group" aria-label="Continuar com" className="flex flex-wrap gap-2">
          {answer.suggestions.map((s) => (
            <button
              key={s.label}
              type="button"
              title={s.text}
              onClick={() => say(s.text)}
              className="rounded-full border border-line-strong px-3 py-1 text-[13px] text-fg-muted transition hover:border-accent hover:text-fg"
            >
              {s.label}
            </button>
          ))}
        </div>
      )}
      <div className="flex items-center gap-3">
        {answer.text && (
          <>
            <button type="button" onClick={() => void copy()} className={quiet}>
              {copied ? 'Copiado' : 'Copiar'}
            </button>
            <button type="button" onClick={() => download(answerFile(id, index), answer.text)} className={quiet}>
              Baixar
            </button>
          </>
        )}
        <span className="ml-auto font-mono text-[12px] text-fg-subtle">
          {answer.cost_usd === null ? 'custo não informado' : money(answer.cost_usd)} · {shortModel(answer.model)} · {clock(answerSeconds(answer, 0))}
        </span>
      </div>
      <ErrorNote message={error} />
    </div>
  );
}

export function ConversationView({ id }: { id: string }) {
  const [live, setLive] = useState(true);
  const { data, error, reload } = usePolling(() => api.conversation(id), live ? 1000 : 0, [id]);
  const [draft, setDraft] = useState('');
  const lastRequest = useRef<HTMLDivElement>(null);
  const active = data?.active ?? false;
  const count = data?.messages.length ?? 0;
  useEffect(() => setLive(active), [active]);
  // A new message goes to the top of the view, so its answer grows below it and the page does not jump again.
  // The braces matter: Chrome's scrollIntoView returns a promise, and React would call it as the effect's cleanup.
  useEffect(() => {
    void lastRequest.current?.scrollIntoView({ block: 'start' });
  }, [count]);

  if (error && !data) return <div className="p-6"><ErrorNote message={error} /></div>;
  if (!data) return <Empty>Carregando...</Empty>;
  const { messages } = data;
  const say = async (text: string) => {
    await api.say(id, text);
    await reload();
  };
  const decide = async (action: string, decision: ActionDecision) => {
    await api.decide(id, action, decision);
    await reload();
  };
  const stop = () => void api.stopAnswer(id).then(reload, reload);

  return (
    <div className="flex h-full flex-col">
      <header className="flex min-h-13 shrink-0 items-center gap-3 border-b border-line bg-surface px-5 py-2">
        <h1 className="min-w-0 flex-1 truncate text-sm font-semibold" title={data.title}>{data.title}</h1>
        <span className="shrink-0 font-mono text-[12px] text-fg-muted">{money(conversationCost(data))}</span>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex min-h-full max-w-[720px] flex-col gap-6 px-6 py-7">
          {messages.map((message, index) =>
            message.role === 'user' ? (
              <div key={index} ref={index === messages.findLastIndex((m) => m.role === 'user') ? lastRequest : undefined} className="flex scroll-mt-7 flex-col">
                <Request prompt={message.text} />
              </div>
            ) : (
              <Answer key={index} id={id} messages={messages} index={index} last={index === messages.length - 1} onSay={say} onDecide={decide} />
            ),
          )}
        </div>
      </div>
      <footer className="shrink-0 pb-5">
        <div className="mx-auto max-w-[720px] px-6">
          <Composer placeholder="Continue a conversa" busy={active} onSend={say} onStop={stop} value={draft} onChange={setDraft} />
        </div>
      </footer>
    </div>
  );
}
