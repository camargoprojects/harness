import type { CheckResult } from '../../../src/cli/doctor.js';
import type { KnownRepo } from '../../../src/cli/panel.js';

interface CheckInfo {
  purpose: string;
  // Why runs cannot succeed without it; empty when the harness works around a failure.
  blocks: string;
  section: 'machine' | 'repo';
}

const CHECK_INFO: Record<string, CheckInfo> = {
  gitleaks: { purpose: 'Check de segredos. Sem ele, nenhum run que muda código fica verde.', blocks: 'o check de segredos falha em todo run', section: 'machine' },
  gh: { purpose: 'Abre o pull request na entrega. Sem ele, a entrega fica numa branch local.', blocks: '', section: 'machine' },
  claude: { purpose: 'Roda as etapas.', blocks: 'as etapas não rodam', section: 'machine' },
  node: { purpose: 'Roda o harness.', blocks: 'o harness não roda direito', section: 'machine' },
  '.orchestrator': {
    purpose: 'Configurações do harness neste repositório: comandos do projeto, checks extras e lições do time.',
    blocks: '',
    section: 'repo',
  },
  'CLAUDE.md': { purpose: 'Carregado em toda etapa; precisa caber em ~1.500 tokens.', blocks: '', section: 'repo' },
  produto: {
    purpose: 'Produto a que o repositório pertence, segundo o products/<id>/product.yaml do harness. Um pedido que cita o produto, ou um apelido dele, chega a este repositório.',
    blocks: '',
    section: 'repo',
  },
  conhecimento: {
    purpose: 'Base de conhecimento do produto (.orchestrator/knowledge): regras, glossário e decisões que as etapas consultam.',
    blocks: '',
    section: 'repo',
  },
};

export interface CheckView extends CheckResult {
  purpose: string;
  blocks: string;
  section: 'machine' | 'repo';
}

// What is missing comes first; otherwise the order of the checks is kept.
export function checkViews(checks: CheckResult[]): CheckView[] {
  const views = checks.map((c) => ({ ...c, ...(CHECK_INFO[c.name] ?? { purpose: '', blocks: '', section: 'machine' as const }) }));
  return [...views.filter((c) => !c.ok), ...views.filter((c) => c.ok)];
}

export function checkSummary(checks: CheckResult[]): { ok: number; missing: number; blocking: CheckView[] } {
  const views = checkViews(checks);
  return {
    ok: views.filter((c) => c.ok).length,
    missing: views.filter((c) => !c.ok).length,
    blocking: views.filter((c) => !c.ok && c.blocks),
  };
}

// "agora", "há 5 min", "há 3 h", "ontem", "há 4 dias".
export function sinceLabel(iso: string, now: Date): string {
  const minutes = Math.floor((now.getTime() - new Date(iso).getTime()) / 60_000);
  if (minutes < 2) return 'agora';
  if (minutes < 60) return `há ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `há ${hours} h`;
  const days = Math.floor(hours / 24);
  return days === 1 ? 'ontem' : `há ${days} dias`;
}

export function repoOrigin(repo: KnownRepo, now: Date): string {
  const when = sinceLabel(repo.used_at, now);
  return repo.via === 'run' && repo.run_id ? `run ${repo.run_id} · ${when}` : `Claude Code · ${when}`;
}

// Paths under the home folder read better as ~/...; the home is guessed from /Users/<name> or /home/<name>.
export function shortPath(path: string): string {
  return path.replace(/^\/(Users|home)\/[^/]+/, '~');
}

// Repositories to offer in the new request. A server from before `details` (an older build still
// running) only sends `repo`: offer that one instead of breaking the page.
export function repoChoices(info: { repo: string | null; details?: KnownRepo[] }, now: Date): KnownRepo[] {
  if (info.details) return info.details;
  return info.repo ? [{ path: info.repo, name: info.repo.split('/').filter(Boolean).pop() ?? info.repo, used_at: now.toISOString(), via: 'session', run_id: null }] : [];
}
