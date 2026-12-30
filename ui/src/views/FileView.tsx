import { useEffect, useState } from 'react';
import { api } from '../api';
import { Empty, ErrorNote } from '../components';
import { Markdown } from './Markdown';

function JsonValue({ value }: { value: unknown }) {
  if (value === null || value === undefined || value === '') return <span className="text-fg-subtle">vazio</span>;
  if (typeof value === 'boolean') return <span>{value ? 'sim' : 'não'}</span>;
  if (typeof value === 'number') return <span className="font-mono">{value}</span>;
  if (typeof value === 'string') return <span className="break-words whitespace-pre-wrap">{value}</span>;
  if (Array.isArray(value)) {
    if (!value.length) return <span className="text-fg-subtle">nenhum</span>;
    return (
      <ul className="space-y-1.5">
        {value.map((item, i) => (
          <li key={i} className={typeof item === 'object' ? 'rounded-lg border border-line px-3 py-2' : 'ml-4 list-disc marker:text-fg-subtle'}>
            <JsonValue value={item} />
          </li>
        ))}
      </ul>
    );
  }
  return (
    <dl className="space-y-3">
      {Object.entries(value).map(([key, item]) => (
        <div key={key}>
          <dt className="font-mono text-[11px] text-fg-subtle">{key}</dt>
          <dd>
            <JsonValue value={item} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

// Any file of the run, readable in the panel: Markdown rendered, JSON as fields.
export function FileView({ id, name }: { id: string; name: string }) {
  const [state, setState] = useState<{ text?: string; error?: string }>({});
  useEffect(() => {
    let live = true;
    setState({});
    api.artifact(id, name).then(
      (text) => live && setState({ text }),
      (e: unknown) => live && setState({ error: e instanceof Error ? e.message : String(e) }),
    );
    return () => {
      live = false;
    };
  }, [id, name]);
  if (state.error) return <ErrorNote message={state.error} />;
  if (state.text === undefined) return <Empty>Carregando...</Empty>;
  if (name.endsWith('.md')) return <Markdown>{state.text}</Markdown>;
  return <JsonValue value={name.endsWith('.json') ? parsed(state.text) : state.text} />;
}
