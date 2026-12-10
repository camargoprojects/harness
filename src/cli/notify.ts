import { execFile } from 'node:child_process';
import type { Run } from '../config/schemas.js';

export type Notifier = (title: string, message: string) => void;

// The texts go in as argv, never into the script source, so nothing in them is ever AppleScript.
export const osascriptNotifier: Notifier = (title, message) => {
  execFile(
    'osascript',
    ['-e', 'on run argv', '-e', 'display notification (item 2 of argv) with title (item 1 of argv)', '-e', 'end run', title, message],
    () => {
      // A missing notification must never break a run.
    },
  );
};

const TEXTS = {
  'pt-BR': {
    paused: (r: Run) => `Run ${r.run_id} aguardando você${r.pause ? `: ${r.pause.reason}` : ''}`,
    failed: (r: Run) => `Run ${r.run_id} falhou${r.error ? `: ${r.error}` : ''}`,
    succeeded: (r: Run) => `Run ${r.run_id} concluído (US$ ${r.budget.spent_usd.toFixed(2)})`,
  },
  en: {
    paused: (r: Run) => `Run ${r.run_id} is waiting for you${r.pause ? `: ${r.pause.reason}` : ''}`,
    failed: (r: Run) => `Run ${r.run_id} failed${r.error ? `: ${r.error}` : ''}`,
    succeeded: (r: Run) => `Run ${r.run_id} finished (US$ ${r.budget.spent_usd.toFixed(2)})`,
  },
};

// Notifies only the states a person should react to; aborted runs were stopped by the person.
export function notifyRun(notify: Notifier, run: Run, language: string): void {
  const texts = language.startsWith('pt') ? TEXTS['pt-BR'] : TEXTS.en;
  const kind =
    run.status === 'awaiting_human' || run.status === 'awaiting_approval'
      ? 'paused'
      : run.status === 'failed' || run.status === 'succeeded'
        ? run.status
        : undefined;
  if (kind) notify('Orchestrator', texts[kind](run).slice(0, 200));
}
