import { MAX_ESCALATION_OPTIONS, type EscalationOption, type GateId, type Run, type Tokens } from '../config/schemas.js';
import { gateDef, type GateDef, type Pipeline } from './pipeline.js';
import type { RunStore } from './run-store.js';

export type GateResult = 'ok' | 'pass' | 'fail';

interface OutcomeBase {
  cost_usd?: number;
  tokens?: Tokens;
  context_tokens?: number;
  advisor?: { model: string; calls: number; cost_usd: number };
  session_id?: string;
  model?: string;
  artifacts?: string[];
}

export type GateOutcome =
  | (OutcomeBase & { result: GateResult; skipped?: boolean })
  // The gate cannot continue without a human decision (e.g. the plan does not fit the code).
  // not_a_change: there is nothing to change in the repository, so retrying as is does not help.
  | (OutcomeBase & { result: 'blocked'; reason: string; options?: EscalationOption[]; kind?: 'not_a_change' });

export interface GateContext {
  run: Run;
  gate: GateId;
  def: GateDef;
  pipeline: Pipeline;
  store: RunStore;
}

export type GateHandler = (ctx: GateContext) => Promise<GateOutcome>;

// Checked before entering the next gate; a returned string escalates the run with that reason.
export type Guard = (run: Run, next: GateId, pipeline: Pipeline) => string | null;

export interface MaestroDeps {
  store: RunStore;
  pipeline: Pipeline;
  handlers: Partial<Record<GateId, GateHandler>>;
  guards?: Guard[];
  now?: () => Date;
}

const ACTIVE: Run['status'][] = ['queued', 'running'];

export class Maestro {
  private readonly now: () => Date;

  constructor(private readonly deps: MaestroDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  // Runs gates until the run finishes, fails, or pauses. Paused or finished runs are returned as is.
  async run(runId: string): Promise<Run> {
    const { store } = this.deps;
    let run = store.load(runId);
    if (!ACTIVE.includes(run.status)) return run;
    if (run.current_gate === null) run.current_gate = this.deps.pipeline.start;
    run.status = 'running';

    while (run.status === 'running') {
      run = await this.step(run);
    }
    return run;
  }

  private save(run: Run): void {
    run.updated_at = this.now().toISOString();
    this.deps.store.save(run);
  }

  private async step(run: Run): Promise<Run> {
    const { store, pipeline } = this.deps;
    const gate = run.current_gate!;
    const def = gateDef(pipeline, gate);
    const handler = this.deps.handlers[gate];
    if (!handler) return this.fail(run, gate, `No handler registered for gate "${gate}"`);

    const previous = run.gates[gate];
    run.gates[gate] = {
      status: 'running',
      attempts: (previous?.attempts ?? 0) + 1,
      cost_usd: previous?.cost_usd ?? 0,
      ...(previous?.tokens ? { tokens: previous.tokens } : {}),
      artifacts: previous?.artifacts ?? [],
      ...(previous?.session_id ? { session_id: previous.session_id } : {}),
      started_at: this.now().toISOString(),
    };
    this.save(run);
    store.appendEvent(run.run_id, 'gate.started', { attempt: run.gates[gate].attempts }, gate);

    let outcome: GateOutcome;
    try {
      outcome = await handler({ run, gate, def, pipeline, store });
    } catch (error) {
      return this.fail(run, gate, error instanceof Error ? error.message : String(error));
    }

    const state = run.gates[gate]!;
    const cost = outcome.cost_usd ?? 0;
    state.cost_usd += cost;
    run.budget.spent_usd += cost;
    if (outcome.tokens) state.tokens = addTokens(state.tokens, outcome.tokens);
    if (outcome.session_id) state.session_id = outcome.session_id;
    if (outcome.context_tokens !== undefined) state.context_tokens = outcome.context_tokens;
    if (outcome.advisor) {
      state.advisor = {
        model: outcome.advisor.model,
        calls: (state.advisor?.calls ?? 0) + outcome.advisor.calls,
        cost_usd: (state.advisor?.cost_usd ?? 0) + outcome.advisor.cost_usd,
      };
    }
    if (outcome.model) state.model = outcome.model;
    if (outcome.artifacts) state.artifacts = [...new Set([...state.artifacts, ...outcome.artifacts])];
    state.ended_at = this.now().toISOString();
    if (cost > 0) {
      store.appendEvent(run.run_id, 'cost.updated', { gate_cost_usd: state.cost_usd, run_cost_usd: run.budget.spent_usd }, gate);
    }

    if (outcome.result === 'blocked') {
      state.status = 'failed';
      state.error = outcome.reason;
      return this.pause(run, 'awaiting_human', outcome.kind ?? 'blocked', outcome.reason, gate, outcome.options);
    }

    state.status = outcome.skipped ? 'skipped' : 'succeeded';
    state.result = outcome.result;
    store.appendEvent(run.run_id, 'gate.completed', { status: state.status, result: outcome.result }, gate);
    if (gate === 'fix') run.loop.fix_iterations += 1;

    const edges = pipeline.transitions[gate];
    if (!edges) {
      run.status = 'succeeded';
      run.current_gate = null;
      this.save(run);
      return run;
    }

    const next = edges[outcome.result];
    if (!next) return this.fail(run, gate, `Pipeline has no "${outcome.result}" transition from "${gate}"`);

    for (const guard of this.deps.guards ?? []) {
      const reason = guard(run, next, pipeline);
      if (reason) return this.pause(run, 'awaiting_human', 'escalation', reason, next);
    }

    if (def.approval_modes.includes(run.mode)) {
      return this.pause(run, 'awaiting_approval', 'approval', `Approve the output of "${gate}" to continue`, next);
    }

    run.current_gate = next;
    this.save(run);
    return run;
  }

  private pause(
    run: Run,
    status: 'awaiting_approval' | 'awaiting_human',
    kind: NonNullable<Run['pause']>['kind'],
    reason: string,
    resumeAt: GateId,
    options: EscalationOption[] = [],
  ): Run {
    const offered = options.slice(0, MAX_ESCALATION_OPTIONS);
    run.status = status;
    run.pause = { kind, reason, ...(offered.length ? { options: offered } : {}) };
    run.current_gate = resumeAt;
    this.save(run);
    const type = kind === 'approval' ? 'approval.requested' : 'escalation.raised';
    this.deps.store.appendEvent(run.run_id, type, { reason, resume_at: resumeAt, ...(offered.length ? { options: offered } : {}) }, resumeAt);
    return run;
  }

  private fail(run: Run, gate: GateId, message: string): Run {
    const state = run.gates[gate];
    if (state) {
      state.status = 'failed';
      state.error = message;
      state.ended_at = this.now().toISOString();
    }
    run.status = 'failed';
    run.error = message;
    this.save(run);
    this.deps.store.appendEvent(run.run_id, 'gate.completed', { status: 'failed', error: message }, gate);
    return run;
  }
}

export function addTokens(a: Tokens | undefined, b: Tokens): Tokens {
  return {
    input: (a?.input ?? 0) + b.input,
    output: (a?.output ?? 0) + b.output,
    cache_read: (a?.cache_read ?? 0) + b.cache_read,
    cache_creation: (a?.cache_creation ?? 0) + b.cache_creation,
  };
}

// Clears a pause so the next Maestro.run() continues from current_gate.
export function releasePause(run: Run): Run {
  const released: Run = { ...run, status: 'running' };
  delete released.pause;
  return released;
}
