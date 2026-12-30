import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PRODUCTS_DIR, listProducts, productOfRemote } from '../config/products.js';
import { PROJECT_FILE, parseProjectFile, projectState, readProjectFile } from '../config/project.js';
import { originOf } from '../config/repos.js';
import { estimateTokens } from '../lessons/lessons.js';
import { KNOWLEDGE_DIR, knowledgeCatalog } from '../knowledge/knowledge.js';

export const MIN_CLAUDE_VERSION = '2.1.293';
export const MIN_NODE_MAJOR = 24;

export interface CommandResult {
  ok: boolean;
  stdout: string;
}

export type RunCommand = (cmd: string, args: string[]) => Promise<CommandResult>;

export interface CheckResult {
  name: string;
  ok: boolean;
  detail: string;
  fix?: string;
}

// execFile (no shell) so arguments are never interpreted by a shell.
export const runCommand: RunCommand = (cmd, args) =>
  new Promise((resolve) => {
    execFile(cmd, args, { timeout: 15_000 }, (error, stdout, stderr) => {
      resolve({ ok: !error, stdout: `${stdout}${stderr}` });
    });
  });

export function parseVersion(text: string): [number, number, number] | null {
  const match = /(\d+)\.(\d+)\.(\d+)/.exec(text);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function isAtLeast(version: [number, number, number], minimum: [number, number, number]): boolean {
  for (let i = 0; i < 3; i++) {
    if (version[i]! !== minimum[i]!) return version[i]! > minimum[i]!;
  }
  return true;
}

async function checkClaude(run: RunCommand): Promise<CheckResult> {
  const result = await run('claude', ['--version']);
  const version = result.ok ? parseVersion(result.stdout) : null;
  if (!version) {
    return { name: 'claude', ok: false, detail: 'não encontrado', fix: 'instale o Claude Code' };
  }
  const ok = isAtLeast(version, parseVersion(MIN_CLAUDE_VERSION)!);
  return {
    name: 'claude',
    ok,
    detail: ok ? version.join('.') : `${version.join('.')} (mínimo ${MIN_CLAUDE_VERSION})`,
    ...(ok ? {} : { fix: 'claude update' }),
  };
}

async function checkGh(run: RunCommand): Promise<CheckResult> {
  const installed = await run('gh', ['--version']);
  if (!installed.ok) {
    return { name: 'gh', ok: false, detail: 'não encontrado', fix: 'brew install gh' };
  }
  const auth = await run('gh', ['auth', 'status']);
  return auth.ok
    ? { name: 'gh', ok: true, detail: 'autenticado' }
    : { name: 'gh', ok: false, detail: 'não autenticado', fix: 'gh auth login' };
}

async function checkGitleaks(run: RunCommand): Promise<CheckResult> {
  const result = await run('gitleaks', ['version']);
  return result.ok
    ? { name: 'gitleaks', ok: true, detail: result.stdout.trim() }
    : { name: 'gitleaks', ok: false, detail: 'não encontrado', fix: 'brew install gitleaks' };
}

function checkNode(nodeVersion: string): CheckResult {
  const major = Number(nodeVersion.split('.')[0]);
  const ok = major >= MIN_NODE_MAJOR;
  return {
    name: 'node',
    ok,
    detail: ok ? nodeVersion : `${nodeVersion} (mínimo ${MIN_NODE_MAJOR})`,
    ...(ok ? {} : { fix: `instale o Node ${MIN_NODE_MAJOR}` }),
  };
}

// With a repository, its checks too; with the harness checkout as well, the product the repository belongs to.
export async function runChecks(run: RunCommand, nodeVersion: string, repo?: string, harnessRoot?: string): Promise<CheckResult[]> {
  return [
    checkNode(nodeVersion),
    await checkClaude(run),
    await checkGh(run),
    await checkGitleaks(run),
    ...(repo ? [checkClaudeMd(repo), checkProjectFile(repo), ...checkKnowledge(repo)] : []),
    ...(repo && harnessRoot ? [checkProduct(repo, harnessRoot)] : []),
  ];
}

// Every gate session loads the target repo's project memory; with the agent prompt and up to
// 1,500 tokens of lessons it must stay near the ~3k always-loaded budget (plan, section 10.3).
export const CLAUDE_MD_MAX_LINES = 200;
export const CLAUDE_MD_MAX_TOKENS = 1500;
const MEMORY_FILES = ['CLAUDE.md', join('.claude', 'CLAUDE.md'), 'CLAUDE.local.md'];

export function checkClaudeMd(repo: string): CheckResult {
  const found = MEMORY_FILES.filter((f) => existsSync(join(repo, f)));
  if (!found.length) return { name: 'CLAUDE.md', ok: true, detail: 'ausente no repo (nada carregado sempre)' };
  const texts = found.map((f) => readFileSync(join(repo, f), 'utf8'));
  const tokens = texts.reduce((sum, t) => sum + estimateTokens(t), 0);
  const tooLong = found.filter((_, i) => texts[i]!.split('\n').length > CLAUDE_MD_MAX_LINES);
  // @imports are expanded at startup, so their size counts too; we only flag them.
  const imports = texts.some((t) => /^@\S+/m.test(t));
  const ok = tokens <= CLAUDE_MD_MAX_TOKENS && !tooLong.length;
  const detail = `${found.join(' + ')}: ~${tokens} tokens (máx. ${CLAUDE_MD_MAX_TOKENS})${tooLong.length ? `; acima de ${CLAUDE_MD_MAX_LINES} linhas: ${tooLong.join(', ')}` : ''}${imports ? '; tem @imports (não medidos)' : ''}`;
  return { name: 'CLAUDE.md', ok, detail, ...(ok ? {} : { fix: 'mova regras para .claude/rules/ com paths:, skills ou hooks' }) };
}

// Informational unless the file is broken: a repository works without adopting the harness.
export function checkProjectFile(repo: string): CheckResult {
  const state = projectState(repo);
  if (state === 'absent') return { name: '.orchestrator', ok: true, detail: 'não adotado' };
  try {
    parseProjectFile(readProjectFile(repo, 'HEAD')!.text);
  } catch (error) {
    const message = error instanceof Error ? error.message.split('\n')[0]! : String(error);
    return { name: '.orchestrator', ok: false, detail: message.slice(0, 160), fix: `corrija ${PROJECT_FILE}` };
  }
  return { name: '.orchestrator', ok: true, detail: state === 'committed' ? 'commitado no repositório' : 'só nesta máquina (fora do git)' };
}

// Only for repositories that keep a knowledge base; read from HEAD, like a run reads it from its base.
export function checkKnowledge(repo: string): CheckResult[] {
  let summary;
  try {
    summary = knowledgeCatalog(repo, 'HEAD');
  } catch {
    return [];
  }
  if (!summary.bases.length && !summary.problems.length) return [];
  const entries = summary.bases.reduce((sum, b) => sum + b.entries, 0);
  const counts = `${summary.bases.length} base(s), ${summary.bases.filter((b) => b.default).length} no padrão, ${entries} entradas`;
  if (!summary.problems.length) return [{ name: 'conhecimento', ok: true, detail: counts }];
  const [first] = summary.problems;
  const more = summary.problems.length > 1 ? ` (e mais ${summary.problems.length - 1})` : '';
  return [{ name: 'conhecimento', ok: false, detail: `${counts}; ignorado: ${first!.path}: ${first!.reason}${more}`.slice(0, 240), fix: `corrija em ${KNOWLEDGE_DIR}` }];
}

// Informational: the product whose products/<id>/product.yaml lists the repository's remote. Broken product
// files fail, since every request reads them.
export function checkProduct(repo: string, harnessRoot: string): CheckResult {
  let products;
  try {
    products = listProducts(harnessRoot);
  } catch (error) {
    const message = error instanceof Error ? error.message.replace(/\s*\n\s*/g, ' ') : String(error);
    return { name: 'produto', ok: false, detail: message.slice(0, 240), fix: `corrija em ${PRODUCTS_DIR}/ do harness` };
  }
  const remote = originOf(repo);
  const product = remote ? productOfRemote(products, remote) : undefined;
  return { name: 'produto', ok: true, detail: product ? `${product.name} (${PRODUCTS_DIR}/${product.id})` : 'sem produto' };
}

export function formatReport(results: CheckResult[]): string {
  const lines = results.map((r) => {
    const status = (r.ok ? 'OK' : 'FALHA').padEnd(5);
    const fix = r.fix ? `  ->  ${r.fix}` : '';
    return `${status} ${r.name.padEnd(9)} ${r.detail}${fix}`;
  });
  const failed = results.filter((r) => !r.ok).length;
  lines.push(failed === 0 ? '\nAmbiente pronto.' : `\n${failed} item(ns) com problema.`);
  return lines.join('\n');
}
