import { appendFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Run } from '../src/config/schemas.js';
import { RunStore } from '../src/maestro/run-store.js';

const baseRun = JSON.parse(
  readFileSync(new URL('./fixtures/artifacts/run.json', import.meta.url), 'utf8'),
) as Run;

function runWithId(runId: string): Run {
  return { ...structuredClone(baseRun), run_id: runId };
}

describe('RunStore', () => {
  let root: string;
  let store: RunStore;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'orc-runs-'));
    store = new RunStore(root, () => new Date('2026-12-10T12:00:00Z'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('allocates sequential zero-padded run ids', () => {
    expect(store.nextRunId()).toBe('0001');
    store.create(runWithId('0001'));
    store.create(runWithId('0007'));
    expect(store.nextRunId()).toBe('0008');
  });

  it('creates the run folder, run.json and a run.created event', () => {
    store.create(runWithId('0001'));
    expect(readdirSync(join(root, '0001')).sort()).toEqual(['artifacts', 'events.jsonl', 'run.json']);
    expect(store.load('0001')).toEqual(runWithId('0001'));
    expect(store.readEvents('0001').map((e) => e.type)).toEqual(['run.created']);
  });

  it('refuses to create a run that already exists', () => {
    store.create(runWithId('0001'));
    expect(() => store.create(runWithId('0001'))).toThrow(/already exists/);
  });

  it('saves updates and leaves no temp files behind', () => {
    const run = runWithId('0001');
    store.create(run);
    store.save({ ...run, status: 'awaiting_human', current_gate: 'fix' });
    expect(store.load('0001')).toMatchObject({ status: 'awaiting_human', current_gate: 'fix' });
    expect(readdirSync(join(root, '0001')).some((f) => f.includes('.tmp-'))).toBe(false);
  });

  it('rejects saving an invalid run without touching the file on disk', () => {
    store.create(runWithId('0001'));
    expect(() => store.save({ ...runWithId('0001'), status: 'sleeping' as Run['status'] })).toThrow(/Invalid run\.json/);
    expect(store.load('0001').status).toBe('running');
  });

  it('a crash before rename leaves the previous run.json intact', () => {
    store.create(runWithId('0001'));
    // Simulates a process killed mid-write: the temp file is partial and never renamed.
    writeFileSync(join(root, '0001', `run.json.tmp-${process.pid}`), '{"run_id": "0001", "sta');
    expect(store.load('0001')).toEqual(runWithId('0001'));
  });

  it('appends events in order with increasing seq, across store instances', () => {
    store.create(runWithId('0001'));
    store.appendEvent('0001', 'gate.started', {}, 'plan');
    store.appendEvent('0001', 'cost.updated', { cost_usd: 0.31 }, 'plan');

    const reopened = new RunStore(root);
    reopened.appendEvent('0001', 'gate.completed', { status: 'succeeded' }, 'plan');

    const events = reopened.readEvents('0001');
    expect(events.map((e) => [e.seq, e.type])).toEqual([
      [1, 'run.created'],
      [2, 'gate.started'],
      [3, 'cost.updated'],
      [4, 'gate.completed'],
    ]);
  });

  it('ignores a partial last event line left by a crash', () => {
    store.create(runWithId('0001'));
    appendFileSync(join(root, '0001', 'events.jsonl'), '{"seq":2,"at":"2026-');
    expect(store.readEvents('0001')).toHaveLength(1);
  });

  it('treats a corrupt line in the middle as an error', () => {
    store.create(runWithId('0001'));
    appendFileSync(join(root, '0001', 'events.jsonl'), 'garbage\n');
    store.appendEvent('0001', 'gate.started', {}, 'plan');
    expect(() => new RunStore(root).readEvents('0001')).toThrow();
  });

  it('writes and reads artifacts', () => {
    store.create(runWithId('0001'));
    const path = store.writeArtifact('0001', 'plan.json', { summary: 'x' });
    expect(path).toBe(join(root, '0001', 'artifacts', 'plan.json'));
    expect(store.readArtifact('0001', 'plan.json')).toEqual({ summary: 'x' });
  });
});
