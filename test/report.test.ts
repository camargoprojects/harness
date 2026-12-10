import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addBaseline, report, type Env } from '../src/cli/commands.js';
import { ConfigSchema } from '../src/config/config.js';
import type { Run } from '../src/config/schemas.js';
import { RunStore } from '../src/maestro/run-store.js';

describe('orc report', () => {
  let home: string;
  let env: Env;
  let n = 0;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'orc-report-'));
    n = 0;
    env = {
      home,
      harnessRoot: home,
      config: ConfigSchema.parse({}),
      store: new RunStore(join(home, 'runs')),
      claude: () => Promise.reject(new Error('no Claude in this test')),
      print: () => {},
      now: () => new Date('2026-12-10T12:00:00Z'),
    };
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  function addRun(mode: Run['mode'], spent: number, extra: Partial<Run> = {}): void {
    const id = String(++n).padStart(4, '0');
    const at = '2026-12-10T12:00:00.000Z';
    env.store.create({
      run_id: id,
      intent: 'feature',
      pipeline: 'feature@1',
      flavor: 'node@0.1.0',
      mode,
      repo: '/r',
      base: 'main',
      branch: `orc/${id}`,
      worktree: `/w/${id}`,
      status: 'succeeded',
      current_gate: null,
      gates: { execute: { status: 'succeeded', attempts: 1, cost_usd: spent, artifacts: [], tokens: { input: 100, output: 10, cache_read: 0, cache_creation: 0 } } },
      loop: { fix_iterations: 0, max: 2, fingerprints: [] },
      budget: { limit_usd: 2, spent_usd: spent },
      approvals: [],
      created_at: at,
      updated_at: at,
      ...extra,
    });
  }

  it('says there is no data yet', () => {
    expect(report(env)).toContain('Sem dados ainda');
  });

  it('groups finished feature runs by mode and checks the quick < 30% goal', () => {
    addRun('quick', 0.1);
    addRun('quick', 0.2);
    addRun('quick', 5, { status: 'failed' });
    addRun('standard', 0.6);
    addRun('standard', 0.4, { pipeline: 'review-only@1' });
    const text = report(env);
    expect(text).toContain('quick | 2/3 | 0.150 | 110 | 25%');
    expect(text).toContain('standard | 1/1 | 0.600 | 110 | 100%');
    expect(text).toContain('full | 0/0 | - | - | -');
    expect(text).toContain('Meta do M1 (quick < 30% do standard): 25% atingida');
  });

  it('keeps the per-task baseline table above the mode table', () => {
    addBaseline(env, { task: 'health', cost_usd: 1, tokens: 1000 });
    addRun('standard', 0.5, { task: 'health' });
    const text = report(env);
    expect(text.indexOf('Tarefa | baseline')).toBeLessThan(text.indexOf('Modo | runs ok'));
    expect(text).toContain('health | 1.000 | 1000 | 1/1 | 0.500 | 110');
    expect(text).not.toContain('Meta do M1');
  });
});
