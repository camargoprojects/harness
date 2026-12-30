import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import type { FolderEntry, FolderList } from '../../../src/server/folders.js';
import { api } from '../api';
import { Button, ErrorNote } from '../components';
import { shortPath } from '../lib/environment';
import { folderAction, nextFolder, typedPlace } from '../lib/folders';

const icon = { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, 'aria-hidden': true } as const;

function Row({ folder, selected, onSelect, onOpen }: { folder: FolderEntry; selected: boolean; onSelect: () => void; onOpen: () => void }) {
  const ref = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (selected) void ref.current?.scrollIntoView({ block: 'nearest' });
  }, [selected]);
  return (
    <li
      ref={ref}
      id={`folder-${folder.name}`}
      role="option"
      aria-selected={selected}
      onClick={onSelect}
      onDoubleClick={onOpen}
      className={`flex h-9 cursor-default items-center gap-2.5 rounded-lg px-2.5 text-[14px] select-none ${selected ? 'bg-accent-soft text-fg' : 'text-fg hover:bg-raised'}`}
    >
      <svg {...icon} className={`shrink-0 ${folder.git ? 'text-accent' : 'text-fg-subtle'}`}>
        <path d="M3 6a1 1 0 0 1 1-1h5l2 2.5h9a1 1 0 0 1 1 1V18a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z" />
      </svg>
      <span className="min-w-0 flex-1 truncate">{folder.name}</span>
      {folder.registered ? (
        <span className="shrink-0 text-[12px] text-fg-subtle">já adicionado</span>
      ) : (
        folder.git && <span className="shrink-0 rounded-md border border-line-strong px-1.5 font-mono text-[11px] text-fg-muted">git</span>
      )}
    </li>
  );
}

// "Open folder", as in an IDE: one click selects, two enter, and the arrows and Enter do the same.
export function FolderDialog({ onAdded, onClose }: { onAdded: () => void; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const listbox = useRef<HTMLUListElement>(null);
  const request = useRef(0);
  const [list, setList] = useState<FolderList>();
  const [selected, setSelected] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const fail = (e: unknown) => setError(e instanceof Error ? e.message : String(e));

  const open = async (path?: string) => {
    const mine = ++request.current;
    setError(undefined);
    try {
      const next = await api.folders(path);
      // A slower answer to an earlier click must not replace the folder opened after it.
      if (mine !== request.current) return;
      // Going up keeps the folder it came from selected.
      setSelected(next.folders.find((folder) => folder.path === list?.path)?.path ?? null);
      setList(next);
      setText(shortPath(next.path));
    } catch (e) {
      if (mine === request.current) fail(e);
    }
  };
  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
    listbox.current?.focus();
    void open();
  }, []);

  const add = async (body: { path: string } | { url: string }) => {
    setBusy(true);
    setError(undefined);
    try {
      await api.addRepo(body);
      onAdded();
      onClose();
    } catch (e) {
      fail(e);
      setBusy(false);
    }
  };
  const typed = list && typedPlace(text, list.home);
  const cloning = typed && 'clone' in typed;
  const go = (e: FormEvent) => {
    e.preventDefault();
    if (!typed || busy) return;
    if ('error' in typed) return setError(typed.error);
    if ('clone' in typed) return void add({ url: typed.clone });
    void open(typed.open).then(() => listbox.current?.focus());
  };
  const action = list && folderAction(list, selected);
  const select = (path: string | null) => {
    setSelected(path);
    setError(undefined);
  };
  const act = () => {
    if (!action || busy || action.does === 'nothing') return;
    if (action.does === 'add') void add({ path: action.path });
    else void open(action.path);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (!list || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') select(nextFolder(list, selected, e.key === 'ArrowDown' ? 1 : -1));
    else if (e.key === 'ArrowRight' && selected) void open(selected);
    else if ((e.key === 'ArrowLeft' || e.key === 'Backspace') && list.parent) void open(list.parent);
    else if (e.key === 'Enter') act();
    else return;
    e.preventDefault();
  };

  return (
    <dialog
      ref={dialog}
      aria-labelledby="folder-dialog-title"
      onClose={onClose}
      onClick={(e) => e.target === dialog.current && dialog.current.close()}
      className="m-auto w-[min(640px,calc(100vw-48px))] rounded-2xl border border-line-strong bg-surface p-0 text-fg shadow-2xl backdrop:bg-black/60"
    >
      <div className="flex h-[min(560px,calc(100vh-48px))] flex-col">
        <header className="flex items-center justify-between px-5 pt-4 pb-3">
          <h2 id="folder-dialog-title" className="text-[15px] font-semibold">Adicionar repositório</h2>
          <button type="button" onClick={() => dialog.current?.close()} aria-label="Fechar" className="grid size-7 place-items-center rounded-lg text-fg-muted hover:bg-raised hover:text-fg">
            <svg {...icon}>
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </header>

        <form onSubmit={go} className="flex items-center gap-2 px-5 pb-3">
          <button
            type="button"
            disabled={!list?.parent}
            onClick={() => list?.parent && void open(list.parent)}
            title="Pasta acima"
            aria-label="Pasta acima"
            className="grid size-9 shrink-0 place-items-center rounded-lg border border-line-strong text-fg hover:bg-raised disabled:opacity-40"
          >
            <svg {...icon}>
              <path d="M12 19V5M6 11l6-6 6 6" />
            </svg>
          </button>
          <label className="min-w-0 flex-1">
            <span className="sr-only">Pasta ou link do GitHub</span>
            <input
              value={text}
              onChange={(e) => setText(e.target.value)}
              spellCheck={false}
              placeholder="Uma pasta ou um link do GitHub"
              className="h-9 w-full rounded-lg border border-line-strong bg-canvas px-3 font-mono text-[13px] text-fg placeholder:text-fg-subtle focus:border-accent focus:outline-none"
            />
          </label>
          {list && text.trim() !== shortPath(list.path) && (
            <Button type="submit" kind={cloning ? 'primary' : 'default'} disabled={busy || !text.trim()}>
              {cloning ? (busy ? 'Clonando...' : 'Clonar e adicionar') : 'Ir'}
            </Button>
          )}
        </form>

        <ul
          ref={listbox}
          role="listbox"
          aria-label="Pastas"
          tabIndex={0}
          aria-activedescendant={selected ? `folder-${selected.split('/').pop()}` : undefined}
          onKeyDown={onKeyDown}
          className="min-h-0 flex-1 overflow-y-auto border-y border-line bg-panel p-2 focus:outline-none"
        >
          {list?.folders.map((folder) => (
            <Row key={folder.path} folder={folder} selected={folder.path === selected} onSelect={() => select(folder.path)} onOpen={() => void open(folder.path)} />
          ))}
          {list && !list.folders.length && <li className="px-2.5 py-6 text-center text-[13px] text-fg-subtle">Nenhuma pasta aqui dentro.</li>}
        </ul>

        <footer className="space-y-3 px-5 py-3.5">
          <ErrorNote message={error} />
          <div className="flex items-center gap-2">
            <p className="min-w-0 flex-1 truncate text-[13px] text-fg-muted" title={selected ?? list?.path}>
              {action?.does === 'nothing' ? action.why : action?.path.split('/').pop()}
            </p>
            <Button onClick={() => dialog.current?.close()}>Cancelar</Button>
            <Button kind={cloning ? 'default' : 'primary'} disabled={busy || !action || action.does === 'nothing'} onClick={act}>
              {action?.label ?? 'Adicionar'}
            </Button>
          </div>
        </footer>
      </div>
    </dialog>
  );
}
