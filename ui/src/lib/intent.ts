import type { PipelineId, Proposal } from '../../../src/cli/intent.js';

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
