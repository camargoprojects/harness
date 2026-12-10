import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { GateId, Run } from '../src/config/schemas.js';
import { Maestro, releasePause, type GateHandler, type GateOutcome } from '../src/maestro/engine.js';
import { loadPipeline, parsePipeline } from '../src/maestro/pipeline.js';
import { RunStore } from '../src/maestro/run-store.js';

const pipeline = loadPipeline(new URL('../pipelines/feature.yaml', import.meta.url).pathname);

function newRun(runId: string, mode: Run['mode'] = 'standard'): Run {
  return {
    run_id: runId,
    intent: 'feature',
    pipeline: 'feature@1',
    flavor: 'node@0.1.0',
    mode,
    repo: '/repo',
    base: 'main',
    branch: `orc/${runId}-x`,
    worktree: `/worktrees/${runId}`,
    status: 'queued',
    current_gate: 'intake',
    gates: {},
    loop: { fix_iterations: 0, max: 2, fingerprints: [] },
    budget: { limit_usd: 2, spent_usd: 0 },
    approvals: [],
    created_at: '2026-12-10T10:00:00Z',
    updated_at: '2026-12-10T10:00:00Z',
  };
}

// Handlers that return scripted outcomes per gate, one per call; defaults to the happy path.
function scripted(script: Partial<Record<GateId, GateOutcome[]>>, calls: GateId[] = []) {
  const handlers: Partial<Record<GateId, GateHandler>> = {};
  const happy: Record<GateId, GateOutcome> = {
    intake: { result: 'ok' },
    plan: { result: 'ok', cost_usd: 0.3, session_id: 'sess-plan' },
    execute: { result: 'ok', cost_usd: 0.05, session_id: 'sess-exec' },
    verify: { result: 'pass' },
    review: { result: 'pass', cost_usd: 0.15 },
    fix: { result: 'ok', cost_usd: 0.1 },
    deliver: { result: 'ok' },
    retro: { result: 'ok', skipped: true },
  };
  for (const gate of Object.keys(happy) as GateId[]) {
    const queue = [...(script[gate] ?? [])];
    handlers[gate] = async () => {
      calls.push(gate);
      return queue.shift() ?? happy[gate];
    };
  }
  return handlers;
}

describe('pipeline loading', () => {
  it('rejects a transition to an undeclared gate', () => {
    const yaml = 'id: x\nversion: 1\nstart: plan\ngates:\n  plan: { kind: llm }\ntransitions:\n  plan: { ok: deliver }\n';
    expect(() => parsePipeline(yaml)).toThrow(/target gate "deliver" is not declared/);
  });

  it('rejects an undeclared start gate', () => {
    const yaml = 'id: x\nversion: 1\nstart: intake\ngates:\n  plan: { kind: llm }\ntransitions: {}\n';
    expect(() => parsePipeline(yaml)).toThrow(/start gate "intake" is not declared/);
  });
});

describe('Maestro', () => {
  let root: string;
  let store: RunStore;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'orc-engine-'));
    store = new RunStore(root);
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('runs the happy path to the end and sums the cost', async () => {
    store.create(newRun('0001'));
    const calls: GateId[] = [];
    const run = await new Maestro({ store, pipeline, handlers: scripted({}, calls) }).run('0001');

    expect(calls).toEqual(['intake', 'plan', 'execute', 'verify', 'review', 'deliver', 'retro']);
    expect(run.status).toBe('succeeded');
    expect(run.current_gate).toBeNull();
    expect(run.budget.spent_usd).toBeCloseTo(0.5);
    expect(run.gates.plan).toMatchObject({ status: 'succeeded', result: 'ok', session_id: 'sess-plan' });
    expect(run.gates.retro?.status).toBe('skipped');
    expect(store.load('0001').status).toBe('succeeded');
  });

  it('loops verify fail -> fix -> verify and counts fix iterations', async () => {
    store.create(newRun('0001'));
    const calls: GateId[] = [];
    const run = await new Maestro({
      store,
      pipeline,
      handlers: scripted({ verify: [{ result: 'fail' }, { result: 'pass' }] }, calls),
    }).run('0001');

    expect(calls).toEqual(['intake', 'plan', 'execute', 'verify', 'fix', 'verify', 'review', 'deliver', 'retro']);
    expect(run.loop.fix_iterations).toBe(1);
    expect(run.gates.verify?.attempts).toBe(2);
  });

  it('escalates when a guard trips and resumes at the guarded gate', async () => {
    store.create(newRun('0001'));
    const neverFix = (_run: Run, next: GateId) => (next === 'fix' ? 'fix limit reached' : null);
    const handlers = scripted({ review: [{ result: 'fail' }] });
    const maestro = new Maestro({ store, pipeline, handlers, guards: [neverFix] });

    const paused = await maestro.run('0001');
    expect(paused).toMatchObject({
      status: 'awaiting_human',
      current_gate: 'fix',
      pause: { kind: 'escalation', reason: 'fix limit reached' },
    });
    expect(store.readEvents('0001').at(-1)).toMatchObject({ type: 'escalation.raised', gate: 'fix' });

    // A paused run does not move until released.
    expect((await maestro.run('0001')).status).toBe('awaiting_human');

    store.save(releasePause(store.load('0001')));
    const resumed = await new Maestro({ store, pipeline, handlers }).run('0001');
    expect(resumed.status).toBe('succeeded');
    expect(resumed.pause).toBeUndefined();
  });

  it('pauses for approval after plan in full mode', async () => {
    store.create(newRun('0001', 'full'));
    const run = await new Maestro({ store, pipeline, handlers: scripted({}) }).run('0001');
    expect(run).toMatchObject({ status: 'awaiting_approval', current_gate: 'execute', pause: { kind: 'approval' } });
  });

  it('does not ask for approval in standard mode', async () => {
    store.create(newRun('0001', 'standard'));
    const run = await new Maestro({ store, pipeline, handlers: scripted({}) }).run('0001');
    expect(run.status).toBe('succeeded');
  });

  it('pauses on a blocked gate and retries the same gate on resume', async () => {
    store.create(newRun('0001'));
    const calls: GateId[] = [];
    const handlers = scripted({ execute: [{ result: 'blocked', reason: 'db.ping() does not exist' }] }, calls);
    const blocked = await new Maestro({ store, pipeline, handlers }).run('0001');
    expect(blocked).toMatchObject({ status: 'awaiting_human', current_gate: 'execute', pause: { kind: 'blocked' } });

    store.save(releasePause(store.load('0001')));
    const done = await new Maestro({ store, pipeline, handlers }).run('0001');
    expect(done.status).toBe('succeeded');
    expect(calls.filter((g) => g === 'execute')).toHaveLength(2);
  });

  it('fails the run when a handler throws', async () => {
    store.create(newRun('0001'));
    const handlers = scripted({});
    handlers.verify = async () => {
      throw new Error('npm not found');
    };
    const run = await new Maestro({ store, pipeline, handlers }).run('0001');
    expect(run).toMatchObject({ status: 'failed', error: 'npm not found', current_gate: 'verify' });
    expect(run.gates.verify).toMatchObject({ status: 'failed', error: 'npm not found' });
  });

  it('fails the run when a gate has no handler', async () => {
    store.create(newRun('0001'));
    const handlers = scripted({});
    delete handlers.review;
    const run = await new Maestro({ store, pipeline, handlers }).run('0001');
    expect(run).toMatchObject({ status: 'failed', current_gate: 'review' });
  });

  it('resumes after a crash by re-running the gate that was in progress', async () => {
    store.create(newRun('0001'));
    // Simulates a process that died while "execute" was running.
    const crashed = store.load('0001');
    crashed.status = 'running';
    crashed.current_gate = 'execute';
    crashed.gates = {
      intake: { status: 'succeeded', result: 'ok', attempts: 1, cost_usd: 0, artifacts: [] },
      plan: { status: 'succeeded', result: 'ok', attempts: 1, cost_usd: 0.3, artifacts: [] },
      execute: { status: 'running', attempts: 1, cost_usd: 0, artifacts: [] },
    };
    store.save(crashed);

    const calls: GateId[] = [];
    const run = await new Maestro({ store, pipeline, handlers: scripted({}, calls) }).run('0001');
    expect(calls[0]).toBe('execute');
    expect(run.gates.execute?.attempts).toBe(2);
    expect(run.status).toBe('succeeded');
  });

  it('records the event trail', async () => {
    store.create(newRun('0001'));
    await new Maestro({ store, pipeline, handlers: scripted({}) }).run('0001');
    const lines = readFileSync(join(root, '0001', 'events.jsonl'), 'utf8').trim().split('\n');
    const types = lines.map((l) => (JSON.parse(l) as { type: string }).type);
    expect(types[0]).toBe('run.created');
    expect(types.filter((t) => t === 'gate.started')).toHaveLength(7);
    expect(types.filter((t) => t === 'gate.completed')).toHaveLength(7);
  });
});

// Recorded from a real `orc run` on evals/fixtures/node-api (claude 2.1.148). Paths were sanitized.
describe('replay of a recorded run', () => {
  type Recorded = { type: string; gate?: GateId; data: Record<string, unknown> };
  const recorded = readFileSync(new URL('./fixtures/replay/node-api-health.events.jsonl', import.meta.url), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Recorded);
  const flow = (events: Recorded[]) =>
    events
      .filter((e) => e.type === 'gate.started' || e.type === 'gate.completed')
      .map((e) => `${e.type} ${e.gate} ${String(e.data.result ?? '')}`);

  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'orc-replay-'));
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('reproduces the recorded gate sequence and cost without calling Claude', async () => {
    const script: Partial<Record<GateId, GateOutcome[]>> = {};
    let cost = 0;
    for (const event of recorded) {
      if (event.type === 'cost.updated') cost = event.data.gate_cost_usd as number;
      if (event.type !== 'gate.completed' || !event.gate) continue;
      const outcome = {
        result: event.data.result as 'ok' | 'pass' | 'fail',
        ...(event.data.status === 'skipped' ? { skipped: true } : {}),
        ...(cost ? { cost_usd: cost } : {}),
      };
      (script[event.gate] ??= []).push(outcome);
      cost = 0;
    }

    const store = new RunStore(root);
    store.create({ ...newRun('0005'), budget: { limit_usd: 1, spent_usd: 0 } });
    const run = await new Maestro({ store, pipeline, handlers: scripted(script) }).run('0005');

    expect(run.status).toBe('succeeded');
    expect(flow(store.readEvents('0005') as Recorded[])).toEqual(flow(recorded));
    const recordedTotal = recorded.filter((e) => e.type === 'cost.updated').at(-1)?.data.run_cost_usd as number;
    expect(run.budget.spent_usd).toBeCloseTo(recordedTotal, 9);
  });
});
