import type { Finding, PlanOutput, Review, Run, Verify } from '../../../src/config/schemas.js';
import type { ActivityItem } from './activity.js';
import { blocking, SEVERITY_LABEL } from './review.js';

export interface Delivery {
  branch?: string;
  pr_url: string | null;
  draft?: boolean;
}

// What the run view reads to answer: absent = the run did not write it (yet).
export interface RunDocs {
  plan?: PlanOutput;
  review?: Review;
  verify?: Verify;
  delivery?: Delivery;
  report?: string;
  diff?: { files: number; additions: number; deletions: number };
}

type AnswerRun = Pick<Run, 'status' | 'pipeline' | 'current_gate' | 'branch'>;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const pipelineId = (run: Pick<Run, 'pipeline'>) => run.pipeline.split('@')[0];

// The verdict is the one deliver wrote in review-report.md, never recomputed here.
const VERDICT: [RegExp, string][] = [
  [/^\*\*Verdict: pass\*\*$/m, '**Aprovado.** O review não encontrou nada que bloqueie.'],
  [/^\*\*Verdict: inconclusive/m, '**Inconclusivo.** Alguns checks não puderam rodar neste repositório. Instale as dependências dele e peça o review de novo.'],
  [/^\*\*Verdict: changes requested\*\*$/m, '**Precisa de mudanças.**'],
];
const FINDINGS_SHOWN = 5;

function findingsList(findings: Finding[]): string {
  const shown = findings.slice(0, FINDINGS_SHOWN).map((f) => `- **${SEVERITY_LABEL[f.severity]}** \`${f.file}:${f.lines[0]}\` ${f.problem}`);
  const more = findings.length - shown.length;
  return [...shown, ...(more > 0 ? [`- e ${plural(more, 'outro achado', 'outros achados')} no review`] : [])].join('\n');
}

export interface PullRequest {
  url: string;
  label: string;
}

// Only an https link becomes clickable.
export function pullRequest(delivery: Delivery | undefined): PullRequest | null {
  const url = delivery?.pr_url;
  if (!url?.startsWith('https://')) return null;
  const number = /\/pull\/(\d+)$/.exec(url)?.[1];
  return { url, label: number ? `PR #${number}` : 'pull request' };
}

// The run's answer in Markdown, in the words the run itself wrote; null while there is nothing to say.
export function runAnswer(run: AnswerRun, docs: RunDocs): string | null {
  const summary = docs.plan?.summary;
  const join = (...parts: (string | null | undefined)[]) => parts.filter(Boolean).join('\n\n') || null;
  switch (run.status) {
    case 'queued':
    case 'running':
      return null;
    case 'awaiting_approval':
      return run.current_gate === 'plan' ? join('**O plano está pronto e espera a sua aprovação.**', summary) : null;
    case 'awaiting_human':
      return summary ?? null;
    case 'failed':
      return join(`**O run falhou${run.current_gate ? ` na etapa ${run.current_gate}` : ''}.**`, summary);
    case 'aborted':
      return join('**O run foi abortado.**', summary);
    case 'succeeded': {
      if (pipelineId(run) === 'review-only') {
        const verdict = VERDICT.find(([pattern]) => pattern.test(docs.report ?? ''))?.[1];
        const findings = [...(docs.review?.findings ?? [])].sort((a, b) => Number(blocking(b)) - Number(blocking(a)));
        return join(verdict ?? 'O review terminou.', findingsList(findings));
      }
      if (!docs.delivery || pipelineId(run) === 'plan-only') return summary ?? null;
      const branch = `\`${docs.delivery.branch ?? run.branch}\``;
      const pr = pullRequest(docs.delivery);
      const where = pr
        ? `**O código está no ${pr.label}**${docs.delivery.draft ? ', como rascunho' : ''}, na branch ${branch}.`
        : `**O código ficou na branch local ${branch}**, sem pull request.`;
      return join(where, summary);
    }
  }
}

export type ProcessId = 'steps' | 'graph' | 'context';
export type DocId = 'diff' | 'review' | 'checks' | 'plan' | 'report' | ProcessId | `file:${string}`;

export interface DocCard {
  id: DocId;
  label: string;
  detail: string;
}

// The documents worth opening, the most useful first; the first one opens by itself.
export function docCards(run: Pick<Run, 'pipeline'>, docs: RunDocs): DocCard[] {
  const { plan, review, verify, diff, report } = docs;
  const cards: DocCard[] = [];
  if (diff?.files) cards.push({ id: 'diff', label: 'Mudanças', detail: `${plural(diff.files, 'arquivo', 'arquivos')} · +${diff.additions} −${diff.deletions}` });
  if (review) {
    const covered = review.criteria_coverage.filter((c) => c.status === 'covered').length;
    cards.push({ id: 'review', label: 'Review', detail: `${covered} de ${plural(review.criteria_coverage.length, 'critério', 'critérios')} · ${plural(review.findings.length, 'achado', 'achados')}` });
  }
  if (report) cards.push({ id: 'report', label: 'Relatório', detail: 'o review em um documento só' });
  if (verify) {
    const green = verify.checks.filter((c) => c.status === 'pass').length;
    cards.push({ id: 'checks', label: 'Checks', detail: `${green} de ${plural(verify.checks.length, 'verde', 'verdes')}` });
  }
  if (plan) {
    const risks = plan.risks.length ? ` · ${plural(plan.risks.length, 'risco', 'riscos')}` : '';
    cards.push({ id: 'plan', label: 'Plano', detail: `${plural(plan.subtasks.length, 'subtarefa', 'subtarefas')} · ${plural(plan.acceptance_criteria.length, 'critério', 'critérios')}${risks}` });
  }
  // A review is read before the diff it is about.
  return pipelineId(run) === 'review-only' ? [...cards.filter((c) => c.id !== 'diff'), ...cards.filter((c) => c.id === 'diff')] : cards;
}

const FILE_LABEL: Record<string, string> = {
  'request.json': 'Pedido',
  'delivery.json': 'Entrega',
  'project.json': 'Configuração do projeto',
  'plan.json': 'Plano',
  'plan.md': 'Plano (documento)',
  'plan-original.json': 'Plano original',
  'execute-progress.json': 'Progresso da execução',
  'repo-lessons.json': 'Lições do repositório',
  'knowledge.json': 'Conhecimento usado',
  'review-report.md': 'Relatório do review',
};

export function fileLabel(name: string): string {
  const numbered = /^(review|verify)(?:-(\d+))?\.json$/.exec(name);
  if (numbered) return `${numbered[1] === 'review' ? 'Review' : 'Checks'}${numbered[2] ? ` ${numbered[2]}` : ''}`;
  return FILE_LABEL[name] ?? name;
}

const ON_CARDS = /^(plan\.(json|md)|review(-\d+)?\.json|verify(-\d+)?\.json|review-report\.md)$/;

// Files of the run that no card shows, so nothing has to be opened outside the panel.
export const otherFiles = (names: string[]) => names.filter((name) => !ON_CARDS.test(name));

// "3 etapas em 18s", with the time the gates worked: a run may wait hours for the developer in between.
export function stepsLine(items: ActivityItem[]): string {
  const blocks = items.filter((item) => item.kind === 'gate');
  const last = new Map(blocks.map((b) => [b.gate, b.status]));
  const skipped = [...last.values()].filter((status) => status === 'skipped').length;
  const seconds = workedSeconds(items);
  return `${plural(last.size - skipped, 'etapa', 'etapas')} em ${clock(seconds)}${skipped ? ` · ${plural(skipped, 'pulada', 'puladas')}` : ''}`;
}

export function workedSeconds(items: ActivityItem[]): number {
  const ms = items.reduce((sum, item) => (item.kind === 'gate' && item.endedAt ? sum + Math.max(0, Date.parse(item.endedAt) - Date.parse(item.startedAt)) : sum), 0);
  return Math.round(ms / 1000);
}

export function clock(seconds: number): string {
  const m = Math.floor(seconds / 60);
  return m ? `${m}m ${String(seconds % 60).padStart(2, '0')}s` : `${seconds}s`;
}

// A request longer than this is folded in the conversation (an issue's whole body, for example).
export const isLongRequest = (prompt: string) => prompt.length > 420 || prompt.split('\n').length > 8;

// ---------- copy and download ----------

export function planMarkdown(plan: PlanOutput): string {
  const lines = ['# Plano', '', plan.summary, '', '## Critérios de aceite', '', ...plan.acceptance_criteria.map((c) => `- ${c.id}: ${c.text}`), ''];
  for (const s of plan.subtasks) {
    lines.push(`## ${s.id}: ${s.goal}`, '', `Arquivos: ${s.files_to_change.map((f) => `\`${f}\``).join(', ')}`, '');
    lines.push(...s.steps.map((step, i) => `${i + 1}. ${step}`), '', `Verificação: \`${s.verify_cmd}\``, '');
  }
  if (plan.risks.length) lines.push('## Riscos', '', ...plan.risks.map((r) => `- ${r}`), '');
  return lines.join('\n');
}

export function reviewMarkdown(review: Review): string {
  const lines = ['# Review', '', '## Critérios', ''];
  lines.push(...review.criteria_coverage.map((c) => `- [${c.status === 'covered' ? 'x' : ' '}] ${c.id}: ${c.evidence ?? 'não coberto'}`), '', `## Achados (${review.findings.length})`, '');
  lines.push(...(review.findings.length ? review.findings.map((f) => `- **${SEVERITY_LABEL[f.severity]}** \`${f.file}:${f.lines[0]}-${f.lines[1]}\` ${f.problem}\n  - Sugestão: ${f.suggested_fix}`) : ['Nenhum achado.']), '');
  return lines.join('\n');
}

export const CHECK_LABEL: Record<Verify['checks'][number]['status'], string> = { pass: 'verde', fail: 'vermelho', error: 'não rodou' };

export function checksMarkdown(verify: Verify): string {
  const lines = ['# Checks', ''];
  for (const c of verify.checks) lines.push(`- ${c.id}: ${CHECK_LABEL[c.status]} (\`${c.command}\`)`, ...c.failures.map((f) => `  - ${f.file ? `\`${f.file}\` ` : ''}${f.message}`));
  if (verify.tests_modified.length) lines.push('', '## Testes existentes alterados', '', ...verify.tests_modified.map((t) => `- ${t}`));
  return [...lines, ''].join('\n');
}
