import { useState } from 'react';
import type { ConversationAction } from '../../../src/config/schemas.js';
import type { ActionDecision } from '../../../src/server/conversations.js';
import { Button, ErrorNote } from '../components';
import { actionStatus } from '../lib/cockpit';
import { TONE_TEXT } from '../lib/format';

const LINE = { '+': 'bg-diff-add', '-': 'bg-diff-del' } as Record<string, string>;

// Exactly what runs, never shortened: this is what the developer decides on.
function Detail({ action }: { action: ConversationAction }) {
  return (
    <div className="max-h-72 overflow-auto rounded-lg border border-line bg-canvas py-2 font-mono text-[12px] leading-[1.65] text-fg">
      {action.detail.split('\n').map((line, i) => (
        <div key={i} className={`min-h-[1.65em] px-3 break-words whitespace-pre-wrap ${action.kind === 'change' ? (LINE[line[0] ?? ''] ?? '') : ''}`}>
          {line}
        </div>
      ))}
    </div>
  );
}

// Something the answer wants to do, stopped here until the developer decides.
export function ActionCard({ action, onDecide }: { action: ConversationAction; onDecide: (decision: ActionDecision) => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const decide = (decision: ActionDecision) => {
    setBusy(true);
    setError(undefined);
    onDecide(decision).catch((e: unknown) => {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    });
  };
  return (
    <section aria-label="Precisa da sua permissão" className="space-y-3 rounded-xl border border-line-strong bg-panel p-4">
      <div>
        <p className="text-[15px] font-semibold text-fg">{action.title}</p>
        {action.always_asks && <p className="mt-0.5 text-[13px] text-warn">Sai da sua máquina ou não tem volta, então pergunto sempre.</p>}
      </div>
      <Detail action={action} />
      <div className="flex flex-wrap gap-2">
        <Button kind="primary" disabled={busy} onClick={() => decide('allow')}>
          Permitir
        </Button>
        <Button disabled={busy} onClick={() => decide('allow_all')}>
          Permitir tudo até terminar
        </Button>
        <Button disabled={busy} onClick={() => decide('refuse')}>
          Não permitir
        </Button>
      </div>
      <ErrorNote message={error} />
    </section>
  );
}

export function ActionList({ actions }: { actions: ConversationAction[] }) {
  return (
    <ul className="overflow-hidden rounded-lg border border-line bg-surface text-[13px]">
      {actions.map((action) => {
        const { label, tone } = actionStatus(action.status);
        return (
          <li key={action.id} className="border-b border-line/60 last:border-b-0">
            <details>
              <summary className="flex cursor-pointer items-center gap-3 px-3 py-1.5 hover:bg-raised">
                <span className="min-w-0 flex-1 truncate text-fg">{action.title}</span>
                <span className={`shrink-0 text-[12px] ${TONE_TEXT[tone]}`}>{label}</span>
              </summary>
              <div className="px-3 pb-3">
                <Detail action={action} />
              </div>
            </details>
          </li>
        );
      })}
    </ul>
  );
}
