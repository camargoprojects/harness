import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { parse, stringify } from 'yaml';
import { git } from '../maestro/workspace.js';
import { productOfRemote } from './products.js';
import { parseArtifact, RepoRegistrySchema, type ProductFile, type RepoEntry, type RepoEvidence, type Run } from './schemas.js';

// The repositories the harness may send work to, on this machine only: ~/.orchestrator/repos.yaml.
export const REPOS_FILE = 'repos.yaml';

const reposPath = (home: string) => join(home, REPOS_FILE);

// git@github.com:owner/name.git, https://github.com/owner/name(.git) and ssh://git@github.com/owner/name
// become github.com/owner/name; any credential in the URL is dropped. Other hosts have no GitHub remote.
export function normalizeRemote(url: string): string | null {
  const match = /^(?:https:\/\/(?:[^@/]+@)?|ssh:\/\/git@|git@)github\.com[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(url.trim());
  return match ? `github.com/${match[1]}/${match[2]}` : null;
}

function kebab(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function uniqueId(name: string, repos: RepoEntry[]): string {
  const base = kebab(name) || 'repo';
  const taken = new Set(repos.map((r) => r.id));
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  return id;
}

// The real path of the repository's top folder, so one repository is never registered twice.
function toplevel(path: string): string {
  const absolute = resolve(path);
  if (!existsSync(absolute)) throw new Error(`O caminho ${absolute} não existe.`);
  try {
    return realpathSync(git(absolute, ['rev-parse', '--show-toplevel']));
  } catch {
    throw new Error(`${absolute} não é um repositório git.`);
  }
}

function newEntry(top: string, repos: RepoEntry[], addedAt: string): RepoEntry {
  let remote: string | null = null;
  try {
    remote = normalizeRemote(git(top, ['remote', 'get-url', 'origin']));
  } catch {
    // No origin: the repository is registered without a remote.
  }
  const name = remote ? remote.slice(remote.lastIndexOf('/') + 1) : basename(top);
  return { id: uniqueId(name, repos), name, aliases: [], path: top, remote, added_at: addedAt };
}

// What the panel knew before the registry: repositories a session opened (repos.json) and those of runs,
// most recent use first, leaving out the ones that are gone (the criterion of knownRepoDetails).
function legacyRepos(home: string): { path: string; used_at: string }[] {
  const used = new Map<string, string>();
  const use = (path: unknown, at: unknown) => {
    if (typeof path !== 'string' || typeof at !== 'string' || Number.isNaN(Date.parse(at))) return;
    const iso = new Date(at).toISOString();
    if ((used.get(path) ?? '') < iso) used.set(path, iso);
  };
  const recent = join(home, 'repos.json');
  if (existsSync(recent)) {
    try {
      const list: unknown = JSON.parse(readFileSync(recent, 'utf8'));
      if (Array.isArray(list)) for (const item of list as { path?: unknown; used_at?: unknown }[]) use(item?.path, item?.used_at);
    } catch {
      // A damaged list is ignored, as the panel always did.
    }
  }
  const runs = join(home, 'runs');
  for (const id of existsSync(runs) ? readdirSync(runs).filter((dir) => /^\d+$/.test(dir)) : []) {
    const file = join(runs, id, 'run.json');
    if (!existsSync(file)) continue;
    const run = JSON.parse(readFileSync(file, 'utf8')) as { repo?: unknown; created_at?: unknown };
    use(run.repo, run.created_at);
  }
  return [...used]
    .sort((a, b) => b[1].localeCompare(a[1]))
    .filter(([path]) => existsSync(join(path, '.git')))
    .map(([path, used_at]) => ({ path, used_at }));
}

function importLegacy(home: string): RepoEntry[] {
  const repos: RepoEntry[] = [];
  for (const { path, used_at } of legacyRepos(home)) {
    let top: string;
    try {
      top = toplevel(path);
    } catch {
      continue;
    }
    if (!repos.some((r) => r.path === top)) repos.push(newEntry(top, repos, used_at));
  }
  return repos;
}

export function saveRepos(home: string, repos: RepoEntry[]): void {
  const valid = parseArtifact(RepoRegistrySchema, repos, REPOS_FILE);
  mkdirSync(home, { recursive: true });
  writeFileSync(reposPath(home), stringify(valid));
}

// The first read without repos.yaml imports what the panel knew, without aliases, and writes the file.
export function loadRepos(home: string): RepoEntry[] {
  const file = reposPath(home);
  if (!existsSync(file)) {
    const imported = importLegacy(home);
    saveRepos(home, imported);
    return imported;
  }
  return parseArtifact(RepoRegistrySchema, parse(readFileSync(file, 'utf8')) ?? [], file);
}

// Registers the repository that contains path; one already registered is returned as it is.
export function addRepo(home: string, path: string, now: Date): { repo: RepoEntry; added: boolean } {
  const top = toplevel(path);
  const repos = loadRepos(home);
  const known = repos.find((r) => r.path === top);
  if (known) return { repo: known, added: false };
  const repo = newEntry(top, repos, now.toISOString());
  saveRepos(home, [...repos, repo]);
  return { repo, added: true };
}

function registered(repos: RepoEntry[], id: string): RepoEntry {
  const repo = repos.find((r) => r.id === id);
  if (!repo) throw new Error(`Nenhum repositório registrado com o id ${id}. Veja os ids com: orc repos list`);
  return repo;
}

// A link, not a folder: what `orc repos add` hands to addRepoFromUrl.
export function isRepoLink(text: string): boolean {
  return /^(https?:\/\/|git@|ssh:\/\/)/i.test(text.trim());
}

// The GitHub remote of a folder that is itself the top of a git repository; null for anything else.
export function originOf(dir: string): string | null {
  try {
    if (realpathSync(git(dir, ['rev-parse', '--show-toplevel'])) !== realpathSync(dir)) return null;
    return normalizeRemote(git(dir, ['remote', 'get-url', 'origin']));
  } catch {
    return null;
  }
}

// A repository given by its GitHub link: the registered one when its remote is known; otherwise cloned with
// `gh repo clone` into projectsDir/<name> and registered. A folder already there is used only when it is a
// clone of the same remote. Nothing is ever deleted.
export function addRepoFromUrl(
  home: string,
  url: string,
  now: Date,
  options: { projectsDir: string; gh: (cwd: string, args: string[]) => string },
): { repo: RepoEntry; added: boolean; cloned: boolean } {
  const remote = normalizeRemote(url);
  const [, owner, name] = (remote ?? '').split('/');
  if (!remote || !owner || !name || /^\.{1,2}$/.test(name)) {
    throw new Error('Use o link do repositório no GitHub: https://github.com/<dono>/<nome> ou git@github.com:<dono>/<nome>.git.');
  }
  const same = (other: string | null) => other?.toLowerCase() === remote.toLowerCase();
  const known = loadRepos(home).find((r) => same(r.remote));
  if (known) return { repo: known, added: false, cloned: false };
  const target = join(options.projectsDir, name);
  if (existsSync(target)) {
    if (!same(originOf(target))) {
      throw new Error(`A pasta ${target} já existe e não é um clone de ${remote}. Nada foi apagado: mude o nome da pasta ou o projects_dir no config.yaml.`);
    }
    return { ...addRepo(home, target, now), cloned: false };
  }
  mkdirSync(options.projectsDir, { recursive: true });
  try {
    options.gh(options.projectsDir, ['repo', 'clone', `${owner}/${name}`, target]);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    if (/ENOENT/.test(detail)) throw new Error('Para clonar pelo link, instale o GitHub CLI (`gh`) e faça `gh auth login`.', { cause: error });
    throw new Error(`Não consegui clonar ${owner}/${name}: ${detail.split('\n').slice(-3).join(' ').trim()}`, { cause: error });
  }
  return { ...addRepo(home, target, now), cloned: true };
}

export function getRepo(home: string, id: string): RepoEntry {
  return registered(loadRepos(home), id);
}

export function setAliases(home: string, id: string, aliases: string[]): RepoEntry {
  const repos = loadRepos(home);
  const repo = registered(repos, id);
  repo.aliases = [...new Set(aliases.map((alias) => alias.trim()).filter(Boolean))];
  saveRepos(home, repos);
  return repo;
}

// Only the entry goes; the repository's files stay where they are.
export function removeRepo(home: string, id: string): RepoEntry {
  const repos = loadRepos(home);
  const repo = registered(repos, id);
  saveRepos(home, repos.filter((r) => r !== repo));
  return repo;
}

export interface RepoUse {
  repo: RepoEntry;
  used_at: string;
  // The latest run in the repository, when it is newer than the registration.
  run_id: string | null;
}

// Most recent use first: the latest run in the repository, or when it was registered.
export function byRecentUse(repos: RepoEntry[], runs: Pick<Run, 'repo' | 'created_at' | 'run_id'>[]): RepoUse[] {
  return repos
    .map((repo) => {
      const last = runs.filter((run) => run.repo === repo.path).sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
      return last && last.created_at > repo.added_at ? { repo, used_at: last.created_at, run_id: last.run_id } : { repo, used_at: repo.added_at, run_id: null };
    })
    .sort((a, b) => b.used_at.localeCompare(a.used_at));
}

export type RepoResolution = { status: 'resolved'; repo: RepoEntry; evidence: RepoEvidence } | { status: 'ask'; options: RepoEntry[] };

export interface ResolveExtra {
  // The id the developer picked among the options.
  chosen?: string;
  // The run the request continues, with the repository recorded in it.
  followUp?: { run_id: string; repo: string };
  // The harness products: a product's name or alias names every repository it lists.
  products?: ProductFile[];
}

const MAX_OPTIONS = 3;
// Words of a request that say nothing about which repository it is.
const GENERIC = new Set(['repo', 'repos', 'repositorio', 'repositorios', 'projeto', 'projetos']);

// Lowercase, no accents, anything but letters and digits as a space: "Diaconia_Node!" becomes "diaconia node".
function words(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const names = (repo: RepoEntry) => [repo.id, repo.name, ...repo.aliases];

// The deepest registered repository that contains path (a repository may live inside another).
function containing(path: string, repos: RepoEntry[]): RepoEntry | undefined {
  return repos.filter((r) => path === r.path || path.startsWith(`${r.path}/`)).sort((a, b) => b.path.length - a.path.length)[0];
}

// The repository a request is about, only with evidence that code checks, in this order: the developer's
// choice, the run it continues, an absolute path, a GitHub link or owner/name equal to the remote, the id,
// name or an alias as whole words, then the name or an alias of its product. One match resolves; several
// are the options. Without evidence it asks, offering the repositories that share a word with the request,
// else the first ones of `repos` (callers order them by recent use). It never falls back to a default.
export function resolveRepo(request: string, repos: RepoEntry[], extra: ResolveExtra = {}): RepoResolution {
  const resolved = (repo: RepoEntry, kind: RepoEvidence['kind'], text: string): RepoResolution => ({ status: 'resolved', repo, evidence: { kind, text } });
  const ask = (options: RepoEntry[]): RepoResolution => ({ status: 'ask', options: options.slice(0, MAX_OPTIONS) });
  const decide = (matches: [RepoEntry, string][], kind: RepoEvidence['kind']): RepoResolution | null => {
    const first = new Map<RepoEntry, string>();
    for (const [repo, text] of matches) if (!first.has(repo)) first.set(repo, text);
    const distinct = [...first];
    if (distinct.length === 1) return resolved(distinct[0]![0], kind, distinct[0]![1]);
    return distinct.length ? ask(distinct.map(([repo]) => repo)) : null;
  };

  if (extra.chosen !== undefined) return resolved(registered(repos, extra.chosen), 'chosen', extra.chosen);
  const continued = extra.followUp ? containing(extra.followUp.repo, repos) : undefined;
  if (continued && extra.followUp) return resolved(continued, 'follow_up', extra.followUp.run_id);

  const paths = [...request.matchAll(/(?:^|[\s"'`(])(\/[^\s"'`)]+)/g)].map((m) => m[1]!.replace(/[.,;:!?]+$/, '').replace(/\/+$/, ''));
  const byPath = decide(paths.flatMap((path): [RepoEntry, string][] => {
    const repo = containing(path, repos);
    return repo ? [[repo, path]] : [];
  }), 'path');
  if (byPath) return byPath;

  // A GitHub link anywhere in a word, or a word that is exactly owner/name.
  const byRemote = decide(request.split(/\s+/).flatMap((word): [RepoEntry, string][] => {
    const text = word.replace(/^[("'`<]+|[)"'`>.,;:!?]+$/g, '');
    const match = /github\.com[/:]([\w.-]+)\/([\w.-]+)/i.exec(text) ?? /^([\w.-]+)\/([\w.-]+)$/.exec(text);
    const remote = match ? `github.com/${match[1]}/${match[2]!.replace(/\.git$/i, '')}`.toLowerCase() : null;
    const repo = remote ? repos.find((r) => r.remote?.toLowerCase() === remote) : undefined;
    return repo ? [[repo, text]] : [];
  }), 'remote');
  if (byRemote) return byRemote;

  // A path or link that matched nothing above is not a name: "github.com/other/diaconia-node" is another repository.
  const said = ` ${words(request.split(/\s+/).filter((word) => !word.includes('/')).join(' '))} `;
  const saidOne = (candidates: string[]) => candidates.find((candidate) => words(candidate) && said.includes(` ${words(candidate)} `));
  const byName = decide(repos.flatMap((repo): [RepoEntry, string][] => {
    const name = saidOne(names(repo));
    return name ? [[repo, name]] : [];
  }), 'name');
  if (byName) return byName;

  // "o repo da diaconia": the product names all its repositories, so one resolves and two are the options.
  const byProduct = decide(repos.flatMap((repo): [RepoEntry, string][] => {
    const product = repo.remote && extra.products ? productOfRemote(extra.products, repo.remote) : undefined;
    const name = product && saidOne([product.id, product.name, ...product.aliases]);
    return name ? [[repo, name]] : [];
  }), 'name');
  if (byProduct) return byProduct;

  const requestWords = new Set(words(request).split(' ').filter((w) => w.length >= 3 && !GENERIC.has(w)));
  const related = repos.filter((repo) => names(repo).some((candidate) => words(candidate).split(' ').some((w) => requestWords.has(w))));
  return ask(related.length ? related : repos);
}
