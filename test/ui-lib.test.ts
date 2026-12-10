import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { OrcEvent, Run } from '../src/config/schemas.js';
import { parsePipeline } from '../src/maestro/pipeline.js';
import { artifactsForGate, describeEvent, lessonsLoaded, mergeEvents, toolCalls } from '../ui/src/lib/events.js';
import { gateTone, runTone, usd } from '../ui/src/lib/format.js';
import { COLUMN_WIDTH, pipelineGraph } from '../ui/src/lib/graph.js';
import { gatePath, parseRoute } from '../ui/src/lib/route.js';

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
