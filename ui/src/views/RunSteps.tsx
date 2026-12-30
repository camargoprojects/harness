import { useState } from 'react';
import type { RunView as RunState } from '../api';
import { Link } from '../components';
import { duration, type ActivityItem, type GateBlock } from '../lib/activity';
import { RESULT_LABEL, money, shortModel } from '../lib/format';
import { gatePath } from '../lib/route';

const time = (iso: string) => iso.slice(11, 19);
const TOOLS_SHOWN = 6;

function GateEntry({ block, run, onContext }: { block: GateBlock; run: RunState; onContext: (seq: number) => void }) {
  const [open, setOpen] = useState(false);
  const state = run.gates[block.gate as keyof typeof run.gates];
  const running = !block.endedAt;
  const failed = block.status === 'failed';
  const result = block.result ? (RESULT_LABEL[block.result] ?? block.result) : undefined;
  const tools = open ? block.tools : block.tools.slice(0, TOOLS_SHOWN);
  return (
    <div className="flex gap-3">
      <div className="w-16 shrink-0 pt-px font-mono text-[12px] text-fg-subtle">{time(block.startedAt)}</div>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <Link to={gatePath(run.run_id, block.gate)} className="font-semibold text-fg hover:text-accent">
            {block.gate}
            {block.attempt > 1 ? ` ${block.attempt}` : ''}
          </Link>
          <span className="text-[12px] text-fg-subtle">
            {[state?.model && shortModel(state.model), block.costUsd > 0 && money(block.costUsd), block.endedAt && duration(block.startedAt, block.endedAt)]
              .filter(Boolean)
              .join(' · ')}
          </span>
          <span className={`text-[12px] ${running ? 'text-accent' : failed || block.result === 'fail' ? 'text-bad' : 'text-good'}`}>
            {running ? 'rodando...' : failed ? 'falhou' : result}
          </span>
        </div>
        {block.contexts.map((c) => (
          <button key={c.seq} onClick={() => onContext(c.seq)} className="block text-left text-[12px] text-fg-muted hover:text-accent">
            {c.text}
          </button>
        ))}
        {block.notes.map((n) => (
          <p key={n.seq} className={`text-[12px] ${{ neutral: 'text-fg-muted', good: 'text-good', bad: 'text-bad', waiting: 'text-warn' }[n.tone]}`}>
            {n.text}
          </p>
        ))}
        {block.tools.length > 0 && (
          <div className="mt-1.5 overflow-hidden rounded-lg border border-line bg-surface font-mono text-[12px]">
            {tools.map((t) => (
              <div key={t.seq} className="truncate border-b border-line/60 px-2.5 py-1 last:border-b-0" title={t.text}>
                <span className="text-fg">{t.tool}</span> <span className="text-fg-muted">{t.text.slice(t.tool.length + 1)}</span>
              </div>
            ))}
            {block.tools.length > TOOLS_SHOWN && (
              <button onClick={() => setOpen(!open)} className="w-full px-2.5 py-1 text-left font-sans text-fg-subtle hover:text-fg">
                {open ? 'mostrar menos' : `mais ${block.tools.length - TOOLS_SHOWN} chamadas`}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

// The run step by step, as it happens: one block per gate execution.
export function RunSteps({ items, run, onContext }: { items: ActivityItem[]; run: RunState; onContext: (seq: number) => void }) {
  return (
    <div className="space-y-4">
      {items.map((item) =>
        item.kind === 'gate' ? (
          <GateEntry key={item.key} block={item} run={run} onContext={onContext} />
        ) : (
          <div key={item.key} className="flex gap-3 text-[12px] text-fg-subtle">
            <span className="w-16 shrink-0 font-mono">{time(item.at)}</span>
            <span>{item.text}</span>
          </div>
        ),
      )}
    </div>
  );
}
