import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { detectFlavor } from '../config/flavor.js';
import { PROJECT_FILE, isProjectApproved, parseProjectFile, projectCommands, projectHash, readProjectFile } from '../config/project.js';
import type { ProjectFile, ReviewTarget } from '../config/schemas.js';
import { diffStats, git, reviewTarget } from '../maestro/workspace.js';
import type { Env, RunArgs } from './commands.js';
import { issueAcceptance, issueRef, readIssue } from './issue.js';

export type PipelineId = NonNullable<RunArgs['pipeline']>;
export const PIPELINES: PipelineId[] = ['feature', 'plan-only', 'review-only'];

// Rules, not a model: the request is turned into a pipeline by code and the person confirms it before anything
// runs. In Claude Code the chat model may pass the pipeline explicitly; here we only read the words.
const ONLY_PLAN = /\b(s[oó]|apenas|somente)\s+(o\s+|um\s+)?plano\b|\b(plan only|only (a |the )?plan)\b/i;
const PLAN = /\bplanej\w*|\bplano\b|\bcomo (eu )?(faria|fa[cç]o|implementaria)\b|\bhow would (i|you|we)\b|\bplan\b/i;
const ACTION = /^\s*(por favor,?\s*|please,?\s*)?(implement\w*|adicion\w*|cri[ae]\w*|corrij\w*|corrig\w*|consert\w*|refator\w*|add|create|fix|refactor|build)\b/i;
const REVIEW = /\brevis[aãeoõ]\w*|\brevej\w*|\breview\w*|\bavali\w*\s+(\S+\s+){0,2}(c[oó]digo|mudan[cç]\w*|branch|pr)\b|\bolh\w*\s+(\S+\s+){0,2}c[oó]digo\b|\bpull request\b|\bpr\b/i;

export function classifyIntent(prompt: string): { pipeline: PipelineId; reason: string } {
  if (ONLY_PLAN.test(prompt)) return { pipeline: 'plan-only', reason: 'pede só o plano' };
  if (ACTION.test(prompt)) return { pipeline: 'feature', reason: 'começa pedindo uma mudança no código' };
  if (PLAN.test(prompt)) return { pipeline: 'plan-only', reason: 'pede um plano' };
  if (REVIEW.test(prompt)) return { pipeline: 'review-only', reason: 'pede uma revisão' };
  return { pipeline: 'feature', reason: 'pedido de mudança no código' };
}

export interface Proposal {
  pipeline: PipelineId;
  reason: string;
  // false when the request cannot run as proposed (nothing to review, no flavor); summary says why.
  ready: boolean;
  summary: string;
  repo: string;
  base: string;
  branch: string;
  target: ReviewTarget | null;
  commits: number;
  files: number;
  lines: number;
  // The GitHub issue named in the request ("issue 12", "#12" or its URL), read with gh.
  issue?: { number: number; title: string; url: string; criteria: number };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

// What the harness would do with a natural-language request, in one pt-BR line the person confirms.
// Reads git only; nothing is created or changed.
export function proposeRequest(env: Env, args: { prompt: string; repo: string; pipeline?: PipelineId }): Proposal {
  const repo = resolve(args.repo);
  git(repo, ['rev-parse', '--git-dir']);
  const intent = args.pipeline ? { pipeline: args.pipeline, reason: 'tipo escolhido' } : classifyIntent(args.prompt);
  const branch = git(repo, ['branch', '--show-current']) || 'HEAD';
  const base = intent.pipeline === 'review-only' ? 'main' : branch;
  const proposal: Proposal = { ...intent, ready: true, summary: '', repo, base, branch, target: null, commits: 0, files: 0, lines: 0 };

  const ref = issueRef(args.prompt);
  if (ref) {
    try {
      const issue = readIssue(repo, ref, env.gh);
      proposal.issue = { number: issue.number, title: issue.title, url: issue.url, criteria: issueAcceptance(issue.body).length };
    } catch (error) {
      return { ...proposal, ready: false, summary: error instanceof Error ? error.message : String(error) };
    }
  }

  let project: ProjectFile | null;
  let approval = '';
  try {
    const source = readProjectFile(repo, base);
    project = source ? parseProjectFile(source.text) : null;
    if (source && project && projectCommands(project).length && !isProjectApproved(env.home, projectHash(source.text))) {
      approval = ` Antes de rodar, você aprova nesta máquina os comandos de \`${PROJECT_FILE}\`.`;
    }
  } catch (error) {
    return { ...proposal, ready: false, summary: `O arquivo \`${PROJECT_FILE}\` do repositório tem um problema: ${error instanceof Error ? error.message : String(error)}` };
  }
  const known = project?.extends ? existsSync(join(env.harnessRoot, 'flavors', project.extends, 'flavor.yaml')) : !!detectFlavor(join(env.harnessRoot, 'flavors'), repo);
  if (!known) {
    return { ...proposal, ready: false, summary: 'Este repositório não tem um flavor compatível (hoje só projetos Node/TypeScript).' };
  }
  const request = proposal.issue
    ? `a issue #${proposal.issue.number} “${proposal.issue.title}” (${plural(proposal.issue.criteria, 'critério de aceite', 'critérios de aceite')})`
    : `“${args.prompt.trim()}”`;
  if (intent.pipeline === 'feature') {
    return { ...proposal, summary: `Implementar numa branch nova a partir de \`${branch}\`: ${request}. Plano, execução, checks e review.${approval}` };
  }
  if (intent.pipeline === 'plan-only') {
    return { ...proposal, summary: `Só planejar, sem alterar o código: ${request}.${approval}` };
  }

  const target = reviewTarget(repo, base);
  if (!target) {
    return { ...proposal, ready: false, summary: `Nada para revisar: não há mudanças não commitadas nem commits além de \`${base}\`.` };
  }
  const commits = Number(git(repo, ['rev-list', '--count', `${base}..HEAD`]));
  const stats = diffStats(repo, base, target);
  const what =
    target === 'worktree'
      ? `as mudanças não commitadas${commits ? ` e ${plural(commits, 'commit', 'commits')}` : ''}`
      : plural(commits, 'commit', 'commits');
  const size = `${plural(stats.files.length, 'arquivo', 'arquivos')}, ${plural(stats.lines, 'linha', 'linhas')}`;
  return {
    ...proposal,
    target,
    commits,
    files: stats.files.length,
    lines: stats.lines,
    summary: `Revisar ${what} ${branch === base ? `em \`${branch}\`` : `de \`${branch}\` contra \`${base}\``} (${size})${proposal.issue ? `, conferindo ${request}` : ''}: checks do projeto e review independente, sem alterar nada.${approval}`,
  };
}
