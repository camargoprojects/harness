import type { PipelineId, Proposal, RepoQuestion } from '../../../src/cli/intent.js';
import type { RepoEvidence } from '../../../src/config/schemas.js';
import { shortPath } from './environment.js';

export const INTENT_OPTIONS: { id: PipelineId; label: string }[] = [
  { id: 'review-only', label: 'Revisar' },
  { id: 'feature', label: 'Implementar' },
  { id: 'plan-only', label: 'Só planejar' },
];

const HEADLINE: Record<PipelineId, string> = {
  'review-only': 'revisão de código',
  feature: 'mudança no código',
  'plan-only': 'só o plano',
};

const RUN_LABEL: Record<PipelineId, string> = {
  'review-only': 'Rodar revisão',
  feature: 'Rodar',
  'plan-only': 'Planejar',
};

const STEPS: Record<PipelineId, string[]> = {
  'review-only': ['Checks do projeto', 'Review independente', 'Relatório com achados'],
  feature: ['Plano', 'Execução numa branch nova', 'Checks', 'Review', 'Entrega'],
  'plan-only': ['Plano', 'Documento do plano'],
};

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

// What the "Entendi" card shows for a proposal from POST /api/intent.
export function proposalCard(p: Proposal): {
  headline: string;
  runLabel: string;
  steps: string[];
  footnote: string;
  facts: { label: string; value: string }[];
} {
  const review = p.pipeline === 'review-only';
  return {
    headline: `Entendi: ${HEADLINE[p.pipeline]}`,
    runLabel: RUN_LABEL[p.pipeline],
    steps: STEPS[p.pipeline],
    footnote: p.pipeline === 'feature' ? 'Sua branch não muda: tudo acontece numa worktree' : 'Nada no seu código é alterado',
    facts:
      review && p.target
        ? [
            { label: 'Arquivos', value: String(p.files) },
            { label: 'Linhas alteradas', value: String(p.lines) },
            { label: 'Inclui', value: p.target === 'worktree' ? `não commitado${p.commits ? ` + ${plural(p.commits, 'commit', 'commits')}` : ''}` : plural(p.commits, 'commit', 'commits') },
          ]
        : [],
  };
}

// POST /api/intent answers with a proposal, or with the question when nothing shows the repository.
export type IntentAnswer = Proposal | RepoQuestion;

export const isRepoQuestion = (answer: IntentAnswer): answer is RepoQuestion => 'needs' in answer;

const MAX_PATH = 36;

// A path that fits a button: the start gives way, since the folders next to the repository tell two copies apart.
function compactPath(path: string): string {
  const short = shortPath(path);
  if (short.length <= MAX_PATH) return short;
  const parts = short.split('/');
  let tail = parts.pop()!;
  for (let next = parts.pop(); next !== undefined && next.length + tail.length + 3 <= MAX_PATH; next = parts.pop()) tail = `${next}/${tail}`;
  return `…/${tail}`;
}

// The question card: one button per option (name and short path), then "Outro". Nothing is preselected.
export function repoQuestionView(q: RepoQuestion): {
  title: string;
  options: { id: string; label: string; detail: string; path: string }[];
  empty: string | null;
} {
  return {
    title: q.summary,
    options: q.options.map((o) => ({ id: o.id, label: o.name, detail: compactPath(o.path), path: o.path })),
    empty: q.options.length ? null : 'Nenhum repositório registrado ainda: informe a pasta em “Outro”.',
  };
}

// What "Outro" sends to POST /api/repos: a folder of this machine (full path), or a GitHub link that the harness
// clones. The server checks the folder is a git repository and the link is GitHub's.
export function otherRepo(text: string): { body: { path: string } | { url: string }; action: string } | { error: string } {
  const value = text.trim();
  if (value.startsWith('/')) return { body: { path: value }, action: 'Usar esta pasta' };
  if (/^(https:\/\/github\.com\/|git@github\.com:)[\w.-]+\/[\w.-]+/i.test(value)) return { body: { url: value }, action: 'Clonar e usar' };
  return { error: 'Informe o caminho completo da pasta (começando com /) ou o link do repositório no GitHub.' };
}

const EVIDENCE: Record<RepoEvidence['kind'], (text: string) => string> = {
  name: (text) => `pelo nome “${text}” no pedido`,
  path: (text) => `pelo caminho ${text} no pedido`,
  remote: (text) => `pelo link ${text} no pedido`,
  follow_up: (text) => `continua o run ${text}`,
  chosen: () => 'escolhido por você',
};

// Which repository the "Entendi" card is about, and how the request showed it.
export function repoLine(p: Proposal): { repo: string; path: string; how: string } | null {
  if (!p.repo_id || !p.repo_evidence) return null;
  return { repo: p.repo_id, path: compactPath(p.repo), how: EVIDENCE[p.repo_evidence.kind](p.repo_evidence.text) };
}

// The body of POST /api/runs for a confirmed proposal. The repository is never sent as is: the server resolves
// it again from the same request and the same choice, so the run records the evidence the card showed.
export function runRequest(prompt: string, p: Proposal, chosen: string | undefined, mode?: 'quick' | 'standard' | 'full') {
  return {
    prompt: prompt.trim(),
    pipeline: p.pipeline,
    ...(chosen ? { chosen } : {}),
    ...(p.target ? { target: p.target } : {}),
    ...(p.issue ? { issue: p.issue.number } : {}),
    ...(mode ? { mode } : {}),
  };
}
