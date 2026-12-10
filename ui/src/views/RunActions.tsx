import { useState } from 'react';
import { api, type RunView } from '../api';
import { Button, ErrorNote, inputClass } from '../components';

// The decisions a person can take on a run, by state (same rules as the CLI).
export function RunActions({ run, onDone }: { run: RunView; onDone: () => void }) {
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

  const canAbort = !['succeeded', 'failed', 'aborted'].includes(run.status);
  return (
    <div className="space-y-2">
      {run.pause && <p className="text-sm text-amber-900">Motivo: {run.pause.reason}</p>}
      {run.status === 'awaiting_approval' && (
        <div className="flex flex-wrap items-center gap-2">
          <input className={inputClass} placeholder="Nota (opcional)" value={text} onChange={(e) => setText(e.target.value)} />
          <Button kind="primary" disabled={busy} onClick={() => void act('approve', text ? { note: text } : {})}>Aprovar</Button>
          <Button kind="danger" disabled={busy} onClick={() => void act('reject', text ? { note: text } : {})}>Rejeitar</Button>
        </div>
      )}
      {run.status === 'awaiting_human' && (
        <div className="space-y-2">
          <textarea className={inputClass} rows={2} placeholder="Orientação para o próximo passo" value={text} onChange={(e) => setText(e.target.value)} />
          <div className="flex flex-wrap gap-2">
            <Button kind="primary" disabled={busy || !text.trim()} onClick={() => void act('guide', { text })}>Orientar e continuar</Button>
            <Button disabled={busy} onClick={() => void act('resume')}>Retomar</Button>
            <Button disabled={busy} onClick={() => void act('draft')}>Entregar como rascunho</Button>
          </div>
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
