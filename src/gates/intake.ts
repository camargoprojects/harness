import { existsSync } from 'node:fs';
import { ClassifyOutputSchema, RequestSchema, parseArtifact, toJsonSchema, type Request } from '../config/schemas.js';
import type { GateContext, GateHandler, GateOutcome } from '../maestro/engine.js';
import { createWorktree } from '../maestro/workspace.js';
import { runCommandIn } from './checks.js';
import { callClaude, callOutcome, type GateDeps } from './llm.js';
import { classifyRequest } from './mode.js';

const SETUP_TIMEOUT_MS = 15 * 60_000;

// Validates the request, prepares the isolated worktree (branch + flavor setup, e.g. npm ci) and decides the mode.
export function intakeGate(deps: GateDeps): GateHandler {
  return async (ctx) => {
    const { run, store } = ctx;
    const request = parseArtifact(RequestSchema, store.readArtifact(run.run_id, 'request.json'), 'request.json');

    if (!existsSync(run.worktree)) createWorktree(run.repo, run.worktree, run.branch, run.base);
    // Marked only after every command passed: a retry after a failed or interrupted setup runs it again,
    // instead of handing the executor a worktree without its dependencies.
    if (ctx.def.setup && !run.setup_done) {
      for (const argv of deps.flavor.setup) {
        const out = await runCommandIn(run.worktree, argv, SETUP_TIMEOUT_MS);
        if (out.exitCode !== 0) {
          const detail = (out.stderr || out.stdout).trim().split('\n').slice(-10).join('\n');
          throw new Error(`Setup command failed: ${argv.join(' ')}\n${detail}`);
        }
      }
      run.setup_done = true;
    }

    const { mode, reason, source, outcome } = await decideMode(ctx, deps, request);
    run.mode = mode;
    run.mode_reason = reason;
    store.appendEvent(run.run_id, 'mode.decided', { mode, reason, source }, 'intake');
    return { ...outcome, result: 'ok', artifacts: ['request.json'] };
  };
}

async function decideMode(ctx: GateContext, deps: GateDeps, request: Request) {
  const none: Partial<GateOutcome> = {};
  if (request.mode) return { mode: request.mode, reason: 'set with --mode', source: 'override', outcome: none };
  // The mode only sizes planning and review; without a plan gate (review-only) the review must never be skipped.
  if (!ctx.pipeline.gates.plan) return { mode: 'standard' as const, reason: 'pipeline without a plan gate', source: 'pipeline', outcome: none };

  const rules = classifyRequest(request.prompt, request.acceptance);
  if (rules.mode !== 'ambiguous') return { mode: rules.mode, reason: rules.reason, source: 'rules', outcome: none };

  const call = await callClaude(ctx, deps, {
    gate: 'intake',
    prompt: classifierPrompt(request),
    jsonSchema: toJsonSchema(ClassifyOutputSchema),
  });
  const outcome = callOutcome(call);
  const parsed = ClassifyOutputSchema.safeParse(call.result.structuredOutput);
  if (!call.result.ok || !parsed.success) {
    return { mode: 'standard' as const, reason: `${rules.reason}; classifier failed, standard is the safe default`, source: 'fallback', outcome };
  }
  return { mode: parsed.data.mode, reason: `${rules.reason}; classifier: ${parsed.data.reason}`, source: 'classifier', outcome };
}

export function classifierPrompt(request: Pick<Request, 'prompt' | 'acceptance'>): string {
  const lines = ['Classify this change request.', '', '## Request', request.prompt];
  if (request.acceptance.length) lines.push('', '## Acceptance criteria', ...request.acceptance.map((a) => `- ${a}`));
  return lines.join('\n');
}
