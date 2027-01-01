import { join, relative } from 'node:path';
import type { ConversationAction, RepoEntry } from '../config/schemas.js';
import type { PermissionRequest } from '../runner/gate-runner.js';

export const runsDir = (home: string) => join(home, 'runs');

// A path as the panel names it: from the id of the deepest registered repository, or from the runs folder.
export function placeOf(path: string, repos: RepoEntry[], home: string): string {
  const roots: [string, string][] = [...repos.map((r): [string, string] => [r.path, r.id]), [runsDir(home), 'runs']];
  const [root, label] = roots.filter(([dir]) => path === dir || path.startsWith(`${dir}/`)).sort((a, b) => b[0].length - a[0].length)[0] ?? [];
  return root === undefined ? path : [label, relative(root, path)].filter(Boolean).join('/');
}

const MAX_CONTENT_CHARS = 20_000;
const text = (value: unknown) => (typeof value === 'string' ? value : '');

// Characters that make a text look different from what it is (reordering, zero width) are shown by their code.
const plain = (value: string) => value.replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

function lines(content: string, mark: '+' | '-'): string[] {
  if (!content) return [];
  const all = content.replace(/\n$/, '').split('\n').map((line) => `${mark}${line}`);
  const cut = all.join('\n').slice(0, MAX_CONTENT_CHARS);
  return cut.length < all.join('\n').length ? [cut, `[mais ${content.length - cut.length} caracteres que não cabem aqui]`] : all;
}

// What the panel shows of each action: exactly what runs, taken from the tool call. Only `title` may be in the
// model's words (a command's description), and the panel never shows it without the command.
export function actionOf({ id, tool, input }: PermissionRequest, repos: RepoEntry[], home: string): ConversationAction {
  const place = placeOf(text(input.file_path) || text(input.path), repos, home);
  const action = (kind: ConversationAction['kind'], title: string, detail: string): ConversationAction => ({
    id,
    kind,
    title: plain(title),
    detail: plain(detail),
    status: 'running',
  });
  switch (tool) {
    case 'Bash':
      return action('command', text(input.description).trim() || 'Rodar um comando', text(input.command));
    case 'Edit':
      return action('change', `Editar ${place}`, [...lines(text(input.old_string), '-'), ...lines(text(input.new_string), '+')].join('\n'));
    case 'Write':
      return action('change', `Escrever ${place}`, lines(text(input.content), '+').join('\n'));
    case 'WebFetch':
      return action('look', 'Abrir uma página da internet', text(input.url));
    case 'Read':
    case 'Grep':
    case 'Glob':
      return action('look', 'Ler fora dos repositórios registrados', [text(input.pattern), place].filter(Boolean).join(' em '));
    default:
      return action('other', `Usar ${tool}`, JSON.stringify(input, null, 2));
  }
}

// The answer ended, so nobody finishes these any more: they were cut halfway.
export function settled(actions: ConversationAction[]): ConversationAction[] {
  return actions.map((a) => (a.status === 'running' ? { ...a, status: 'stopped' } : a));
}
