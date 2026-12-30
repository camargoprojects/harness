import { useState, type FormEvent, type KeyboardEvent } from 'react';
import { ErrorNote } from '../components';

// Where every request starts and goes on. Enter sends; Shift+Enter breaks the line.
export function Composer({ placeholder, tall = false, busy, onSend, onStop, value, onChange }: {
  placeholder: string;
  tall?: boolean;
  // An answer is being written: the button stops it, and what is typed waits.
  busy: boolean;
  onSend: (text: string) => Promise<void>;
  onStop?: () => void;
  value: string;
  onChange: (text: string) => void;
}) {
  const [error, setError] = useState<string>();
  const [sending, setSending] = useState(false);
  const send = async () => {
    const text = value.trim();
    if (!text || busy || sending) return;
    setSending(true);
    setError(undefined);
    try {
      await onSend(text);
      onChange('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSending(false);
    }
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
    e.preventDefault();
    void send();
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void send();
  };
  return (
    <form onSubmit={submit} className="space-y-2">
      <div className="flex items-end gap-2 rounded-2xl border border-line-strong bg-surface py-2 pr-2 pl-4 focus-within:border-accent">
        <label className="min-w-0 flex-1">
          <span className="sr-only">Mensagem</span>
          <textarea
            autoFocus
            rows={1}
            value={value}
            placeholder={placeholder}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={onKeyDown}
            className={`field-sizing-content block max-h-56 w-full resize-none bg-transparent py-1 text-[15px] leading-relaxed text-fg placeholder:text-fg-subtle focus:outline-none ${tall ? 'min-h-24' : ''}`}
          />
        </label>
        {busy && onStop ? (
          <button type="button" onClick={onStop} title="Parar a resposta" aria-label="Parar a resposta" className="grid size-8 shrink-0 place-items-center rounded-full border border-line-strong text-fg hover:bg-raised">
            <svg width="11" height="11" viewBox="0 0 12 12" fill="currentColor" aria-hidden>
              <rect width="12" height="12" rx="2" />
            </svg>
          </button>
        ) : (
          <button
            type="submit"
            disabled={!value.trim() || sending || busy}
            title="Enviar"
            aria-label="Enviar"
            className="grid size-8 shrink-0 place-items-center rounded-full bg-accent-strong text-white transition hover:brightness-110 disabled:bg-raised disabled:text-fg-subtle"
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" aria-hidden>
              <path d="M12 19V5M6 11l6-6 6 6" />
            </svg>
          </button>
        )}
      </div>
      <ErrorNote message={error} />
    </form>
  );
}
