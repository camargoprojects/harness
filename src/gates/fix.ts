import {
  ExecuteOutputLlmSchema,
  ExecuteOutputSchema,
  ReviewSchema,
  VerifySchema,
  parseArtifact,
  toJsonSchema,
  type Review,
  type Verify,
} from '../config/schemas.js';
import type { GateContext, GateHandler } from '../maestro/engine.js';
import { commitAll } from '../maestro/workspace.js';
import { guidanceBlock } from './execute.js';
import { callClaude, callOutcome, failureReason, type GateDeps } from './llm.js';

export function fixPrompt(verify: Verify, review: Review | undefined, guidance?: string[]): string {
  const lines: string[] = [];
  if (!verify.all_green) {
    lines.push('The deterministic checks failed. Fix only these problems:');
    for (const check of verify.checks.filter((c) => c.status !== 'pass')) {
      lines.push(`- check "${check.id}" (${check.command}):`);
      for (const failure of check.failures) {
        lines.push(`  - ${failure.file ? `${failure.file}${failure.line ? `:${failure.line}` : ''}: ` : ''}${failure.message}`);
      }
    }
    if (verify.tests_modified.length) {
      lines.push('- Existing tests were modified, which is not allowed. Restore them exactly:', ...verify.tests_modified.map((p) => `  - ${p}`));
    }
    if (verify.project_modified?.length) {
      lines.push('- Files under .orchestrator/ (the project harness settings) were changed, which is not allowed. Restore them exactly:', ...verify.project_modified.map((p) => `  - ${p}`));
    }
  } else if (review) {
    lines.push('The independent review found problems. Fix only these:');
    for (const f of review.findings.filter((x) => x.severity === 'blocker' || x.severity === 'major')) {
      lines.push(`- ${f.id} [${f.severity}] ${f.file}:${f.lines[0]}-${f.lines[1]}: ${f.problem}`, `  Suggested fix: ${f.suggested_fix}`);
    }
    for (const c of review.criteria_coverage.filter((x) => x.status === 'not_covered')) {
      lines.push(`- Acceptance criterion ${c.id} is not demonstrably met (add the code or test that proves it).`);
    }
  }
  lines.push(...guidanceBlock(guidance), '', 'Run the relevant tests before reporting.');
  return lines.join('\n');
}

function failedVerifies(ctx: GateContext): number {
  let failed = 0;
  for (let i = 1; i <= (ctx.run.gates.verify?.attempts ?? 0); i++) {
    try {
      if (!parseArtifact(VerifySchema, ctx.store.readArtifact(ctx.run.run_id, `verify-${i}.json`), 'verify').all_green) failed++;
    } catch {
      // missing iteration
    }
  }
  return failed;
}

// M1-05: red checks are first fixed by the executor's own (cheap) model in its own session, where the
// prompt cache is warm; a second red verify escalates to the configured fix model. Review findings
// always go to the fix model.
export function fixModel(ctx: GateContext, verify: Verify): { model?: string; escalated: boolean } {
  if (verify.all_green) return { escalated: false };
  const executorModel = ctx.run.gates.execute?.model;
  if (failedVerifies(ctx) < 2 && executorModel) return { model: executorModel, escalated: false };
  return { escalated: true };
}

// Continues the executor's session so the fixer already knows the code (cheaper, cache hits).
export function fixGate(deps: GateDeps): GateHandler {
  return async (ctx) => {
    const { run, store } = ctx;
    const verify = parseArtifact(VerifySchema, store.readArtifact(run.run_id, 'verify.json'), 'verify.json');
    let review: Review | undefined;
    if (verify.all_green) review = parseArtifact(ReviewSchema, store.readArtifact(run.run_id, 'review.json'), 'review.json');

    const resume = run.gates.fix?.session_id ?? run.gates.execute?.session_id;
    const choice = fixModel(ctx, verify);
    const call = await callClaude(ctx, deps, {
      gate: 'fix',
      ...(choice.model ? { model: choice.model } : {}),
      prompt: fixPrompt(verify, review, run.guidance),
      jsonSchema: toJsonSchema(ExecuteOutputLlmSchema),
      ...(resume ? { resume } : {}),
    });
    const base = callOutcome(call);
    if (choice.escalated) {
      store.appendEvent(run.run_id, 'model.escalated', { model: call.model, reason: 'checks still red after a fix by the executor model' }, 'fix');
    }
    if (!call.result.ok) return { ...base, result: 'blocked', reason: failureReason('fix', call.result) };

    const output = ExecuteOutputSchema.safeParse(call.result.structuredOutput);
    if (!output.success) return { ...base, result: 'blocked', reason: 'Fixer returned an invalid report' };
    if (output.data.status === 'blocked') {
      return { ...base, result: 'blocked', reason: `Fix blocked: ${output.data.blocked_reason || output.data.summary}`, options: output.data.options };
    }

    const iteration = run.loop.fix_iterations + 1;
    const source = verify.all_green ? 'review findings' : 'failing checks';
    commitAll(run.worktree, `fix ${iteration}: address ${source}`, deps.gitAuthor);
    return { ...base, result: 'ok' };
  };
}
