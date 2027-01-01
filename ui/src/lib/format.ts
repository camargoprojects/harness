import type { Run } from '../../../src/config/schemas.js';

export const usd = (value: number | null | undefined, digits = 3) =>
  value === null || value === undefined ? '-' : `US$ ${value.toFixed(digits)}`;

export const STATUS_LABEL: Record<Run['status'], string> = {
  queued: 'na fila',
  running: 'rodando',
  awaiting_approval: 'aguardando aprovação',
  awaiting_human: 'aguardando você',
  succeeded: 'concluído',
  failed: 'falhou',
  aborted: 'abortado',
};

export type Tone = 'neutral' | 'active' | 'waiting' | 'good' | 'bad';

// Nothing more happens in it, unless the developer resumes it.
export const runEnded = (status: Run['status']): boolean => ['succeeded', 'failed', 'aborted'].includes(status);

export function runTone(status: Run['status']): Tone {
  if (status === 'running' || status === 'queued') return 'active';
  if (status === 'awaiting_approval' || status === 'awaiting_human') return 'waiting';
  if (status === 'succeeded') return 'good';
  if (status === 'failed') return 'bad';
  return 'neutral';
}

type GateStatus = NonNullable<Run['gates'][keyof Run['gates']]>['status'];

export function gateTone(status: GateStatus | 'pending', current: boolean): Tone {
  if (current && status !== 'succeeded') return status === 'failed' ? 'bad' : 'active';
  if (status === 'succeeded') return 'good';
  if (status === 'failed') return 'bad';
  return 'neutral';
}

export const TONE_CLASS: Record<Tone, string> = {
  neutral: 'bg-raised text-fg-muted border-line',
  active: 'bg-accent-soft text-accent border-accent/40',
  waiting: 'bg-warn-soft text-warn border-warn/40',
  good: 'bg-good-soft text-good border-good/40',
  bad: 'bg-bad-soft text-bad border-bad/40',
};

export const needsYou = (run: Pick<Run, 'status'>) => run.status === 'awaiting_approval' || run.status === 'awaiting_human';

// Sidebar: runs waiting for a person on top, then the rest, each group keeping the list order (newest first).
export function splitRuns<T extends Pick<Run, 'status'>>(runs: T[]): { waiting: T[]; rest: T[] } {
  return { waiting: runs.filter(needsYou), rest: runs.filter((r) => !needsYou(r)) };
}

// What the person has to do, in a few words: "aprovar o plano", "escalado em execute".
export function waitingLabel(run: Pick<Run, 'status' | 'current_gate' | 'pause'>): string {
  const gate = run.current_gate ?? '';
  switch (run.pause?.kind) {
    case 'approval':
      if (gate === 'intake') return 'aprovar comandos do projeto';
      return gate === 'plan' ? 'aprovar o plano' : `aprovar ${gate}`.trim();
    case 'escalation':
      return `escalado em ${gate}`.trim();
    case 'blocked':
      return `bloqueado em ${gate}`.trim();
    case 'not_a_change':
      return 'não é mudança de código';
    default:
      return STATUS_LABEL[run.status];
  }
}

export function shortDate(iso: string): string {
  return iso.slice(0, 16).replace('T', ' ');
}

// pt-BR money for the panel: "US$ 0,461".
export const money = (value: number | null | undefined, digits = 3) =>
  value === null || value === undefined ? '-' : `US$ ${value.toFixed(digits).replace('.', ',')}`;

export const shortModel = (model: string | undefined) => (model ? model.replace(/^claude-/, '').replace(/-(\d+)-(\d+)$/, ' $1.$2') : '');

export const RESULT_LABEL: Record<string, string> = { ok: 'ok', pass: 'aprovado', fail: 'reprovado' };

export const TONE_TEXT: Record<Tone, string> = {
  neutral: 'text-fg-muted',
  active: 'text-accent',
  waiting: 'text-warn',
  good: 'text-good',
  bad: 'text-bad',
};

export const TONE_DOT: Record<Tone, string> = {
  neutral: 'bg-fg-subtle',
  active: 'bg-accent',
  waiting: 'bg-warn',
  good: 'bg-good',
  bad: 'bg-bad',
};

const PROJECT_APPROVAL = 'Approve the commands in .orchestrator/flavor.yaml for this machine: ';

// The commands a run waits on when it stopped at intake for the project file (see approvalReason).
export function projectApprovalCommands(run: Pick<Run, 'current_gate' | 'pause'>): string[] | null {
  const reason = run.pause?.kind === 'approval' && run.current_gate === 'intake' ? run.pause.reason : '';
  return reason.startsWith(PROJECT_APPROVAL) ? reason.slice(PROJECT_APPROVAL.length).split('; ') : null;
}

// The planner found nothing to change in the repository; its reason is already in pt-BR. A conversation answers it.
export function notAChange(run: Pick<Run, 'status' | 'pause'>): string | null {
  return run.status === 'awaiting_human' && run.pause?.kind === 'not_a_change' ? run.pause.reason : null;
}

export interface PauseView {
  headline: string;
  options: { label: string; guidance: string }[];
  // The run can only be retried as is or delivered as a draft: the agent proposed nothing concrete.
  fallback: boolean;
  details: string;
}

const STOPPED_AT: Partial<Record<string, string>> = {
  plan: 'O plano parou',
  execute: 'A execução parou',
  fix: 'A correção parou',
  review: 'O review parou',
};

// What a run waiting on the developer shows: a pt-BR headline and up to 3 ways forward as buttons.
// The engine's reason (English) stays available as details, never as the main text.
export function pauseView(run: Pick<Run, 'status' | 'current_gate' | 'pause'>): PauseView | null {
  if (run.status !== 'awaiting_human' || !run.pause || notAChange(run)) return null;
  const options = run.pause.options ?? [];
  const reason = run.pause.reason;
  const where = STOPPED_AT[run.current_gate ?? ''] ?? 'O run parou';
  const headline = /reached its budget/.test(reason)
    ? `${where}: chegou ao teto de orçamento da etapa.`
    : run.pause.kind === 'escalation'
      ? 'O ciclo de revisão e correção chegou ao limite sem ficar verde.'
      : options.length
        ? `${where} e propôs como seguir. Escolha uma opção:`
        : `${where} sem uma saída clara.`;
  return { headline, options, fallback: !options.length, details: reason };
}
