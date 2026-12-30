import { readdir, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export interface FolderEntry {
  name: string;
  path: string;
  // Has a .git of its own, so it can be registered.
  git: boolean;
  registered: boolean;
}

// One level of this machine's folders, as an "Open folder" dialog shows it.
export interface FolderList {
  path: string;
  parent: string | null;
  home: string;
  git: boolean;
  registered: boolean;
  folders: FolderEntry[];
}

const isFolder = (path: string) => stat(path).then((s) => s.isDirectory(), () => false);
const exists = (path: string) => stat(path).then(() => true, () => false);

function refusal(path: string, error: unknown): Error {
  const code = (error as NodeJS.ErrnoException).code;
  if (code === 'ENOENT') return new Error(`A pasta ${path} não existe.`, { cause: error });
  if (code === 'ENOTDIR') return new Error(`${path} não é uma pasta.`, { cause: error });
  if (code === 'EACCES' || code === 'EPERM') return new Error(`O painel não tem permissão para abrir ${path}.`, { cause: error });
  return error instanceof Error ? error : new Error(String(error));
}

// Names of folders only, never files or what is in them; hidden ones are left out. Everything is asynchronous
// because macOS may hold a read while it asks the person for access to a folder, and the panel must keep answering.
export async function listFolders(asked: string, registered: string[]): Promise<FolderList> {
  try {
    const path = await realpath(asked);
    const entries = (await readdir(path, { withFileTypes: true })).filter((entry) => !entry.name.startsWith('.'));
    const describe = async (folder: string) => ({ git: await exists(join(folder, '.git')), registered: registered.includes(folder) });
    const folders = await Promise.all(
      entries.map(async (entry): Promise<FolderEntry | null> => {
        const full = join(path, entry.name);
        if (!entry.isDirectory() && !(entry.isSymbolicLink() && (await isFolder(full)))) return null;
        return { name: entry.name, path: full, ...(await describe(full)) };
      }),
    );
    return {
      path,
      parent: dirname(path) === path ? null : dirname(path),
      home: homedir(),
      ...(await describe(path)),
      folders: folders.filter((folder) => folder !== null).sort((a, b) => a.name.localeCompare(b.name, 'pt-BR', { numeric: true, sensitivity: 'base' })),
    };
  } catch (error) {
    throw refusal(asked, error);
  }
}
