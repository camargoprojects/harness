import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { ConversationAction, ConversationAnswer, Finding, OrcEvent, PlanOutput, Review, Run, Verify } from '../src/config/schemas.js';
import { parsePipeline } from '../src/maestro/pipeline.js';
import { activity, duration, type GateBlock } from '../ui/src/lib/activity.js';
import { checksMarkdown, docCards, fileLabel, isLongRequest, otherFiles, planMarkdown, pullRequest, reviewMarkdown, runAnswer, stepsLine, workedSeconds, type RunDocs } from '../ui/src/lib/answer.js';
import { anchorFindings, parseDiff } from '../ui/src/lib/diff.js';
import { artifactsForGate, describeEvent, lessonsLoaded, mergeEvents, toolCalls } from '../ui/src/lib/events.js';
import { gateTone, money, runTone, shortModel, usd } from '../ui/src/lib/format.js';
import { projectApprovalCommands, splitRuns, waitingLabel } from '../ui/src/lib/format.js';
import { notAChange, pauseView, runEnded } from '../ui/src/lib/format.js';
import { approvalReason, parseProjectFile } from '../src/config/project.js';
import { COLUMN_WIDTH, FLOW_ROW, FLOW_SIDE_X, MINI_COL, MINI_ROW, flowGraph, miniGraph, pipelineGraph, traversals } from '../ui/src/lib/graph.js';
import { actionsLine, actionsTaken, answerFile, answerNote, answerSeconds, conversationCost, conversationStatus, sourcesLine, titledSummary, ungrounded, workingLine } from '../ui/src/lib/cockpit.js';
import type { FolderList } from '../src/server/folders.js';
import { folderAction, nextFolder, typedPlace } from '../ui/src/lib/folders.js';
import { codeSpans, protectGlobs } from '../ui/src/lib/markdown.js';
import { iterationFiles, tagFindings } from '../ui/src/lib/review.js';
import { INTENT_OPTIONS, isRepoQuestion, otherRepo, proposalCard, repoLine, repoQuestionView, runRequest } from '../ui/src/lib/intent.js';
import { conversationPath, gatePath, parseRoute } from '../ui/src/lib/route.js';
import { composition, contextLine, instructionNote, knowledgeReason, knowledgeType, lessonReason, runContexts } from '../ui/src/lib/context.js';
import { lessonParts, scopeLabel, splitPatterns } from '../ui/src/lib/lessons.js';
import type { ContextReport } from '../src/gates/llm.js';
import { checkSummary, checkViews, repoChoices, repoOrigin, shortPath, sinceLabel } from '../ui/src/lib/environment.js';
import {
  MAX_KNOWLEDGE_TOKENS,
  baseOrigin,
  defaultEdges,
  mapLayout,
  requestKnowledge,
  stageLoad,
  toggleEdge,
  trayBases,
} from '../ui/src/lib/knowledge-map.js';
import { MAX_KNOWLEDGE_TOKENS as SERVER_MAX_KNOWLEDGE_TOKENS, type KnowledgeCatalog } from '../src/knowledge/knowledge.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const pipeline = (id: string) => parsePipeline(readFileSync(join(root, 'pipelines', `${id}.yaml`), 'utf8'));
const event = (seq: number, type: OrcEvent['type'], data: Record<string, unknown> = {}, gate?: OrcEvent['gate']): OrcEvent => ({
  seq,
  at: '2026-12-10T12:00:00.000Z',
  type,
  data,
  ...(gate ? { gate } : {}),
});

describe('panel routes', () => {
  it('parses every view and rejects the rest', () => {
    expect(parseRoute('/')).toEqual({ view: 'runs' });
    expect(parseRoute('/runs/0007')).toEqual({ view: 'run', id: '0007' });
    expect(parseRoute(gatePath('0007', 'review'))).toEqual({ view: 'gate', id: '0007', gate: 'review' });
    expect(parseRoute('/approvals')).toEqual({ view: 'approvals' });
    expect(parseRoute('/costs/')).toEqual({ view: 'costs' });
    expect(parseRoute('/runs/abc')).toEqual({ view: 'not_found' });
  });
});

describe('pipeline graph layout', () => {
  it('lays the feature pipeline left to right, puts fix under verify-review and marks loops', () => {
    const { nodes, edges } = pipelineGraph(pipeline('feature'));
    const at = (id: string) => nodes.find((n) => n.id === id)!;
    expect(['intake', 'plan', 'execute', 'verify', 'review'].map((g) => at(g).x)).toEqual([0, 1, 2, 3, 4].map((i) => i * COLUMN_WIDTH));
    expect(at('fix').y).toBeGreaterThan(0);
    expect(edges.find((e) => e.id === 'fix->verify')).toMatchObject({ back: true, label: 'ok' });
    expect(edges.find((e) => e.id === 'verify->review')).toMatchObject({ back: false, label: 'pass' });
  });

  it('merges parallel outcomes into one labelled edge (review-only verify -> review)', () => {
    const { edges } = pipelineGraph(pipeline('review-only'));
    expect(edges.filter((e) => e.id === 'verify->review')).toEqual([expect.objectContaining({ label: 'pass/fail' })]);
  });

  it('colours gates from the run state', () => {
    const run = { current_gate: 'review', gates: { plan: { status: 'succeeded' }, review: { status: 'running' } } } as unknown as Run;
    const { nodes } = pipelineGraph(pipeline('feature'), run);
    expect(nodes.find((n) => n.id === 'plan')).toMatchObject({ tone: 'good', current: false });
    expect(nodes.find((n) => n.id === 'review')).toMatchObject({ tone: 'active', current: true });
    expect(nodes.find((n) => n.id === 'deliver')).toMatchObject({ status: 'pending', tone: 'neutral' });
  });
});

describe('panel formatting and events', () => {
  it('formats money and tones', () => {
    expect(usd(0.0314)).toBe('US$ 0.031');
    expect(usd(null)).toBe('-');
    expect(runTone('awaiting_human')).toBe('waiting');
    expect(gateTone('failed', true)).toBe('bad');
  });

  it('keeps SSE events unique and ordered after a reconnect', () => {
    const merged = mergeEvents([event(2, 'gate.started'), event(1, 'run.created')], [event(2, 'gate.started'), event(3, 'gate.completed')]);
    expect(merged.map((e) => e.seq)).toEqual([1, 2, 3]);
  });

  it('describes events in Portuguese with paths relative to the worktree', () => {
    expect(describeEvent(event(1, 'tool.called', { tool: 'Read', file_path: '/w/0001/src/a.ts' }), '/w/0001')).toBe('Read src/a.ts');
    expect(describeEvent(event(2, 'escalation.raised', { reason: 'limit' }))).toBe('escalado: limit');
  });

  it('picks tool calls, lessons and artifacts per gate', () => {
    const events = [event(1, 'tool.called', { tool: 'Read' }, 'plan'), event(2, 'lesson.loaded', { lessons: ['l1'] }, 'execute'), event(3, 'tool.called', { tool: 'Edit' }, 'execute')];
    expect(toolCalls(events, 'execute').map((e) => e.seq)).toEqual([3]);
    expect(lessonsLoaded(events, 'execute')).toEqual(['l1']);
    const names = ['plan.json', 'plan.md', 'plan-original.json', 'verify-1.json', 'verify.json', 'review-1.json', 'delivery.json', 'request.json'];
    expect(artifactsForGate('plan', names)).toEqual(['plan.json', 'plan.md', 'plan-original.json']);
    expect(artifactsForGate('verify', names)).toEqual(['verify-1.json', 'verify.json']);
  });
});

describe('panel redesign (M2-12)', () => {
  const started = (seq: number, gate: OrcEvent['gate']) => event(seq, 'gate.started', { attempt: 1 }, gate);
  // Run 0013 of the second eval round: review failed twice, fix ran twice.
  const path: OrcEvent['gate'][] = ['intake', 'plan', 'execute', 'verify', 'review', 'fix', 'verify', 'review', 'fix', 'verify', 'review', 'deliver', 'retro'];
  const events = path.map((gate, i) => started(i + 1, gate));

  it('stacks the main path top to bottom and puts fix beside verify and review', () => {
    const { nodes, edges } = flowGraph(pipeline('feature'));
    const at = (id: string) => nodes.find((n) => n.id === id)!;
    expect(['intake', 'plan', 'execute', 'verify', 'review', 'deliver', 'retro'].map((g) => [at(g).x, at(g).y])).toEqual(
      [0, 1, 2, 3, 4, 5, 6].map((i) => [0, i * FLOW_ROW]),
    );
    expect(at('fix')).toMatchObject({ x: FLOW_SIDE_X, side: true });
    expect(at('fix').y).toBeGreaterThan(at('verify').y);
    expect(at('fix').y).toBeLessThan(at('review').y);
    expect(edges.find((e) => e.id === 'plan->execute')).toMatchObject({ sourceHandle: 'bottom', targetHandle: 'top' });
    expect(edges.find((e) => e.id === 'review->fix')).toMatchObject({ sourceHandle: 'right-out', targetHandle: 'left-in' });
    expect(edges.find((e) => e.id === 'fix->verify')).toMatchObject({ sourceHandle: 'left-out', targetHandle: 'right-in' });
  });

  it('counts the edges the run really took, not the ones the pipeline allows', () => {
    const counts = traversals(events);
    expect(counts.get('review->fix')).toBe(2);
    expect(counts.get('fix->verify')).toBe(2);
    expect(counts.has('verify->fix')).toBe(false);
    const run = { status: 'succeeded', mode: 'standard', current_gate: null, gates: {} } as unknown as Run;
    const { edges } = flowGraph(pipeline('feature'), run, events);
    expect(edges.find((e) => e.id === 'verify->fix')).toMatchObject({ state: 'idle', count: 0 });
    expect(edges.find((e) => e.id === 'review->fix')).toMatchObject({ state: 'done', count: 2 });
  });

  it('marks only the edge into the running gate as live, and only while the run is driven', () => {
    const upTo = events.slice(0, 8); // ... fix, verify, review (attempt 2)
    const gates = { review: { status: 'running', attempts: 2 } };
    const run = { status: 'running', mode: 'standard', current_gate: 'review', gates, active: true } as unknown as Run & { active: boolean };
    const live = flowGraph(pipeline('feature'), run, upTo).edges.filter((e) => e.state === 'live');
    expect(live.map((e) => e.id)).toEqual(['verify->review']);
    expect(flowGraph(pipeline('feature'), { ...run, active: false }, upTo).edges.some((e) => e.state === 'live')).toBe(false);
  });

  it('says whether the plan waits for a person in this run mode', () => {
    const edge = (mode: string) =>
      flowGraph(pipeline('feature'), { status: 'running', mode, current_gate: 'plan', gates: {} } as unknown as Run).edges.find((e) => e.id === 'plan->execute');
    expect(edge('standard')?.approval).toBe('auto');
    expect(edge('full')?.approval).toBe('human');
    expect(flowGraph(pipeline('feature')).edges.find((e) => e.id === 'execute->verify')?.approval).toBeUndefined();
  });

  const diff = [
    'diff --git a/src/server.ts b/src/server.ts',
    'index 1111111..2222222 100644',
    '--- a/src/server.ts',
    '+++ b/src/server.ts',
    '@@ -5,3 +5,4 @@ const server = createServer(async (req, res) => {',
    '   const url = req.url ?? "/";',
    '-  const result = route(url);',
    '+  let raw = "";',
    '+  for await (const chunk of req) raw += chunk;',
    '   res.end();',
    'diff --git a/test/new.test.ts b/test/new.test.ts',
    'new file mode 100644',
    '--- /dev/null',
    '+++ b/test/new.test.ts',
    '@@ -0,0 +1 @@',
    '+it("works", () => {});',
    '\\ No newline at end of file',
    'diff --git a/old.txt b/old.txt',
    'deleted file mode 100644',
    '--- a/old.txt',
    '+++ /dev/null',
    '@@ -1 +0,0 @@',
    '-gone',
    'diff --git a/logo.png b/logo.png',
    'Binary files a/logo.png and b/logo.png differ',
    'diff --git a/a.ts b/b.ts',
    'similarity index 100%',
    'rename from a.ts',
    'rename to b.ts',
    '',
  ].join('\n');

  it('parses a git diff with line numbers on both sides', () => {
    const files = parseDiff(diff);
    expect(files.map((f) => [f.path, f.status, f.additions, f.deletions])).toEqual([
      ['src/server.ts', 'modified', 2, 1],
      ['test/new.test.ts', 'added', 1, 0],
      ['old.txt', 'deleted', 0, 1],
      ['logo.png', 'modified', 0, 0],
      ['b.ts', 'renamed', 0, 0],
    ]);
    expect(files[0]!.hunks[0]!.lines).toEqual([
      { kind: 'ctx', old: 5, new: 5, text: '  const url = req.url ?? "/";' },
      { kind: 'del', old: 6, text: '  const result = route(url);' },
      { kind: 'add', new: 6, text: '  let raw = "";' },
      { kind: 'add', new: 7, text: '  for await (const chunk of req) raw += chunk;' },
      { kind: 'ctx', old: 7, new: 8, text: '  res.end();' },
    ]);
    expect(files[2]!.oldPath).toBe('old.txt');
    expect(files[3]!.binary).toBe(true);
    expect(files[4]!.oldPath).toBe('a.ts');
  });

  it('puts a finding under the last line of its range when the diff shows it, else above the file', () => {
    const file = parseDiff(diff)[0]!;
    const shown = { file: 'src/server.ts', lines: [6, 7] };
    const hidden = { file: 'src/server.ts', lines: [40, 41] };
    const other = { file: 'src/app.ts', lines: [6, 7] };
    const { byLine, loose } = anchorFindings(file, [shown, hidden, other]);
    expect([...byLine.entries()]).toEqual([[7, [shown]]]);
    expect(loose).toEqual([hidden]);
  });

  it('groups events into one block per gate execution, with its own cost and tool calls', () => {
    const items = activity([
      event(1, 'run.created'),
      started(2, 'review'),
      event(3, 'tool.called', { tool: 'Read', file_path: '/w/src/a.ts' }, 'review'),
      event(4, 'cost.updated', { gate_cost_usd: 0.05 }, 'review'),
      event(5, 'gate.completed', { status: 'succeeded', result: 'fail' }, 'review'),
      started(6, 'review'),
      event(7, 'cost.updated', { gate_cost_usd: 0.09 }, 'review'),
      event(8, 'escalation.raised', { reason: 'fix limit' }, 'review'),
    ], '/w');
    expect(items.map((i) => i.kind)).toEqual(['run', 'gate', 'gate']);
    const [, first, second] = items as [unknown, GateBlock, GateBlock];
    expect(first).toMatchObject({ result: 'fail', status: 'succeeded', tools: [{ tool: 'Read', text: 'Read src/a.ts' }] });
    expect(first.costUsd).toBeCloseTo(0.05);
    expect(second.costUsd).toBeCloseTo(0.04);
    expect(second.endedAt).toBeUndefined();
    expect(second.notes).toEqual([{ seq: 8, text: 'escalado: fix limit', tone: 'bad' }]);
    expect(duration('2026-12-10T22:02:54Z', '2026-12-10T22:04:56Z')).toBe('2m 02s');
    expect(duration('2026-12-10T22:02:54Z', '2026-12-10T22:03:03Z')).toBe('9s');
  });

  it('orders review iterations and marks the findings a later review no longer raises', () => {
    expect(iterationFiles(['review.json', 'review-10.json', 'review-2.json', 'verify-1.json'], 'review')).toEqual(['review-2.json', 'review-10.json']);
    expect(iterationFiles(['review.json'], 'review')).toEqual(['review.json']);
    const finding = (id: string, rubric: string) => ({ id, severity: 'major', rubric_id: rubric, file: 'src/server.ts', lines: [8, 9], quote: 'q', problem: 'p', suggested_fix: 's' }) as Finding;
    const tagged = tagFindings([
      { iteration: 1, findings: [finding('F-1', 'R-04'), finding('F-2', 'R-05')] },
      { iteration: 2, findings: [finding('F-1', 'R-05')] },
    ]);
    expect(tagged.map((f) => [f.iteration, f.rubric_id, f.resolved])).toEqual([
      [1, 'R-04', true],
      [1, 'R-05', false],
      [2, 'R-05', false],
    ]);
  });

  it('lays the header strip left to right, with fix under review and loops on top and bottom handles', () => {
    const gates = Object.fromEntries(['intake', 'plan', 'execute', 'verify', 'review', 'fix', 'deliver', 'retro'].map((g) => [g, { status: 'succeeded', attempts: 1 }]));
    const run = { status: 'succeeded', mode: 'standard', current_gate: null, gates } as unknown as Run;
    const { nodes, edges, done, total } = miniGraph(pipeline('feature'), run, events);
    const at = (id: string) => nodes.find((n) => n.id === id)!;
    expect(['intake', 'plan', 'execute', 'verify', 'review'].map((g) => at(g).x)).toEqual([0, 1, 2, 3, 4].map((i) => i * MINI_COL));
    expect(at('fix')).toMatchObject({ x: at('review').x, y: MINI_ROW });
    expect(edges.find((e) => e.id === 'verify->review')).toMatchObject({ sourceHandle: 'r', targetHandle: 'l', loop: false, state: 'done' });
    expect(edges.find((e) => e.id === 'review->fix')).toMatchObject({ sourceHandle: 'b-out', targetHandle: 't-in', loop: true, count: 2 });
    expect(edges.find((e) => e.id === 'fix->verify')).toMatchObject({ sourceHandle: 't-out', targetHandle: 'b-in', loop: true });
    expect([done, total]).toEqual([8, 8]);
    // A clean run never needs fix, so fix does not count towards the total.
    const clean = { ...run, gates: { ...gates, fix: undefined } } as unknown as Run;
    expect(miniGraph(pipeline('feature'), clean).total).toBe(7);
    // Gates a quick run skips count as done.
    const quick = { ...clean, gates: { ...clean.gates, review: { status: 'skipped', attempts: 0 } } } as unknown as Run;
    expect(miniGraph(pipeline('feature'), quick).done).toBe(7);
  });

  it('formats money in pt-BR and shortens model ids', () => {
    expect(money(0.461)).toBe('US$ 0,461');
    expect(money(1.94, 2)).toBe('US$ 1,94');
    expect(shortModel('claude-sonnet-5-5')).toBe('sonnet 5.5');
  });
});

describe('new request card (M2-15)', () => {
  const base = { reason: 'pede uma revisão', ready: true, summary: 's', repo: '/r', base: 'main', branch: 'feat', commits: 2, files: 4, lines: 128 };

  it('shows the size of a working-tree review and what it includes', () => {
    const card = proposalCard({ ...base, pipeline: 'review-only', target: 'worktree' });
    expect(card).toMatchObject({ headline: 'Entendi: revisão de código', runLabel: 'Rodar revisão', footnote: 'Nada no seu código é alterado' });
    expect(card.facts).toEqual([
      { label: 'Arquivos', value: '4' },
      { label: 'Linhas alteradas', value: '128' },
      { label: 'Inclui', value: 'não commitado + 2 commits' },
    ]);
    expect(proposalCard({ ...base, commits: 1, pipeline: 'review-only', target: 'commits' }).facts[2]!.value).toBe('1 commit');
  });

  it('describes implementation and plan requests without review facts', () => {
    const feature = proposalCard({ ...base, pipeline: 'feature', target: null });
    expect(feature.facts).toEqual([]);
    expect(feature.steps[0]).toBe('Plano');
    expect(feature.footnote).toContain('worktree');
    expect(proposalCard({ ...base, pipeline: 'plan-only', target: null }).runLabel).toBe('Planejar');
    expect(INTENT_OPTIONS.map((o) => o.id)).toEqual(['review-only', 'feature', 'plan-only']);
  });
});

describe('context and memory views (M2-16)', () => {
  const report = (over: Partial<ContextReport> = {}): ContextReport => ({
    call: 1,
    agent: 'executor',
    model: 'claude-haiku-5-5',
    resumed: false,
    context_tokens: 10000,
    parts: { agent: 1400, instructions: 200, lessons: 800, prompt: 1600 },
    instructions: [
      { path: 'CLAUDE.md', status: 'loaded', tokens: 165, paths: [], matched: null },
      { path: 'AGENTS.md', status: 'not_imported', tokens: 40, paths: [], matched: null },
      { path: '.claude/rules/api.md', status: 'matched', tokens: 30, paths: ['src/routes/**'], matched: 'src/routes/users.ts' },
    ],
    lessons: [
      { id: 'l1', title: 'Wrap body reads', decision: 'loaded', globs: [{ glob: 'src/**', file: 'src/server.ts' }], keywords: ['body'] },
      { id: 'l2', title: 'Lint locally', decision: 'no_match', globs: [], keywords: [] },
    ],
    sections: ['Plan', 'Subtask S1'],
    files: ['src/server.ts'],
    isolation: { checked: true, plugins: ['orchestrator-core'], mcp_servers: [], skills: [], tools: ['Read'], violations: [] },
    ...over,
  });

  it('splits the measured first-turn context into estimated parts, the rest being Claude Code itself', () => {
    expect(composition(report()).map((p) => [p.key, p.tokens, p.pct])).toEqual([
      ['agent', 1400, 14],
      ['instructions', 200, 2],
      ['lessons', 800, 8],
      ['prompt', 1600, 16],
      ['claude', 6000, 60],
    ]);
    // Estimates above the measured total never give a negative remainder.
    expect(composition(report({ context_tokens: 1000 })).at(-1)).toMatchObject({ key: 'claude', tokens: 0 });
  });

  it('explains instruction files and lesson decisions in pt-BR, and sums a session up in one line', () => {
    const [claude, agents, rule] = report().instructions;
    expect(instructionNote(claude!)).toBe('165 tokens · carregado no início da sessão');
    expect(instructionNote(agents!)).toContain('nenhum CLAUDE.md o importa');
    expect(instructionNote(rule!)).toBe('30 tokens · entra quando a sessão ler src/routes/users.ts (paths: src/routes/**)');
    expect(lessonReason(report().lessons[0]!)).toBe('casou: arquivo src/server.ts (src/**) e a palavra “body”');
    expect(lessonReason(report().lessons[1]!)).toBe('nenhum arquivo ou palavra casou');
    expect(contextLine(report())).toBe('contexto: CLAUDE.md · 1 lição · 10.000 tokens');
    expect(contextLine(report({ resumed: true }))).toBe('contexto: sessão retomada (continua a conversa anterior)');
  });

  it('shows product knowledge as its own part of the context, with why each entry was or was not given', () => {
    const k = (ref: string, decision: 'loaded' | 'other_gate' | 'no_match' | 'not_cited' | 'over_cap', extra = {}) => ({
      ref,
      title: ref,
      type: 'rule' as const,
      decision,
      cited: false,
      globs: [],
      keywords: [],
      ...extra,
    });
    const withKnowledge = report({
      parts: { agent: 1400, instructions: 200, lessons: 800, knowledge: 500, prompt: 1600 },
      knowledge: [k('doacao/R-01', 'loaded', { keywords: ['recibo'] }), k('doacao/R-02', 'loaded'), k('adrs/D-01', 'other_gate')],
    });
    expect(composition(withKnowledge).map((p) => [p.key, p.tokens])).toEqual([
      ['agent', 1400],
      ['instructions', 200],
      ['lessons', 800],
      ['knowledge', 500],
      ['prompt', 1600],
      ['claude', 5500],
    ]);
    expect(contextLine(withKnowledge)).toBe('contexto: CLAUDE.md · 1 lição · 2 entradas de conhecimento · 10.000 tokens');
    expect(knowledgeReason(k('a/1', 'loaded', { keywords: ['recibo'] }))).toBe('casou: a palavra “recibo”');
    expect(knowledgeReason(k('a/1', 'loaded', { cited: true }))).toBe('citada pelo plano');
    expect(knowledgeReason(k('a/1', 'loaded'))).toBe('sem escopo: vale para toda sessão desta etapa');
    expect(knowledgeReason(k('a/1', 'not_cited'))).toBe('o plano não citou esta entrada');
    expect(knowledgeReason(k('a/1', 'other_gate'))).toBe('a base não está ligada a esta etapa');
    expect(knowledgeReason(k('a/1', 'over_cap'))).toBe('ficou de fora pelo limite de tokens de conhecimento');
    expect(knowledgeType(k('a/1', 'loaded', { type: 'glossary' }))).toBe('glossário');
  });

  it('reads sessions from context.assembled events and shows them in the gate block of the feed', () => {
    const data = report() as unknown as Record<string, unknown>;
    const events = [
      event(1, 'gate.started', {}, 'execute'),
      event(2, 'lesson.loaded', { lessons: ['l1'] }, 'execute'),
      event(3, 'context.assembled', data, 'execute'),
      event(4, 'gate.completed', { status: 'succeeded' }, 'execute'),
    ];
    expect(runContexts(events).map((c) => [c.seq, c.gate, c.agent])).toEqual([[3, 'execute', 'executor']]);
    const [block] = activity(events) as GateBlock[];
    expect(block!.contexts).toEqual([{ seq: 3, text: 'contexto: CLAUDE.md · 1 lição · 10.000 tokens' }]);
    expect(block!.notes).toEqual([]);
  });

  it('parses lesson bodies, pattern inputs, scopes and the memory route', () => {
    expect(lessonParts('**Rule:** Wrap reads.\n**Why:** It crashed\non abort.\n**Example:** try { }')).toEqual({
      rule: 'Wrap reads.',
      why: 'It crashed\non abort.',
      example: 'try { }',
    });
    expect(lessonParts('Plain text lesson.')).toEqual({ rule: 'Plain text lesson.', why: '', example: '' });
    expect(splitPatterns(' src/**, test/*.ts ,,\nbody ')).toEqual(['src/**', 'test/*.ts', 'body']);
    expect(scopeLabel('project', '/Users/x/demo-repo')).toBe('projeto demo-repo');
    expect(scopeLabel('flavor:node', undefined)).toBe('flavor node');
    expect(parseRoute('/memory')).toEqual({ view: 'memory' });
  });
});

describe('sidebar: runs that need you', () => {
  const run = (run_id: string, status: string, pause?: { kind: string; reason: string }, current_gate: string | null = null) =>
    ({ run_id, status, current_gate, ...(pause ? { pause } : {}) }) as unknown as Parameters<typeof waitingLabel>[0] & { run_id: string };

  it('puts waiting runs first and keeps the order inside each group', () => {
    const runs = [run('0005', 'succeeded'), run('0004', 'awaiting_human'), run('0003', 'running'), run('0002', 'awaiting_approval'), run('0001', 'failed')];
    const { waiting, rest } = splitRuns(runs);
    expect(waiting.map((r) => r.run_id)).toEqual(['0004', '0002']);
    expect(rest.map((r) => r.run_id)).toEqual(['0005', '0003', '0001']);
  });

  it('says what the person has to do', () => {
    expect(waitingLabel(run('1', 'awaiting_approval', { kind: 'approval', reason: 'r' }, 'plan'))).toBe('aprovar o plano');
    expect(waitingLabel(run('2', 'awaiting_human', { kind: 'escalation', reason: 'r' }, 'execute'))).toBe('escalado em execute');
    expect(waitingLabel(run('3', 'awaiting_human', { kind: 'blocked', reason: 'r' }, 'plan'))).toBe('bloqueado em plan');
    expect(waitingLabel(run('4', 'awaiting_human'))).toBe('aguardando você');
  });
});

describe('environment and repositories', () => {
  const now = new Date('2026-12-11T12:00:00Z');
  const checks = [
    { name: 'node', ok: true, detail: '24.16.0' },
    { name: 'gh', ok: false, detail: 'não encontrado', fix: 'brew install gh' },
    { name: 'gitleaks', ok: false, detail: 'não encontrado', fix: 'brew install gitleaks' },
  ];

  it('only missing tools that stop runs from passing become a blocking warning', () => {
    const summary = checkSummary(checks);
    expect([summary.ok, summary.missing]).toEqual([1, 2]);
    expect(summary.blocking.map((c) => c.name)).toEqual(['gitleaks']);
    expect(checkViews([{ name: 'CLAUDE.md', ok: true, detail: '' }])[0]?.section).toBe('repo');
    expect(checkViews(checks).map((c) => c.name)).toEqual(['gh', 'gitleaks', 'node']);
  });

  it('a broken knowledge base is a repository item to fix, never a blocker for runs', () => {
    const broken = { name: 'conhecimento', ok: false, detail: 'ignorado: x', fix: 'corrija em .orchestrator/knowledge' };
    expect(checkViews([broken])[0]).toMatchObject({ section: 'repo', blocks: '' });
    expect(checkSummary([broken]).blocking).toEqual([]);
  });

  it('says where and when each repository was last seen', () => {
    const base = { path: '/Users/x/dev/api', name: 'api', run_id: null };
    expect(repoOrigin({ ...base, via: 'session', used_at: '2026-12-11T11:59:30Z' }, now)).toBe('Claude Code · agora');
    expect(repoOrigin({ ...base, via: 'run', run_id: '0017', used_at: '2026-12-10T09:00:00Z' }, now)).toBe('run 0017 · ontem');
    expect(sinceLabel('2026-12-11T11:20:00Z', now)).toBe('há 40 min');
    expect(sinceLabel('2026-12-08T11:00:00Z', now)).toBe('há 3 dias');
    expect(shortPath('/Users/x/dev/api')).toBe('~/dev/api');
    expect(shortPath('/tmp/repo')).toBe('/tmp/repo');
  });

  it('offers the one repository an older server reports instead of breaking the new request page', () => {
    expect(repoChoices({ repo: '/w/api' }, now)).toEqual([{ path: '/w/api', name: 'api', used_at: now.toISOString(), via: 'session', run_id: null }]);
    expect(repoChoices({ repo: null }, now)).toEqual([]);
    const details = [{ path: '/w/b', name: 'b', used_at: '2026-12-11T10:00:00Z', via: 'run' as const, run_id: '0002' }];
    expect(repoChoices({ repo: '/w/b', details }, now)).toBe(details);
  });

  it('routes the environment page', () => {
    expect(parseRoute('/environment')).toEqual({ view: 'environment' });
  });
});

describe('project approval label', () => {
  it('labels lessons committed in the repository', () => {
    expect(scopeLabel('repo', undefined)).toBe('repositório');
  });

  it('names the project commands when a run waits at intake', () => {
    expect(waitingLabel({ status: 'awaiting_approval', current_gate: 'intake', pause: { kind: 'approval', reason: 'x' } })).toBe('aprovar comandos do projeto');
    const reason = approvalReason(parseProjectFile('commands:\n  build: [npm, run, build]\nchecks:\n  - {id: e2e, run: [npm, run, e2e], parser: exit-code}\n'));
    expect(projectApprovalCommands({ current_gate: 'intake', pause: { kind: 'approval', reason } })).toEqual(['build: npm run build', 'check e2e: npm run e2e']);
    expect(projectApprovalCommands({ current_gate: 'execute', pause: { kind: 'approval', reason } })).toBeNull();
  });
});

describe('knowledge map', () => {
  const catalog: KnowledgeCatalog = {
    ref: 'abc',
    problems: [],
    bases: [
      { id: 'arch', title: 'Arquitetura', owner: 'time', reviewed_at: '2026-12-01', default: true, gates: ['plan', 'review'], entries: 1, tokens: 1000 },
      { id: 'style', title: 'Estilo', owner: 'time', reviewed_at: '2026-12-01', default: true, gates: ['execute'], entries: 1, tokens: 2500 },
      { id: 'security', title: 'Segurança', owner: 'time', reviewed_at: '2026-12-01', default: false, gates: ['review'], entries: 1, tokens: 2500 },
    ],
  };
  const sec = { base: 'security', gate: 'review' } as const;

  it('starts from the default bases, one edge per declared gate', () => {
    expect(defaultEdges(catalog)).toEqual([
      { base: 'arch', gate: 'plan' },
      { base: 'arch', gate: 'review' },
      { base: 'style', gate: 'execute' },
    ]);
  });

  it('toggles an edge without duplicating it or changing the input', () => {
    const edges = defaultEdges(catalog);
    const added = toggleEdge(edges, sec);
    expect(added).toEqual([...edges, sec]);
    expect(toggleEdge(added, sec)).toEqual(edges);
    expect(toggleEdge(edges, { base: 'arch', gate: 'plan' })).toEqual([
      { base: 'arch', gate: 'review' },
      { base: 'style', gate: 'execute' },
    ]);
    expect(toggleEdge(added, sec).filter((e) => e.base === 'security')).toEqual([]);
    expect(edges).toEqual(defaultEdges(catalog));
    expect(added).not.toBe(edges);
  });

  it('lists the bases with no edge in the tray', () => {
    const edges = defaultEdges(catalog);
    expect(trayBases(catalog, edges).map((b) => b.id)).toEqual(['security']);
    expect(trayBases(catalog, edges.filter((e) => e.base !== 'style')).map((b) => b.id)).toEqual(['style', 'security']);
  });

  it('tells how each base is linked: default, changed, added or off', () => {
    const edges = defaultEdges(catalog);
    expect(baseOrigin(catalog, edges, 'arch')).toBe('default');
    expect(baseOrigin(catalog, [...edges].reverse(), 'arch')).toBe('default');
    expect(baseOrigin(catalog, [{ base: 'arch', gate: 'plan' }], 'arch')).toBe('changed');
    expect(baseOrigin(catalog, edges, 'style')).toBe('default');
    expect(baseOrigin(catalog, edges.filter((e) => e.base !== 'style'), 'style')).toBe('off');
    expect(baseOrigin(catalog, [...edges, sec], 'security')).toBe('added');
    expect(baseOrigin(catalog, edges, 'security')).toBe('off');
  });

  it('sums the tokens of the bases linked to each gate and flags the ones over the cap', () => {
    const edges = [...defaultEdges(catalog), sec];
    expect(stageLoad(catalog, edges)).toEqual([
      { gate: 'plan', tokens: 1000, cap: MAX_KNOWLEDGE_TOKENS, over: false },
      { gate: 'execute', tokens: 2500, cap: MAX_KNOWLEDGE_TOKENS, over: false },
      { gate: 'review', tokens: 3500, cap: MAX_KNOWLEDGE_TOKENS, over: true },
    ]);
    expect(stageLoad(catalog, [{ base: 'arch', gate: 'plan' }, { base: 'arch', gate: 'plan' }])[0]!.tokens).toBe(1000);
  });

  it('keeps the panel cap equal to the server cap', () => {
    expect(MAX_KNOWLEDGE_TOKENS).toBe(SERVER_MAX_KNOWLEDGE_TOKENS);
    expect(stageLoad(catalog, [])[0]!.cap).toBe(SERVER_MAX_KNOWLEDGE_TOKENS);
  });

  it('asks the server only for the map that differs from the defaults, sorted by base then gate', () => {
    const edges = defaultEdges(catalog);
    expect(requestKnowledge(catalog, edges)).toBeUndefined();
    expect(requestKnowledge(catalog, [...edges].reverse())).toBeUndefined();
    expect(requestKnowledge(catalog, [{ base: 'style', gate: 'execute' }, { base: 'security', gate: 'review' }, { base: 'arch', gate: 'review' }, { base: 'arch', gate: 'plan' }])).toEqual([
      { base: 'arch', gate: 'plan' },
      { base: 'arch', gate: 'review' },
      { base: 'security', gate: 'review' },
      { base: 'style', gate: 'execute' },
    ]);
    expect(requestKnowledge(catalog, [{ base: 'style', gate: 'execute' }, { base: 'arch', gate: 'review' }])).toEqual([
      { base: 'arch', gate: 'review' },
      { base: 'style', gate: 'execute' },
    ]);
    expect(requestKnowledge(catalog, [])).toEqual([]);
  });

  it('lays the run, the gates and the linked bases on the map', () => {
    const layout = mapLayout(catalog, defaultEdges(catalog));
    expect(layout.run).toEqual({ id: 'run', x: 20, y: 330 });
    expect(layout.gates.map((g) => [g.id, g.x, g.y])).toEqual([
      ['plan', 250, 150],
      ['execute', 250, 330],
      ['review', 250, 490],
    ]);
    // Both bases average the middle gate (index 1): ties are broken by id.
    expect(layout.bases).toEqual([
      { id: 'arch', x: 600, y: 60 },
      { id: 'style', x: 600, y: 140 },
    ]);
    expect(layout.tray).toEqual([{ id: 'security', x: 20, y: 650 }]);
  });

  it('puts a base linked to plan above one linked to review, whatever the catalog order', () => {
    const layout = mapLayout(catalog, [
      { base: 'security', gate: 'plan' },
      { base: 'arch', gate: 'review' },
    ]);
    expect(layout.bases.map((b) => b.id)).toEqual(['security', 'arch']);
    expect(layout.bases.map((b) => b.y)).toEqual([60, 140]);
    expect(layout.tray.map((t) => t.id)).toEqual(['style']);
  });

  it('places bases with no link in the tray, one step apart', () => {
    const layout = mapLayout(catalog, defaultEdges(catalog).filter((e) => e.base === 'arch'));
    expect(layout.tray).toEqual([
      { id: 'style', x: 20, y: 650 },
      { id: 'security', x: 220, y: 650 },
    ]);
  });
});

describe('pause view: the developer picks a way forward, never writes it', () => {
  const options = [
    { label: 'Mover os testes novos para um arquivo próprio', guidance: 'Put the new tests in test/knowledge-summary.test.ts.' },
    { label: 'Entregar sem os testes de import', guidance: 'Keep only the new it blocks.' },
  ];
  const paused = (gate: string, pause: Run['pause']) => ({ status: 'awaiting_human' as const, current_gate: gate as Run['current_gate'], pause });

  it('shows the options the blocked agent proposed, with the reason only as details', () => {
    const view = pauseView(paused('fix', { kind: 'blocked', reason: 'Fix blocked: the check flags test/a.test.ts', options }));
    expect(view).toEqual({ headline: 'A correção parou e propôs como seguir. Escolha uma opção:', options, fallback: false, details: 'Fix blocked: the check flags test/a.test.ts' });
  });

  it('falls back to retry or draft when there is no option, and names budget and loop limits', () => {
    expect(pauseView(paused('execute', { kind: 'blocked', reason: 'S1: executor returned an invalid report' }))).toMatchObject({
      headline: 'A execução parou sem uma saída clara.',
      options: [],
      fallback: true,
    });
    expect(pauseView(paused('plan', { kind: 'blocked', reason: 'Gate "plan" reached its budget ($0.40 spent)' }))?.headline).toBe('O plano parou: chegou ao teto de orçamento da etapa.');
    expect(pauseView(paused('fix', { kind: 'escalation', reason: 'fix loop limit reached' }))?.headline).toBe('O ciclo de revisão e correção chegou ao limite sem ficar verde.');
  });

  it('is nothing while the run is not waiting on the developer', () => {
    expect(pauseView({ status: 'running', current_gate: 'execute' })).toBeNull();
    expect(pauseView({ status: 'awaiting_approval', current_gate: 'plan', pause: { kind: 'approval', reason: 'Approve' } })).toBeNull();
  });
});

describe('new request: which repository (C2, #41)', () => {
  const proposal = { pipeline: 'review-only' as const, reason: 'pede uma revisão', ready: true, summary: 's', repo: '/Users/ana/code/diaconia-node', base: 'main', branch: 'feat', target: 'worktree' as const, commits: 0, files: 1, lines: 2 };
  const question = {
    ready: false as const,
    needs: 'repo' as const,
    summary: 'Em qual repositório devo fazer essa alteração?',
    options: [
      { id: 'diaconia-node', name: 'diaconia-node', path: '/Users/ana/code/diaconia-node', remote: 'github.com/ana/diaconia-node' },
      { id: 'diaconia-angular', name: 'diaconia-angular', path: '/Users/ana/code/diaconia-angular', remote: null },
    ],
  };

  it('tells the question from a proposal and shows one button per option, with nothing preselected', () => {
    expect(isRepoQuestion(question)).toBe(true);
    expect(isRepoQuestion(proposal)).toBe(false);
    expect(repoQuestionView(question)).toEqual({
      title: 'Em qual repositório devo fazer essa alteração?',
      options: [
        { id: 'diaconia-node', label: 'diaconia-node', detail: '~/code/diaconia-node', path: '/Users/ana/code/diaconia-node' },
        { id: 'diaconia-angular', label: 'diaconia-angular', detail: '~/code/diaconia-angular', path: '/Users/ana/code/diaconia-angular' },
      ],
      empty: null,
    });
    expect(repoQuestionView({ ...question, options: [] }).empty).toBe('Nenhum repositório registrado ainda: informe a pasta em “Outro”.');
    // A long path keeps its end, where two copies of a repository differ.
    const deep = { id: 'x', name: 'diaconia-angular', path: '/Users/ana/Documents/projetos/clientes/diaconia/diaconia-angular', remote: null };
    expect(repoQuestionView({ ...question, options: [deep] }).options[0]!.detail).toBe('…/clientes/diaconia/diaconia-angular');
  });

  it('takes a full path or a GitHub link in "Outro", saying which one it will do', () => {
    expect(otherRepo(' /Users/ana/code/loja ')).toEqual({ body: { path: '/Users/ana/code/loja' }, action: 'Usar esta pasta' });
    expect(otherRepo('https://github.com/ana/loja')).toEqual({ body: { url: 'https://github.com/ana/loja' }, action: 'Clonar e usar' });
    expect(otherRepo('git@github.com:ana/loja.git')).toMatchObject({ body: { url: 'git@github.com:ana/loja.git' } });
    for (const text of ['code/loja', '', 'https://gitlab.com/ana/loja']) {
      expect(otherRepo(text)).toEqual({ error: 'Informe o caminho completo da pasta (começando com /) ou o link do repositório no GitHub.' });
    }
  });

  it('names the repository of the proposal and how the request showed it', () => {
    expect(repoLine(proposal)).toBeNull();
    expect(repoLine({ ...proposal, repo_id: 'diaconia-node', repo_evidence: { kind: 'name', text: 'diaconia node' } })).toEqual({
      repo: 'diaconia-node',
      path: '~/code/diaconia-node',
      how: 'pelo nome “diaconia node” no pedido',
    });
    expect(repoLine({ ...proposal, repo_id: 'diaconia-node', repo_evidence: { kind: 'chosen', text: 'diaconia-node' } })?.how).toBe('escolhido por você');
    expect(repoLine({ ...proposal, repo_id: 'diaconia-node', repo_evidence: { kind: 'follow_up', text: '0012' } })?.how).toBe('continua o run 0012');
  });

  it('starts the run with the same choice and never sends the repository path', () => {
    expect(runRequest(' revisa ', proposal, 'diaconia-node')).toEqual({ prompt: 'revisa', pipeline: 'review-only', chosen: 'diaconia-node', target: 'worktree' });
    const plan = { ...proposal, pipeline: 'plan-only' as const, target: null, issue: { number: 12, title: 't', url: 'u', criteria: 2 } };
    expect(runRequest('faça a issue 12 do diaconia-node', plan, undefined, 'full')).toEqual({ prompt: 'faça a issue 12 do diaconia-node', pipeline: 'plan-only', issue: 12, mode: 'full' });
  });
});

describe('environment: the product of the repository (C3, #46)', () => {
  it('is a repository item that says where the product lives, never a blocker for runs', () => {
    const broken = { name: 'produto', ok: false, detail: 'O repositório github.com/o/n aparece em dois produtos', fix: 'corrija em products/ do harness' };
    expect(checkViews([broken])[0]).toMatchObject({ section: 'repo', blocks: '' });
    expect(checkViews([broken])[0]?.purpose).toContain('products/<id>/product.yaml');
    expect(checkSummary([broken]).blocking).toEqual([]);
  });
});

describe('run view: the answer in the conversation and its documents', () => {
  const plan: PlanOutput = {
    summary: 'Troca o `endpoint`.',
    acceptance_criteria: [{ id: 'AC-1', text: 'responde 200' }],
    subtasks: [
      { id: 'S1', goal: 'mudar a rota', files_to_change: ['src/a.ts'], context_files: [], steps: ['editar', 'testar'], acceptance: ['ok'], verify_cmd: 'npm test', do_not_touch: [] },
    ],
    risks: ['pode quebrar o cliente'],
  };
  const finding = (id: string, severity: Finding['severity'], over: Partial<Finding> = {}): Finding => ({
    id,
    severity,
    rubric_id: 'R-01',
    file: 'src/a.ts',
    lines: [3, 4],
    quote: 'x',
    problem: `problema ${id}`,
    suggested_fix: 'corrigir',
    ...over,
  });
  const review = (findings: Finding[] = []): Review => ({
    run_id: '0001',
    iteration: 1,
    reviewer: { model: 'm', rubric: 'node@0.1.0' },
    criteria_coverage: [{ id: 'AC-1', status: 'covered', evidence: 'src/a.ts:3' }],
    findings,
  });
  const verify: Verify = {
    all_green: false,
    checks: [
      { id: 'lint', command: 'npx eslint .', status: 'pass', duration_ms: 1, failures: [] },
      { id: 'test', command: 'npx vitest run', status: 'error', duration_ms: 1, failures: [{ message: 'vitest não encontrado' }] },
    ],
    tests_modified: [],
  };
  const run = (status: Run['status'], pipelineRef = 'feature@1', over: Partial<Run> = {}) =>
    ({ status, pipeline: pipelineRef, current_gate: null, branch: 'orc/0001-x', ...over }) as Run;
  const delivery = { branch: 'orc/0001-x', pr_url: 'https://github.com/o/n/pull/7' };

  it('a planning run answers with what the plan says, never with a file path', () => {
    const docs: RunDocs = { plan, delivery: { pr_url: null } };
    expect(runAnswer(run('succeeded', 'plan-only@1'), docs)).toBe(plan.summary);
    expect(docCards(run('succeeded', 'plan-only@1'), docs)).toEqual([{ id: 'plan', label: 'Plano', detail: '1 subtarefa · 1 critério · 1 risco' }]);
  });

  it('a code run says where the code is: the pull request, a draft or the local branch', () => {
    expect(runAnswer(run('succeeded'), { plan, delivery })).toBe(`**O código está no PR #7**, na branch \`orc/0001-x\`.\n\n${plan.summary}`);
    expect(runAnswer(run('succeeded'), { delivery: { ...delivery, draft: true } })).toContain('como rascunho');
    expect(runAnswer(run('succeeded'), { delivery: { pr_url: null } })).toBe('**O código ficou na branch local `orc/0001-x`**, sem pull request.');
  });

  it('only an https pull request becomes a link', () => {
    expect(pullRequest(delivery)).toEqual({ url: delivery.pr_url, label: 'PR #7' });
    expect(pullRequest({ pr_url: 'javascript:alert(1)' })).toBeNull();
    expect(pullRequest(undefined)).toBeNull();
  });

  it('a review answers with the verdict deliver wrote and the blocking findings first', () => {
    const findings = [finding('F-1', 'nit'), finding('F-2', 'blocker')];
    const answer = runAnswer(run('succeeded', 'review-only@1'), { report: '# Review report\n\n**Verdict: changes requested**\n', review: review(findings) });
    expect(answer).toBe('**Precisa de mudanças.**\n\n- **BLOCKER** `src/a.ts:3` problema F-2\n- **NIT** `src/a.ts:3` problema F-1');
    expect(runAnswer(run('succeeded', 'review-only@1'), { report: '**Verdict: pass**' })).toMatch(/^\*\*Aprovado/);
    expect(runAnswer(run('succeeded', 'review-only@1'), { report: '**Verdict: inconclusive (some checks could not run)**' })).toMatch(/^\*\*Inconclusivo/);
    const many = Array.from({ length: 7 }, (_, i) => finding(`F-${i + 1}`, 'minor'));
    expect(runAnswer(run('succeeded', 'review-only@1'), { review: review(many) })).toContain('- e 2 outros achados no review');
  });

  it('has no answer while it runs, and says where it stopped otherwise', () => {
    expect(runAnswer(run('running'), { plan })).toBeNull();
    expect(runAnswer(run('awaiting_approval', 'feature@1', { current_gate: 'plan' }), { plan })).toContain('espera a sua aprovação');
    expect(runAnswer(run('awaiting_approval', 'feature@1', { current_gate: 'intake' }), {})).toBeNull();
    expect(runAnswer(run('failed', 'feature@1', { current_gate: 'execute' }), {})).toBe('**O run falhou na etapa execute.**');
    expect(runAnswer(run('aborted'), {})).toBe('**O run foi abortado.**');
  });

  it('offers the changes first in a code run and last in a review, and leaves out an empty diff', () => {
    const docs: RunDocs = { plan, review: review(), verify, diff: { files: 2, additions: 231, deletions: 4 } };
    expect(docCards(run('succeeded'), docs).map((c) => [c.id, c.detail])).toEqual([
      ['diff', '2 arquivos · +231 −4'],
      ['review', '1 de 1 critério · 0 achados'],
      ['checks', '1 de 2 verdes'],
      ['plan', '1 subtarefa · 1 critério · 1 risco'],
    ]);
    expect(docCards(run('succeeded', 'review-only@1'), { ...docs, report: 'x' }).map((c) => c.id)).toEqual(['review', 'report', 'checks', 'plan', 'diff']);
    expect(docCards(run('succeeded'), { plan, diff: { files: 0, additions: 0, deletions: 0 } }).map((c) => c.id)).toEqual(['plan']);
  });

  it('every other file of the run stays one click away, with a name the developer reads', () => {
    const names = ['delivery.json', 'plan.json', 'plan.md', 'request.json', 'review-1.json', 'review.json', 'verify.json', 'review-report.md', 'novo.json'];
    expect(otherFiles(names).map(fileLabel)).toEqual(['Entrega', 'Pedido', 'novo.json']);
    expect([fileLabel('verify-2.json'), fileLabel('review.json')]).toEqual(['Checks 2', 'Review']);
  });

  it('counts the time the gates worked, not the hours the run waited for a person', () => {
    const at = (seq: number, type: OrcEvent['type'], time: string, gate: NonNullable<OrcEvent['gate']>, data = {}) => ({ ...event(seq, type, data, gate), at: `2026-12-10T${time}Z` });
    const items = activity([
      at(1, 'gate.started', '10:00:00', 'plan'),
      at(2, 'gate.completed', '10:01:00', 'plan', { status: 'succeeded', result: 'ok' }),
      at(3, 'gate.started', '15:00:00', 'execute'),
      at(4, 'gate.completed', '15:00:12', 'execute', { status: 'succeeded', result: 'ok' }),
      at(5, 'gate.started', '15:00:12', 'retro'),
      at(6, 'gate.completed', '15:00:12', 'retro', { status: 'skipped' }),
    ]);
    expect(workedSeconds(items)).toBe(72);
    expect(stepsLine(items)).toBe('2 etapas em 1m 12s · 1 pulada');
  });

  it('folds long requests and exports the documents in pt-BR', () => {
    expect([isLongRequest('curto'), isLongRequest('x'.repeat(421)), isLongRequest('a\n'.repeat(9))]).toEqual([false, true, true]);
    expect(planMarkdown(plan)).toContain('## S1: mudar a rota\n\nArquivos: `src/a.ts`\n\n1. editar\n2. testar\n\nVerificação: `npm test`');
    expect(reviewMarkdown(review())).toContain('- [x] AC-1: src/a.ts:3');
    expect(checksMarkdown(verify)).toContain('- test: não rodou (`npx vitest run`)\n  - vitest não encontrado');
  });
});

describe('markdown written by models', () => {
  it('keeps the asterisks of globs as code instead of bold', () => {
    expect(protectGlobs('Do not touch: src/**, .claude/**, ui/src/**/*.ts, *.json')).toBe('Do not touch: `src/**`, `.claude/**`, `ui/src/**/*.ts`, `*.json`');
    expect(protectGlobs('**/*.md e dist/*')).toBe('`**/*.md` e `dist/*`');
  });

  it('leaves code, bold, lists and math alone', () => {
    const text = '- **negrito** e *itálico*, 2 * 3\n* item\n`src/**` fica\n```\nsrc/** *.ts\n```\n**src/a.ts**';
    expect(protectGlobs(text)).toBe(text);
  });

  it('marks only the code of a single line', () => {
    expect(codeSpans('rode `npm test` em src/**')).toEqual([
      { code: false, text: 'rode ' },
      { code: true, text: 'npm test' },
      { code: false, text: ' em src/**' },
    ]);
    expect(codeSpans('sem código')).toEqual([{ code: false, text: 'sem código' }]);
  });
});

describe('conversation in the panel', () => {
  const answer = (over: Partial<ConversationAnswer> = {}): ConversationAnswer => ({
    role: 'assistant',
    at: '2026-12-29T12:00:00Z',
    ended_at: '2026-12-29T12:01:05Z',
    status: 'done',
    text: 'ok',
    error: null,
    sources: [],
    actions: [],
    missing: [],
    suggestions: [],
    changes: [],
    model: 'm',
    cost_usd: 0.1,
    ...over,
  });
  const user = (text: string) => ({ role: 'user' as const, at: '2026-12-29T12:00:00Z', text });
  const source = (kind: 'file' | 'search' | 'github' | 'git', ok: boolean | null, label = 'x') => ({ kind, label, ok });

  it('has its own page, by number', () => {
    expect(parseRoute(conversationPath('0004'))).toEqual({ view: 'conversation', id: '0004' });
    expect(parseRoute('/conversations/x')).toEqual({ view: 'not_found' });
  });

  it('says what an answer consulted, counting only what was really read', () => {
    expect(sourcesLine([source('file', true, 'a'), source('file', true, 'b'), source('github', true), source('git', false)])).toBe('Fontes: 1 consulta ao GitHub, 2 arquivos');
    expect(sourcesLine([source('file', false)])).toBeNull();
    expect(workingLine([])).toBe('Entendendo o pedido');
    expect(workingLine([source('file', true), source('github', null)])).toBe('Consultando o GitHub');
    expect(workingLine([source('file', true)])).toBe('Pensando no que encontrou');
  });

  it('flags an answer that rests on nothing, but not a follow-up of one that looked', () => {
    const looked = answer({ sources: [source('github', true)] });
    expect(ungrounded([user('a'), answer()], 1)).toBe(true);
    expect(ungrounded([user('a'), answer({ sources: [source('file', false)] })], 1)).toBe(true);
    expect(ungrounded([user('a'), looked, user('b'), answer()], 3)).toBe(false);
    expect(ungrounded([user('a'), answer({ status: 'failed' })], 1)).toBe(false);
  });

  it('says what it is waiting for and what was done, without counting a look as an action', () => {
    const action = (status: ConversationAction['status'], kind: ConversationAction['kind'] = 'command') => ({ id: status, kind, title: 'Commit', detail: 'git commit', always_asks: false, status });
    expect(workingLine([], [action('done'), action('waiting')])).toBe('Esperando a sua decisão');
    expect(workingLine([], [action('running')])).toBe('Commit');
    expect(workingLine([], [action('done')])).toBe('Pensando no que encontrou');
    expect(actionsLine([action('done'), action('done'), action('failed'), action('refused'), action('done', 'look')])).toBe('Ações: 2 feitas, 1 com falha, 1 não executada');
    expect(actionsLine([action('done', 'look')])).toBeNull();
    expect(actionsTaken([action('waiting'), action('stopped')]).map((a) => a.status)).toEqual(['stopped']);
    expect(ungrounded([user('commita'), answer({ actions: [action('done')] })], 1)).toBe(false);
    expect(conversationStatus({ status: 'working', waiting: true }).label).toBe('esperando a sua decisão');
  });

  it('gives one click to go on when an answer did not finish', () => {
    const note = (over: Partial<ConversationAnswer>) => answerNote([user('compare tudo'), answer(over)], 1);
    expect(note({})).toBeNull();
    expect(note({ status: 'limit', error: 'chegou ao limite' })).toMatchObject({ text: 'chegou ao limite', action: { label: 'Continuar' } });
    expect(note({ status: 'failed', error: 'caiu' })?.action).toEqual({ label: 'Tentar de novo', text: 'compare tudo' });
    expect(note({ status: 'stopped' })?.action.text).toBe('compare tudo');
    expect(note({ status: 'stopped', sources: [source('file', true)] })?.action.label).toBe('Continuar');
  });

  it('sums the cost, times the answer and names the file it downloads', () => {
    expect(conversationCost({ messages: [user('a'), answer(), user('b'), answer({ cost_usd: null })] })).toBeCloseTo(0.1);
    expect(answerSeconds(answer(), 0)).toBe(65);
    expect([answerFile('0004', 1), answerFile('0004', 3)]).toEqual(['conversa-0004.md', 'conversa-0004-2.md']);
  });

  it('confirms a change by its title, since its request is already on the card', () => {
    const change = { title: 'Paginação', request: 'Adicionar paginação em /users.\nCom testes.' };
    expect(titledSummary({ summary: `Implementar numa branch nova: “${change.request}”. Plano e review.` }, change)).toBe('Implementar numa branch nova: “Paginação”. Plano e review.');
  });

  it('a run with nothing to change offers the conversation, not the buttons of a stopped plan', () => {
    const run = { status: 'awaiting_human', current_gate: 'plan', pause: { kind: 'not_a_change', reason: 'É uma pergunta.' } } as unknown as Run;
    expect(notAChange(run)).toBe('É uma pergunta.');
    expect(pauseView(run)).toBeNull();
    expect(waitingLabel(run)).toBe('não é mudança de código');
  });
});

describe('folder dialog', () => {
  const folder = (name: string, git = false, registered = false) => ({ name, path: `/p/${name}`, git, registered });
  const list = (over: Partial<FolderList> = {}): FolderList => ({
    path: '/p',
    parent: '/',
    home: '/Users/ana',
    git: false,
    registered: false,
    folders: [folder('docs'), folder('loja', true), folder('harness', true, true)],
    ...over,
  });

  it('takes a folder, with ~ for the home, or a GitHub link in the same field', () => {
    expect(typedPlace(' /p/loja ', '/Users/ana')).toEqual({ open: '/p/loja' });
    expect(typedPlace('~/projetos', '/Users/ana')).toEqual({ open: '/Users/ana/projetos' });
    expect(typedPlace('https://github.com/a/loja', '/Users/ana')).toEqual({ clone: 'https://github.com/a/loja' });
    expect(typedPlace('loja', '/Users/ana')).toHaveProperty('error');
  });

  it('adds the selected repository, enters a plain folder and refuses what is already there', () => {
    expect(folderAction(list(), '/p/loja')).toEqual({ does: 'add', path: '/p/loja', label: 'Adicionar' });
    expect(folderAction(list(), '/p/docs')).toEqual({ does: 'open', path: '/p/docs', label: 'Abrir' });
    expect(folderAction(list(), '/p/harness')).toMatchObject({ does: 'nothing', label: 'Já adicionado' });
    expect(folderAction(list(), null)).toMatchObject({ does: 'nothing', label: 'Adicionar' });
    expect(folderAction(list({ git: true }), null)).toMatchObject({ does: 'add', path: '/p' });
  });

  it('moves the selection with the arrows and stops at the ends', () => {
    expect(nextFolder(list(), null, 1)).toBe('/p/docs');
    expect(nextFolder(list(), null, -1)).toBe('/p/harness');
    expect(nextFolder(list(), '/p/docs', 1)).toBe('/p/loja');
    expect(nextFolder(list(), '/p/harness', 1)).toBe('/p/harness');
    expect(nextFolder(list({ folders: [] }), null, 1)).toBeNull();
  });
});

describe('run followed from its conversation', () => {
  it('is followed while something can still happen, a pause included', () => {
    expect((['queued', 'running', 'awaiting_approval', 'awaiting_human'] as const).some(runEnded)).toBe(false);
    expect((['succeeded', 'failed', 'aborted'] as const).every(runEnded)).toBe(true);
  });
});
