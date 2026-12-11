import type { ReactNode, MouseEvent } from 'react';
import { navigate } from './hooks';
import { TONE_CLASS, TONE_DOT, type Tone } from './lib/format';

export function Link({ to, children, className = '', title }: { to: string; children: ReactNode; className?: string; title?: string }) {
  const onClick = (e: MouseEvent) => {
    if (e.metaKey || e.ctrlKey) return;
    e.preventDefault();
    navigate(to);
  };
  return (
    <a href={to} onClick={onClick} title={title} className={className || 'text-accent hover:underline'}>
      {children}
    </a>
  );
}

// The Orchestrator mark: three gates in a row and the review-fix loop. Below 28px it switches to heavier
// strokes and wider spacing so the loop still reads in the sidebar and as a favicon (ui/src/favicon.svg).
const MARK = {
  large: { x: 15, ys: [9, 24, 39], r: 5.5, spine: 3.5, loop: 'M20 25 C39 25 39 39 21 39', stroke: 4 },
  small: { x: 12, ys: [7, 24, 41], r: 6, spine: 4.5, loop: 'M18 24 C45 24 45 41 19 41', stroke: 6 },
};

export function Logo({ size = 22 }: { size?: number }) {
  const m = size < 28 ? MARK.small : MARK.large;
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" fill="none" role="img" aria-label="Orchestrator" className="shrink-0 text-fg">
      <path d={`M${m.x} ${m.ys[0]} V${m.ys[2]}`} stroke="currentColor" strokeWidth={m.spine} />
      <path d={m.loop} className="stroke-accent-strong" strokeWidth={m.stroke} strokeLinecap="round" />
      {m.ys.map((y) => (
        <circle key={y} cx={m.x} cy={y} r={m.r} fill="currentColor" />
      ))}
    </svg>
  );
}

export function Badge({ tone, children }: { tone: Tone; children: ReactNode }) {
  return <span className={`inline-flex h-5 items-center rounded-full border px-2 text-[11px] font-medium ${TONE_CLASS[tone]}`}>{children}</span>;
}

export function Dot({ tone, pulse = false }: { tone: Tone; pulse?: boolean }) {
  return <span className={`inline-block size-2 shrink-0 rounded-full ${TONE_DOT[tone]} ${pulse ? 'animate-pulse' : ''}`} />;
}

export function Chip({ children, strong = false, title }: { children: ReactNode; strong?: boolean; title?: string }) {
  return (
    <span title={title} className={`inline-flex items-center rounded-md border border-line bg-raised px-1.5 py-px font-mono text-[11px] ${strong ? 'text-fg' : 'text-fg-muted'}`}>
      {children}
    </span>
  );
}

// A bordered block on the canvas; most screens are made of these.
export function Card({ title, children, actions, className = '' }: { title?: ReactNode; children: ReactNode; actions?: ReactNode; className?: string }) {
  return (
    <section className={`rounded-xl border border-line bg-surface p-4 ${className}`}>
      {(title || actions) && (
        <header className="mb-3 flex items-center justify-between gap-2">
          {title && <h2 className="text-xs font-semibold tracking-wide text-fg-muted uppercase">{title}</h2>}
          {actions}
        </header>
      )}
      {children}
    </section>
  );
}

export function Button({
  children,
  onClick,
  kind = 'default',
  disabled = false,
  type = 'button',
}: {
  children: ReactNode;
  onClick?: () => void;
  kind?: 'default' | 'primary' | 'danger';
  disabled?: boolean;
  type?: 'button' | 'submit';
}) {
  const styles = {
    default: 'border-line-strong bg-surface text-fg hover:bg-raised',
    primary: 'border-accent-strong bg-accent-strong text-white hover:brightness-110',
    danger: 'border-bad/40 bg-surface text-bad hover:bg-bad-soft',
  }[kind];
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      className={`inline-flex h-8 items-center rounded-lg border px-3 text-[13px] font-medium transition disabled:opacity-50 ${styles}`}
    >
      {children}
    </button>
  );
}

export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: { id: T; label: ReactNode }[]; value: T; onChange: (id: T) => void }) {
  return (
    <div role="tablist" className="flex min-h-12 items-end gap-1 overflow-x-auto border-b border-line px-3">
      {tabs.map((t) => (
        <button
          key={t.id}
          role="tab"
          aria-selected={t.id === value}
          onClick={() => onChange(t.id)}
          className={`-mb-px border-b-2 px-2.5 py-2.5 text-[13px] whitespace-nowrap ${t.id === value ? 'border-accent font-semibold text-fg' : 'border-transparent text-fg-muted hover:text-fg'}`}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="px-4 py-6 text-center text-[13px] text-fg-subtle">{children}</p>;
}

export function ErrorNote({ message }: { message: string | undefined }) {
  return message ? <p className="rounded-lg border border-bad/40 bg-bad-soft px-3 py-2 text-[13px] text-bad">{message}</p> : null;
}

export const inputClass =
  'w-full rounded-lg border border-line-strong bg-surface px-3 py-1.5 text-[13px] text-fg placeholder:text-fg-subtle focus:border-accent focus:outline-none';
