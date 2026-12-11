import type { InstructionFile } from '../../../src/config/assembler.js';
import type { OrcEvent } from '../../../src/config/schemas.js';
import type { ContextReport } from '../../../src/gates/llm.js';
import type { KnowledgeExplanation } from '../../../src/knowledge/knowledge.js';
import type { LessonExplanation } from '../../../src/lessons/lessons.js';

export type GateContext = ContextReport & { seq: number; gate: string };

// Sessions of a run in order, one per Claude call, from the context.assembled events.
export function runContexts(events: OrcEvent[]): GateContext[] {
  return events
    .filter((e) => e.type === 'context.assembled' && e.gate)
    .map((e) => ({ ...(e.data as unknown as ContextReport), seq: e.seq, gate: e.gate! }));
}

export interface Part {
  key: 'agent' | 'instructions' | 'lessons' | 'knowledge' | 'prompt' | 'claude';
  label: string;
  tokens: number;
  pct: number;
}

const PART_LABEL: Record<Part['key'], string> = {
  agent: 'Agente',
  instructions: 'Instruções do repo',
  lessons: 'Lições',
  knowledge: 'Conhecimento',
  prompt: 'Entradas',
  claude: 'Claude Code e ferramentas',
};

// What the first turn's context was made of; the rest of the measured tokens is Claude Code itself.
// Knowledge shows only when the session got some.
export function composition(report: ContextReport): Part[] {
  const knowledge = report.parts.knowledge ?? 0;
  const known = report.parts.agent + report.parts.instructions + report.parts.lessons + knowledge + report.parts.prompt;
  const total = Math.max(report.context_tokens ?? known, known);
  const tokens: Record<Part['key'], number> = { ...report.parts, knowledge, claude: total - known };
  const keys = (Object.keys(PART_LABEL) as Part['key'][]).filter((key) => key !== 'knowledge' || knowledge > 0);
  return keys.map((key) => ({
    key,
    label: PART_LABEL[key],
    tokens: tokens[key],
    pct: total ? Math.round((tokens[key] / total) * 100) : 0,
  }));
}

export function instructionNote(f: InstructionFile): string {
  const size = `${f.tokens} tokens`;
  switch (f.status) {
    case 'loaded':
      return f.path.startsWith('.claude/rules/') ? `${size} · regra sem paths: vale para toda a sessão` : `${size} · carregado no início da sessão`;
    case 'matched':
      return `${size} · entra quando a sessão ler ${f.matched} (paths: ${f.paths.join(', ')})`;
    case 'not_matched':
      return `nenhum arquivo da tarefa casou com ${f.paths.join(', ')}`;
    case 'not_imported':
      return `existe, mas nenhum CLAUDE.md o importa com @AGENTS.md: o Claude Code não o lê`;
  }
}

export function lessonReason(l: LessonExplanation): string {
  const hits = [...l.globs.map((g) => `arquivo ${g.file} (${g.glob})`), ...l.keywords.map((k) => `a palavra “${k}”`)];
  switch (l.decision) {
    case 'loaded':
      return hits.length ? `casou: ${hits.join(' e ')}` : 'vale para toda sessão desta etapa';
    case 'other_gate':
      return 'não é para esta etapa';
    case 'no_match':
      return 'nenhum arquivo ou palavra casou';
    case 'over_cap':
      return 'ficou de fora pelo limite de lições por sessão';
  }
}

const KNOWLEDGE_TYPE: Record<KnowledgeExplanation['type'], string> = {
  rule: 'regra',
  glossary: 'glossário',
  decision: 'decisão',
  integration: 'integração',
  failure: 'falha conhecida',
  flow: 'fluxo',
};
export const knowledgeType = (k: KnowledgeExplanation) => KNOWLEDGE_TYPE[k.type];

export function knowledgeReason(k: KnowledgeExplanation): string {
  const hits = [...k.globs.map((g) => `arquivo ${g.file} (${g.glob})`), ...k.keywords.map((w) => `a palavra “${w}”`)];
  switch (k.decision) {
    case 'loaded':
      if (k.cited) return 'citada pelo plano';
      return hits.length ? `casou: ${hits.join(' e ')}` : 'sem escopo: vale para toda sessão desta etapa';
    case 'other_gate':
      return 'a base não está ligada a esta etapa';
    case 'no_match':
      return 'nenhum arquivo ou palavra casou';
    case 'not_cited':
      return 'o plano não citou esta entrada';
    case 'over_cap':
      return 'ficou de fora pelo limite de tokens de conhecimento';
  }
}

// One line for the activity feed, e.g. "contexto: CLAUDE.md · 2 lições · 12.448 tokens".
export function contextLine(report: ContextReport): string {
  if (report.resumed) return 'contexto: sessão retomada (continua a conversa anterior)';
  const files = report.instructions.filter((f) => f.status === 'loaded').map((f) => f.path.split('/').pop()!);
  const loaded = report.lessons.filter((l) => l.decision === 'loaded').length;
  const knowledge = (report.knowledge ?? []).filter((k) => k.decision === 'loaded').length;
  return [
    'contexto:',
    [
      files.length ? files.join(', ') : 'sem instruções do repo',
      loaded === 1 ? '1 lição' : `${loaded} lições`,
      ...(knowledge ? [knowledge === 1 ? '1 entrada de conhecimento' : `${knowledge} entradas de conhecimento`] : []),
      ...(report.context_tokens !== null ? [`${report.context_tokens.toLocaleString('pt-BR')} tokens`] : []),
    ].join(' · '),
  ].join(' ');
}
