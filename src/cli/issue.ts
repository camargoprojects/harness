import { gh as realGh, type GhFn } from '../gates/deliver.js';

export interface Issue {
  number: number;
  title: string;
  url: string;
  body: string;
}

// "issue 12", "issue #12", "#12" or the issue's GitHub URL, anywhere in the request. Rules, not a model:
// the person sees the issue's title on the proposal and confirms it before anything runs.
const ISSUE_REF = [
  /github\.com\/[\w.-]+\/[\w.-]+\/issues\/(\d+)/i,
  /\bissues?\s*#?(\d+)\b/i,
  /(?:^|[\s(])#(\d+)\b/,
];

export function issueRef(text: string): number | null {
  for (const pattern of ISSUE_REF) {
    const match = pattern.exec(text);
    if (match) return Number(match[1]);
  }
  return null;
}

// The issue as GitHub has it now. Refuses a closed issue and explains, in pt-BR, a missing gh or issue.
export function readIssue(repo: string, number: number, ghFn: GhFn = realGh): Issue {
  let raw: string;
  try {
    raw = ghFn(repo, ['issue', 'view', String(number), '--json', 'number,title,body,url,state']);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    if (/ENOENT/.test(detail)) throw new Error('Para trabalhar a partir de uma issue, instale o GitHub CLI (`gh`) e faça `gh auth login`.', { cause: error });
    throw new Error(`Não consegui ler a issue #${number} deste repositório pelo gh: ${detail.split('\n').slice(-3).join(' ').trim()}`, { cause: error });
  }
  const issue = JSON.parse(raw) as Issue & { state: string };
  if (issue.state !== 'OPEN') throw new Error(`A issue #${number} já está fechada.`);
  return { number: issue.number, title: issue.title, url: issue.url, body: issue.body ?? '' };
}

const ACCEPTANCE_HEADING = /^#{1,4}\s*(crit[eé]rios? de aceite|acceptance criteria)\s*:?\s*$/i;
const ITEM = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.+?)\s*$/;

// Top-level list items under the "Critérios de aceite" / "Acceptance criteria" heading, up to the next heading.
export function issueAcceptance(body: string): string[] {
  const criteria: string[] = [];
  let inside = false;
  for (const line of body.split(/\r?\n/)) {
    if (/^#{1,6}\s/.test(line)) {
      inside = ACCEPTANCE_HEADING.test(line.trim());
      continue;
    }
    if (!inside || /^\s{2,}\S/.test(line)) continue;
    const item = ITEM.exec(line);
    if (item) criteria.push(item[1]!);
  }
  return criteria;
}

export interface NextIssue {
  number: number;
  title: string;
  milestone: string | null;
  url: string;
  // `pronta`: a run of the harness can do it; `interativa`: it needs an interactive session.
  how: 'harness' | 'interactive';
}

const MAX_NEXT = 3;

interface ListedIssue {
  number: number;
  title: string;
  url: string;
  body: string;
  labels: { name: string }[];
  milestone: { title: string } | null;
}

// The order to work in, decided by code: milestone title (issues without one last), then number. Only
// `pronta` or `interativa`, never `épico`, and none with a "Depende de #N" line whose #N is still open.
export function nextIssues(repo: string, ghFn: GhFn = realGh): NextIssue[] {
  let raw: string;
  try {
    raw = ghFn(repo, ['issue', 'list', '--state', 'open', '--limit', '500', '--json', 'number,title,url,body,labels,milestone']);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    if (/ENOENT/.test(detail)) throw new Error('Para ver as issues, instale o GitHub CLI (`gh`) e faça `gh auth login`.', { cause: error });
    throw new Error(`Não consegui listar as issues deste repositório pelo gh: ${detail.split('\n').slice(-3).join(' ').trim()}`, { cause: error });
  }
  const open = JSON.parse(raw) as ListedIssue[];
  const stillOpen = new Set(open.map((issue) => issue.number));
  const blocked = (body: string) =>
    body
      .split(/\r?\n/)
      .filter((line) => /depende de/i.test(line))
      .some((line) => [...line.matchAll(/#(\d+)/g)].some((match) => stillOpen.has(Number(match[1]))));
  const milestoneOrder = (a: ListedIssue, b: ListedIssue) => {
    if (!a.milestone || !b.milestone) return Number(!a.milestone) - Number(!b.milestone);
    return a.milestone.title.localeCompare(b.milestone.title, 'pt-BR', { numeric: true });
  };
  return open
    .filter((issue) => {
      const labels = issue.labels.map((label) => label.name);
      return !labels.includes('épico') && (labels.includes('pronta') || labels.includes('interativa')) && !blocked(issue.body ?? '');
    })
    .sort((a, b) => milestoneOrder(a, b) || a.number - b.number)
    .slice(0, MAX_NEXT)
    .map((issue) => ({
      number: issue.number,
      title: issue.title,
      milestone: issue.milestone?.title ?? null,
      url: issue.url,
      how: issue.labels.some((label) => label.name === 'interativa') ? 'interactive' : 'harness',
    }));
}

// "Próxima: #40 Registro de repositórios (C2), pelo harness", then the other candidates.
export function formatNextIssues(issues: NextIssue[]): string {
  if (!issues.length) return 'Nenhuma issue pronta agora: as abertas dependem de outra issue aberta, não têm a label `pronta` ou `interativa`, ou são épicos.';
  return issues
    .map((issue, i) => {
      const milestone = issue.milestone ? ` (${issue.milestone.split(' — ')[0]})` : '';
      return `${i ? 'Depois' : 'Próxima'}: #${issue.number} ${issue.title}${milestone}, ${issue.how === 'harness' ? 'pelo harness' : 'numa sessão interativa'}`;
    })
    .join('\n');
}

// The run's request: the issue is the specification; the developer's own words ride along.
export function issuePrompt(issue: Issue, request: string): string {
  const lines = [`GitHub issue #${issue.number}: ${issue.title}`, '', issue.body.trim()];
  if (request.trim()) lines.push('', `The developer's request: ${request.trim()}`);
  return lines.join('\n');
}
