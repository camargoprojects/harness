import type { FolderList } from '../../../src/server/folders.js';
import { otherRepo } from './intent.js';

// What the address field asks for: a folder of this machine to open, or a GitHub link to clone.
export function typedPlace(text: string, home: string): { open: string } | { clone: string } | { error: string } {
  const value = text.trim();
  const typed = otherRepo(value === '~' || value.startsWith('~/') ? `${home}${value.slice(1)}` : value);
  if ('error' in typed) return typed;
  return 'url' in typed.body ? { clone: typed.body.url } : { open: typed.body.path };
}

export type FolderAction = { does: 'add' | 'open'; path: string; label: string } | { does: 'nothing'; label: string; why: string };

// The dialog's main button, like the "Open" of an IDE: it adds the selected repository, enters the selected
// folder, and with nothing selected applies to the folder being shown.
export function folderAction(list: FolderList, selected: string | null): FolderAction {
  const target = list.folders.find((folder) => folder.path === selected) ?? list;
  if (target.registered) return { does: 'nothing', label: 'Já adicionado', why: 'Este repositório já está no harness.' };
  if (target.git) return { does: 'add', path: target.path, label: 'Adicionar' };
  if (target !== list) return { does: 'open', path: target.path, label: 'Abrir' };
  return { does: 'nothing', label: 'Adicionar', why: 'Escolha uma pasta marcada como git.' };
}

// The path the arrow keys select next; from nothing, the first or the last one.
export function nextFolder(list: FolderList, selected: string | null, step: 1 | -1): string | null {
  const { folders } = list;
  if (!folders.length) return null;
  const at = folders.findIndex((folder) => folder.path === selected);
  const next = at < 0 ? (step > 0 ? 0 : folders.length - 1) : Math.min(folders.length - 1, Math.max(0, at + step));
  return folders[next]!.path;
}
