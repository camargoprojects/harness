import { Fragment, useMemo, useState } from 'react';
import type { Review } from '../../../src/config/schemas.js';
import { api } from '../api';
import { Empty, ErrorNote } from '../components';
import { useArtifacts, usePolling } from '../hooks';
import { anchorFindings, parseDiff, type DiffFile } from '../lib/diff';
import { SEVERITY_LABEL, blocking, iterationFiles, tagFindings, type TaggedFinding } from '../lib/review';

export function FindingNote({ finding }: { finding: TaggedFinding }) {
  const strong = blocking(finding);
  return (
    <div className={`my-1.5 rounded-lg border border-l-[3px] px-3 py-2 font-sans text-[12px] ${strong ? 'border-accent/40 border-l-accent-strong bg-accent-soft/50' : 'border-line border-l-line-strong bg-raised'}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className={`rounded px-1.5 text-[10px] font-bold ${strong ? 'bg-accent-strong text-white' : 'bg-line-strong text-fg'}`}>{SEVERITY_LABEL[finding.severity]}</span>
        <span className="font-semibold">{finding.rubric_id}</span>
        <span className="text-fg-subtle">
          review {finding.iteration} · linhas {finding.lines[0]}–{finding.lines[1]}
        </span>
        {finding.resolved && <span className="text-good">resolvido depois</span>}
      </div>
      <p className="mt-1 text-fg">{finding.problem}</p>
      <p className="mt-1 text-fg-muted">
        <span className="text-fg-subtle">Sugestão:</span> {finding.suggested_fix}
      </p>
    </div>
  );
}

const ROW_BG = { add: 'bg-diff-add', del: 'bg-diff-del', ctx: '' } as const;
const SIGN = { add: '+', del: '−', ctx: ' ' } as const;

function FileDiff({ file, findings }: { file: DiffFile; findings: TaggedFinding[] }) {
  const { byLine, loose } = anchorFindings(file, findings);
  return (
    <div>
      {loose.map((f) => (
        <div key={`${f.iteration}-${f.id}`} className="px-4">
          <FindingNote finding={f} />
        </div>
      ))}
      {file.binary && <Empty>Arquivo binário.</Empty>}
      {file.hunks.map((h) => (
        <div key={h.header} className="font-mono text-[12px] leading-[1.65]">
          <div className="bg-raised px-4 py-0.5 text-fg-subtle">{h.header}</div>
          {h.lines.map((l, i) => {
            const notes = l.new !== undefined && l.kind !== 'del' ? byLine.get(l.new) : undefined;
            return (
              <Fragment key={i}>
                <div className={`flex ${ROW_BG[l.kind]}`}>
                  <span className="w-10 shrink-0 pr-2 text-right text-fg-subtle select-none">{l.old ?? ''}</span>
                  <span className="w-10 shrink-0 pr-2 text-right text-fg-subtle select-none">{l.new ?? ''}</span>
                  <span className={`w-4 shrink-0 select-none ${l.kind === 'add' ? 'text-good' : l.kind === 'del' ? 'text-bad' : ''}`}>{SIGN[l.kind]}</span>
                  <span className="pr-4 whitespace-pre-wrap text-fg">{l.text}</span>
                </div>
                {notes?.map((f) => (
                  <div key={`${f.iteration}-${f.id}`} className="pr-4 pl-24">
                    <FindingNote finding={f} />
                  </div>
                ))}
              </Fragment>
            );
          })}
        </div>
      ))}
    </div>
  );
}

export function DiffPanel({ id, artifacts }: { id: string; artifacts: string[] }) {
  const { data, error } = usePolling(() => api.diff(id), 0, [id, artifacts.length]);
  const reviewNames = iterationFiles(artifacts, 'review');
  const { data: reviews } = useArtifacts<Review>(id, reviewNames, artifacts.length);
  const files = useMemo(() => (data ? parseDiff(data.diff) : []), [data]);
  const findings = useMemo(() => tagFindings(reviews ?? []), [reviews]);
  const [chosen, setChosen] = useState<string>();

  if (error) return <div className="p-4"><ErrorNote message={error} /></div>;
  if (!data) return <Empty>Carregando o diff...</Empty>;
  if (files.length === 0) return <Empty>Nenhuma mudança na branch do run ainda.</Empty>;

  const count = (path: string) => findings.filter((f) => f.file === path && !f.resolved).length;
  const fallback = files.find((f) => count(f.path) > 0) ?? files[0]!;
  const file = files.find((f) => f.path === chosen) ?? fallback;
  const additions = files.reduce((s, f) => s + f.additions, 0);
  const deletions = files.reduce((s, f) => s + f.deletions, 0);

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-4 py-2 text-[12px] text-fg-muted">
        <span>
          {files.length} arquivos · <span className="text-good">+{additions}</span> <span className="text-bad">−{deletions}</span>
        </span>
        {findings.length > 0 && <span>{findings.length} achados do review nos arquivos</span>}
        {data.truncated && <span className="text-warn">diff grande: cortado em 4 MB</span>}
      </div>
      <div className="flex flex-wrap gap-1 border-b border-line px-4 py-2">
        {files.map((f) => (
          <button
            key={f.path}
            onClick={() => setChosen(f.path)}
            className={`rounded-md px-2 py-0.5 font-mono text-[12px] ${f.path === file.path ? 'bg-accent-soft text-accent' : 'text-fg-muted hover:bg-raised'}`}
          >
            {f.path}
            {count(f.path) > 0 && <span className="ml-1 text-accent">●</span>}
          </button>
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-auto bg-surface py-2">
        <div className="mb-1 flex items-center gap-2 px-4 text-[12px] text-fg-muted">
          <span className="font-mono text-fg">{file.path}</span>
          {file.oldPath && <span>(antes {file.oldPath})</span>}
          <span>{{ added: 'novo', deleted: 'removido', modified: '', renamed: 'renomeado' }[file.status]}</span>
          <span className="ml-auto">
            <span className="text-good">+{file.additions}</span> <span className="text-bad">−{file.deletions}</span>
          </span>
        </div>
        <FileDiff file={file} findings={findings} />
      </div>
    </div>
  );
}
