import { useState } from 'react';
import { api } from '../api';
import { Link } from '../components';
import { navigate, usePolling } from '../hooks';
import { REQUEST_EXAMPLES } from '../lib/cockpit';
import { checkSummary, shortPath } from '../lib/environment';
import { conversationPath } from '../lib/route';
import { Composer } from './Composer';
import { FolderDialog } from './FolderDialog';

// The repositories an answer can look into, and the way to register another one.
function Repos() {
  const { data: repos, reload } = usePolling(api.repos, 0, []);
  const [picking, setPicking] = useState(false);
  if (!repos) return null;
  return (
    <section aria-label="Repositórios" className="flex flex-wrap items-center gap-2 text-[13px] text-fg-muted">
      <span>{repos.length ? 'Ele enxerga:' : 'Nenhum repositório registrado ainda.'}</span>
      {repos.map((repo) => (
        <span key={repo.id} title={shortPath(repo.path)} className="rounded-md border border-line bg-surface px-2 py-0.5 text-fg">
          {repo.name}
        </span>
      ))}
      <button type="button" aria-haspopup="dialog" onClick={() => setPicking(true)} className="text-accent hover:underline">
        Adicionar repositório
      </button>
      {picking && <FolderDialog onAdded={() => void reload()} onClose={() => setPicking(false)} />}
    </section>
  );
}

function BlockingNotice() {
  const { data } = usePolling(() => api.doctor(), 0, []);
  const blocking = data ? checkSummary(data.checks).blocking : [];
  if (!blocking.length) return null;
  const first = blocking[0]!;
  return (
    <div className="mb-6 flex items-start gap-3 rounded-xl border border-warn/30 bg-warn-soft/50 px-4 py-3">
      <span className="mt-1.5 size-2 shrink-0 rounded-full bg-warn" />
      <div className="min-w-0 flex-1">
        <div className="font-medium text-warn">Runs que mudam código não vão ficar verdes</div>
        <div className="text-fg-muted">
          Falta o <span className="font-mono text-fg">{first.name}</span>: {first.blocks}.
          {first.fix && (
            <>
              {' '}Instale com <code className="rounded border border-line bg-surface px-1.5 font-mono whitespace-nowrap text-fg">{first.fix}</code>
            </>
          )}
          {blocking.length > 1 && ` E mais ${blocking.length - 1}.`}
        </div>
      </div>
      <Link to="/environment" className="shrink-0 rounded-lg border border-line-strong px-2.5 py-1 whitespace-nowrap text-fg hover:bg-raised">
        Ver ambiente
      </Link>
    </div>
  );
}

// The first screen: any request starts a conversation. What changes code becomes a run later, once confirmed.
export function RunsView() {
  const [draft, setDraft] = useState('');
  const ask = async (text: string) => navigate(conversationPath((await api.ask(text)).id));
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-[720px] px-6 py-12">
        <BlockingNotice />
        <h1 className="text-[22px] font-semibold">O que você precisa?</h1>
        <p className="mt-1 mb-4 text-fg-muted">
          Pergunte, peça um plano ou uma mudança. Ele lê o código, o GitHub e os runs para responder, e só altera código depois que você confirmar.
        </p>
        <Composer tall placeholder="Escreva como falaria com alguém do time" busy={false} onSend={ask} value={draft} onChange={setDraft} />
        <div className="mt-3 mb-8 flex flex-wrap gap-2">
          {REQUEST_EXAMPLES.map((example) => (
            <button
              key={example}
              type="button"
              onClick={() => setDraft(example)}
              className="rounded-full border border-line-strong px-3 py-1 text-[13px] text-fg-muted transition hover:border-accent hover:text-fg"
            >
              {example}
            </button>
          ))}
        </div>
        <Repos />
      </div>
    </div>
  );
}
