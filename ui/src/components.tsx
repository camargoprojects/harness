import type { ReactNode, MouseEvent } from 'react';
import { navigate } from './hooks';
import { TONE_CLASS, type Tone } from './lib/format';

export function Link({ to, children, className = '' }: { to: string; children: ReactNode; className?: string }) {
  const onClick = (e: MouseEvent) => {
    if (e.metaKey || e.ctrlKey) return;
    e.preventDefault();
    navigate(to);
  };
  return (
    <a href={to} onClick={onClick} className={`text-sky-700 hover:underline ${className}`}>
      {children}
    </a>
  );
}

export function Badge({ tone, children }: { tone: Tone; children: ReactNode }) {
  return <span className={`inline-block rounded border px-2 py-0.5 text-xs font-medium ${TONE_CLASS[tone]}`}>{children}</span>;
}

export function Card({ title, children, actions }: { title?: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <section className="rounded-lg border border-zinc-200 bg-white p-4 shadow-sm">
      {(title || actions) && (
        <header className="mb-3 flex items-center justify-between gap-2">
          {title && <h2 className="text-sm font-semibold uppercase tracking-wide text-zinc-500">{title}</h2>}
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
    default: 'border-zinc-300 bg-white text-zinc-800 hover:bg-zinc-50',
    primary: 'border-sky-700 bg-sky-700 text-white hover:bg-sky-800',
    danger: 'border-rose-300 bg-white text-rose-700 hover:bg-rose-50',
  }[kind];
  return (
    <button type={type} onClick={onClick} disabled={disabled} className={`rounded-md border px-3 py-1.5 text-sm font-medium disabled:opacity-50 ${styles}`}>
      {children}
    </button>
  );
}

export function ErrorNote({ message }: { message: string | undefined }) {
  return message ? <p className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">{message}</p> : null;
}

export const inputClass = 'w-full rounded-md border border-zinc-300 px-3 py-1.5 text-sm focus:border-sky-600 focus:outline-none';
