import type { ConversationAction } from '../../../src/config/schemas.js';
import { actionStatus } from '../lib/cockpit';
import { TONE_TEXT } from '../lib/format';

const LINE = { '+': 'bg-diff-add', '-': 'bg-diff-del' } as Record<string, string>;

// Exactly what runs, never shortened.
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

// Everything the answer did or is doing, each one opening to exactly what ran.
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
