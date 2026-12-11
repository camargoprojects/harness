import type { ReactNode } from 'react';
import type { OrcEvent } from '../../../src/config/schemas.js';
import { Badge, Empty } from '../components';
import { composition, instructionNote, knowledgeReason, knowledgeType, lessonReason, runContexts, type GateContext, type Part } from '../lib/context';
import { shortModel } from '../lib/format';

const PART_COLOR: Record<Part['key'], string> = {
  agent: 'bg-accent-strong',
  instructions: 'bg-warn',
  lessons: 'bg-violet-400',
  knowledge: 'bg-teal-400',
  prompt: 'bg-sky-500',
  claude: 'bg-line-strong',
};

function Section({ title, aside, children }: { title: string; aside: string; children: ReactNode }) {
  return (
    <section className="space-y-2.5 rounded-xl border border-line bg-panel px-4 py-3.5">
      <div className="flex items-center gap-2">
        <h3 className="text-[13px] font-semibold text-fg">{title}</h3>
        <span className="ml-auto text-[12px] text-fg-subtle">{aside}</span>
      </div>
      {children}
    </section>
  );
}

function Row({ mark, name, detail, badge, mono = true }: { mark: 'yes' | 'no' | 'lesson' | 'knowledge'; name: string; detail: string; badge?: ReactNode; mono?: boolean }) {
  return (
    <div className="flex items-start gap-2.5">
      <span className="w-3 shrink-0 pt-px text-center text-[12px]">
        {mark === 'yes' ? (
          <span className="text-good">✓</span>
        ) : mark === 'no' ? (
          <span className="text-fg-subtle">–</span>
        ) : (
          <span className={`inline-block size-2 rounded-xs ${mark === 'lesson' ? 'bg-violet-400' : 'bg-teal-400'}`} />
        )}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className={`${mono ? 'font-mono' : 'font-medium'} text-fg`}>{name}</span>
          {badge}
        </div>
        <div className="text-[12px] text-fg-muted">{detail}</div>
      </div>
    </div>
  );
}

function Report({ c }: { c: GateContext }) {
  const parts = composition(c);
  const loaded = c.lessons.filter((l) => l.decision === 'loaded');
  const skipped = c.lessons.filter((l) => l.decision !== 'loaded');
  // Entries of bases not linked to this gate are not candidates: they stay out of the counts.
  const knowledge = (c.knowledge ?? []).filter((k) => k.decision !== 'other_gate');
  const kLoaded = knowledge.filter((k) => k.decision === 'loaded');
  const kSkipped = knowledge.filter((k) => k.decision !== 'loaded');
  return (
    <div className="space-y-3.5">
      <div className="space-y-2">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="text-sm font-semibold text-fg">{c.gate}</span>
          <span className="text-fg-muted">
            {c.agent} · {shortModel(c.model)} · {c.resumed ? 'sessão retomada' : 'sessão nova'}
          </span>
          {c.context_tokens !== null && (
            <span className="ml-auto font-mono text-fg">
              {c.context_tokens.toLocaleString('pt-BR')} <span className="text-fg-subtle">tokens no início</span>
            </span>
          )}
        </div>
        {c.resumed ? (
          <p className="text-[12px] text-fg-muted">
            Esta sessão continua a conversa anterior da mesma etapa: o contexto inicial, as instruções e as lições vieram de lá.
          </p>
        ) : (
          <>
            <div role="img" aria-label="Composição do contexto inicial" className="flex h-2.5 gap-0.5 overflow-hidden rounded-full">
              {parts.filter((p) => p.tokens > 0).map((p) => (
                <span key={p.key} title={`${p.label}: ~${p.tokens} tokens`} className={PART_COLOR[p.key]} style={{ width: `${Math.max(p.pct, 1)}%` }} />
              ))}
            </div>
            <div className="flex flex-wrap gap-x-3.5 gap-y-1 text-[12px] text-fg-muted">
              {parts.map((p) => (
                <span key={p.key} className="inline-flex items-center gap-1.5">
                  <span className={`size-2 rounded-xs ${PART_COLOR[p.key]}`} />
                  {p.label} <span className="font-mono text-fg-subtle">{p.pct}%</span>
                </span>
              ))}
            </div>
            <p className="text-[11px] text-fg-subtle">Partes estimadas (~4 caracteres por token); o total é o medido no primeiro turno.</p>
          </>
        )}
      </div>

      {!c.resumed && (
        <Section title="Instruções do repositório" aside="o que o Claude Code lê da pasta">
          {c.instructions.length === 0 && <p className="text-[12px] text-fg-muted">Nenhum CLAUDE.md, AGENTS.md ou .claude/rules neste repositório.</p>}
          {c.instructions.map((f) => (
            <Row key={f.path} mark={f.status === 'loaded' || f.status === 'matched' ? 'yes' : 'no'} name={f.path} detail={instructionNote(f)} />
          ))}
        </Section>
      )}

      {!c.resumed && (
        <Section title="Lições de aprendizado" aside={c.lessons.length ? `${loaded.length} de ${c.lessons.length} ativas carregadas` : 'nenhuma lição ativa'}>
          {c.lessons.length === 0 && <p className="text-[12px] text-fg-muted">Aprove uma lição na página Memória para ela começar a ser carregada.</p>}
          {loaded.map((l) => (
            <Row key={l.id} mark="lesson" mono={false} name={l.title} detail={lessonReason(l)} />
          ))}
          {skipped.length > 0 && (
            <p className="border-t border-dashed border-line pt-2 text-[12px] text-fg-subtle">
              Não carregadas: {skipped.map((l) => `“${l.title}” (${lessonReason(l)})`).join('; ')}
            </p>
          )}
        </Section>
      )}

      {!c.resumed && knowledge.length > 0 && (
        <Section title="Conhecimento do produto" aside={`${kLoaded.length} de ${knowledge.length} entradas carregadas · material de consulta`}>
          {kLoaded.length === 0 && <p className="text-[12px] text-fg-muted">Nenhuma entrada casou com esta etapa.</p>}
          {kLoaded.map((k) => (
            <Row key={k.ref} mark="knowledge" mono={false} name={k.title} detail={knowledgeReason(k)} badge={<Badge tone="neutral">{`${k.ref} · ${knowledgeType(k)}`}</Badge>} />
          ))}
          {kSkipped.length > 0 && (
            <p className="border-t border-dashed border-line pt-2 text-[12px] text-fg-subtle">
              Não carregadas: {kSkipped.map((k) => `“${k.title}” (${knowledgeReason(k)})`).join('; ')}
            </p>
          )}
        </Section>
      )}

      <Section title="Entradas desta etapa" aside="o pedido que a sessão recebeu">
        {c.sections.length === 0 && <p className="text-[12px] text-fg-muted">Pedido sem seções.</p>}
        {c.sections.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {c.sections.map((s, i) => (
              <span key={`${s}${i}`} className="rounded-md border border-line bg-raised px-1.5 py-px text-[12px] text-fg-muted">{s}</span>
            ))}
          </div>
        )}
        {c.files.length > 0 && <p className="text-[12px] text-fg-muted">Arquivos da tarefa: <span className="font-mono">{c.files.join(', ')}</span></p>}
      </Section>

      <Section title="Isolamento" aside={c.isolation.checked ? 'conferido no início da sessão' : 'sessão não informou o que carregou'}>
        <div className="flex flex-wrap gap-1.5">
          {c.isolation.violations.length > 0 ? (
            c.isolation.violations.map((v) => <Badge key={v} tone="bad">{v}</Badge>)
          ) : (
            <>
              <Badge tone="good">plugins: {c.isolation.plugins.join(', ') || 'nenhum'}</Badge>
              <Badge tone="good">{c.isolation.mcp_servers.length ? `MCP: ${c.isolation.mcp_servers.join(', ')}` : 'sem MCP'}</Badge>
              <Badge tone="neutral">ferramentas: {c.isolation.tools.join(', ') || 'nenhuma'}</Badge>
            </>
          )}
        </div>
      </Section>
    </div>
  );
}

export function ContextPanel({ events, selected, onSelect }: { events: OrcEvent[]; selected: number | undefined; onSelect: (seq: number) => void }) {
  const contexts = runContexts(events);
  if (!contexts.length) return <Empty>Nenhuma sessão registrou contexto ainda (runs anteriores a esta versão não têm esse registro).</Empty>;
  const current = contexts.find((c) => c.seq === selected) ?? contexts[contexts.length - 1]!;
  const sameGate = contexts.filter((c) => c.gate === current.gate);
  const gates = [...new Set(contexts.map((c) => c.gate))];
  return (
    <div className="h-full space-y-3.5 overflow-y-auto p-4">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-1 text-[12px] text-fg-subtle">Etapa</span>
        {gates.map((g) => {
          const last = contexts.filter((c) => c.gate === g).at(-1)!;
          const on = g === current.gate;
          return (
            <button
              key={g}
              aria-pressed={on}
              onClick={() => onSelect(last.seq)}
              className={`h-7 rounded-lg border px-2.5 text-[12px] ${on ? 'border-accent bg-accent-soft font-semibold text-accent' : 'border-line-strong text-fg-muted hover:text-fg'}`}
            >
              {g}
            </button>
          );
        })}
      </div>
      {sameGate.length > 1 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-[12px] text-fg-subtle">Sessão</span>
          {sameGate.map((c, i) => (
            <button
              key={c.seq}
              aria-pressed={c.seq === current.seq}
              onClick={() => onSelect(c.seq)}
              className={`h-6 rounded-md border px-2 text-[11px] ${c.seq === current.seq ? 'border-line-strong bg-raised text-fg' : 'border-line text-fg-muted hover:text-fg'}`}
            >
              {i + 1} · {c.agent}
            </button>
          ))}
        </div>
      )}
      <Report c={current} />
    </div>
  );
}
