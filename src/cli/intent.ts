import { existsSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { detectFlavor } from '../config/flavor.js';
import { PROJECT_FILE, isProjectApproved, parseProjectFile, projectCommands, projectHash, readProjectFile } from '../config/project.js';
import { listProducts } from '../config/products.js';
import { byRecentUse, loadRepos, resolveRepo } from '../config/repos.js';
import type { ProjectFile, RepoEntry, RepoEvidence, ReviewTarget } from '../config/schemas.js';
import { diffStats, git, reviewTarget } from '../maestro/workspace.js';
import { listRuns, type Env, type RunArgs } from './commands.js';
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
  // The registered repository and how the request showed it (absent when the caller gave a path).
  repo_id?: string;
  repo_evidence?: RepoEvidence;
}

export const ASK_REPO = 'Em qual repositório devo fazer essa alteração?';

export type RepoOption = Pick<RepoEntry, 'id' | 'name' | 'path' | 'remote'>;

// What comes back instead of a proposal when nothing shows the repository: the developer picks an option
// (the request goes again with `chosen`) or names another one.
export interface RepoQuestion {
  ready: false;
  needs: 'repo';
  options: RepoOption[];
  summary: string;
}

export interface RepoRequest {
  prompt: string;
  // A registered id the caller suggests; it counts only when the evidence points to the same repository.
  repo?: string;
  chosen?: string;
  // The run this request continues.
  followUp?: string;
}

const question = (options: RepoEntry[]): RepoQuestion => ({
  ready: false,
  needs: 'repo',
  options: options.map(({ id, name, path, remote }) => ({ id, name, path, remote })),
  summary: ASK_REPO,
});

// The registered repository a request is about, with its evidence; otherwise the question with options.
export function requestRepo(env: Env, args: RepoRequest): { repo: RepoEntry; evidence: RepoEvidence } | RepoQuestion {
  const recent = byRecentUse(loadRepos(env.home), listRuns(env, Number.MAX_SAFE_INTEGER)).map((use) => use.repo);
  const suggested = args.repo === undefined ? undefined : recent.find((r) => r.id === args.repo);
  if (args.repo !== undefined && !suggested) throw new Error(`Nenhum repositório registrado com o id ${args.repo}. Veja os ids com: orc repos list`);
  let followUp: { run_id: string; repo: string } | undefined;
  if (args.followUp !== undefined) {
    if (!/^\d+$/.test(args.followUp) || !existsSync(join(env.home, 'runs', args.followUp, 'run.json'))) throw new Error(`O run ${args.followUp} não existe.`);
    const run = env.store.load(args.followUp);
    followUp = { run_id: run.run_id, repo: existsSync(run.repo) ? realpathSync(run.repo) : run.repo };
  }
  const result = resolveRepo(args.prompt, recent, {
    ...(args.chosen !== undefined ? { chosen: args.chosen } : {}),
    ...(followUp ? { followUp } : {}),
    products: listProducts(env.harnessRoot),
  });
  if (result.status === 'resolved' && (!suggested || result.repo === suggested)) return { repo: result.repo, evidence: result.evidence };
  // The suggestion goes first; a request that points elsewhere offers both.
  const options = result.status === 'resolved' ? [result.repo] : result.options;
  return question(suggested ? [suggested, ...options.filter((r) => r !== suggested)].slice(0, 3) : options);
}

// The proposal for a request whose repository the code found; the question when it did not.
export function proposeFor(env: Env, args: RepoRequest & { pipeline?: PipelineId }): Proposal | RepoQuestion {
  const target = requestRepo(env, args);
  if ('needs' in target) return target;
  const proposal = proposeRequest(env, { prompt: args.prompt, repo: target.repo.path, ...(args.pipeline ? { pipeline: args.pipeline } : {}) });
  return { ...proposal, repo_id: target.repo.id, repo_evidence: target.evidence };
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
