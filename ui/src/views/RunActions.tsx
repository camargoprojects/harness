import { useState } from 'react';
import { api, type RunView } from '../api';
import { Button, ErrorNote, inputClass } from '../components';
import { navigate } from '../hooks';
import { notAChange, pauseView, projectApprovalCommands } from '../lib/format';
import { conversationPath } from '../lib/route';

// The decisions a person can take on a run, by state (same rules as the CLI).
export function RunActions({ run, prompt, onDone }: { run: RunView; prompt?: string | null; onDone: () => void }) {
  const [text, setText] = useState('');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const act = async (action: Parameters<typeof api.act>[1], body: object = {}) => {
    setBusy(true);
    setError(undefined);
    try {
      await api.act(run.run_id, action, body);
      setText('');
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  // The run has nothing left to do: its request goes on as a conversation, which can answer it.
  const converse = async (request: string) => {
    setBusy(true);
    setError(undefined);
    try {
      const { id } = await api.ask(request);
      await api.act(run.run_id, 'abort');
      navigate(conversationPath(id));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  const canAbort = !['succeeded', 'failed', 'aborted'].includes(run.status);
  const commands = projectApprovalCommands(run);
  const paused = pauseView(run);
  const question = notAChange(run);
  return (
    <div className="space-y-2">
      {commands ? (
        <div className="space-y-1.5 text-sm">
          <p className="text-warn">
            O repositório pede estes comandos em <code className="font-mono">.orchestrator/flavor.yaml</code>. Aprove para esta máquina rodá-los; uma mudança no arquivo pede de novo.
          </p>
          <ul className="space-y-1">
            {commands.map((c) => (
              <li key={c} className="rounded-md border border-line bg-canvas px-2.5 py-1 font-mono text-[12px] text-fg">
                {c}
              </li>
            ))}
          </ul>
        </div>
      ) : (
        run.pause && !paused && !question && <p className="text-sm text-warn">Motivo: {run.pause.reason}</p>
      )}
      {run.status === 'awaiting_approval' && (
        <div className="flex flex-wrap items-center gap-2">
          <input className={inputClass} placeholder="Nota (opcional)" value={text} onChange={(e) => setText(e.target.value)} />
          <Button kind="primary" disabled={busy} onClick={() => void act('approve', text ? { note: text } : {})}>Aprovar</Button>
          <Button kind="danger" disabled={busy} onClick={() => void act('reject', text ? { note: text } : {})}>Rejeitar</Button>
        </div>
      )}
      {question && (
        <div className="space-y-3">
          <p className="text-[15px] font-medium text-warn">Este pedido não é uma mudança de código.</p>
          <p className="text-[14px] text-fg-muted">{question}</p>
          <div className="flex flex-wrap gap-2">
            {prompt && (
              <Button kind="primary" disabled={busy} onClick={() => void converse(prompt)}>
                Continuar como conversa
              </Button>
            )}
            <Button disabled={busy} onClick={() => void act('resume')}>Tentar de novo</Button>
          </div>
        </div>
      )}
      {paused && (
        <div className="space-y-3">
          <p className="text-[15px] font-medium text-warn">{paused.headline}</p>
          {paused.options.length > 0 && (
            <div className="flex flex-col items-start gap-2">
              {paused.options.map((option) => (
                <Button key={option.label} kind="primary" disabled={busy} onClick={() => void act('guide', { text: option.guidance })}>
                  {option.label}
                </Button>
              ))}
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <Button disabled={busy} onClick={() => void act('resume')}>Tentar de novo</Button>
            <Button disabled={busy} onClick={() => void act('draft')}>Entregar como rascunho</Button>
          </div>
          <details className="text-sm">
            <summary className="cursor-pointer text-fg-muted">Outra orientação</summary>
            <div className="mt-2 space-y-2">
              <textarea className={inputClass} rows={2} placeholder="O que o harness deve fazer" value={text} onChange={(e) => setText(e.target.value)} />
              <Button disabled={busy || !text.trim()} onClick={() => void act('guide', { text })}>Orientar e continuar</Button>
            </div>
          </details>
          <details className="text-sm">
            <summary className="cursor-pointer text-fg-muted">Detalhes técnicos</summary>
            <p className="mt-2 whitespace-pre-wrap font-mono text-[12px] text-fg-muted">{paused.details}</p>
          </details>
        </div>
      )}
      {run.status === 'failed' && <Button disabled={busy} onClick={() => void act('resume')}>Retomar do gate que falhou</Button>}
      {canAbort && (
        <Button kind="danger" disabled={busy} onClick={() => void act('abort')}>
          Abortar
        </Button>
      )}
      <ErrorNote message={error} />
    </div>
  );
}
