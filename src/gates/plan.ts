import { existsSync } from 'node:fs';
import { isAbsolute, join, matchesGlob, normalize } from 'node:path';
import {
  PlanOutputSchema,
  RequestSchema,
  SubtaskSchema,
  parseArtifact,
  toJsonSchema,
  type PlanOutput,
  type Subtask,
} from '../config/schemas.js';
import type { GateContext, GateHandler } from '../maestro/engine.js';
import { callClaude, callOutcome, failureReason, usageTokens, type GateDeps, type LlmCall } from './llm.js';

function stripRange(path: string): string {
  return path.replace(/:\d+(-\d+)?$/, '');
}

function isInside(path: string): boolean {
  const clean = normalize(path);
  return !isAbsolute(clean) && !clean.startsWith('..');
}

// Deterministic checks the schema cannot express: paths exist and stay inside the repo, no contradictions.
export function validatePlan(plan: PlanOutput, worktree: string): string[] {
  const problems: string[] = [];
  for (const subtask of plan.subtasks) {
    for (const ref of subtask.context_files) {
      const path = stripRange(ref);
      if (!isInside(path)) problems.push(`${subtask.id}: context file outside the repository: ${ref}`);
      else if (!existsSync(join(worktree, path))) problems.push(`${subtask.id}: context file does not exist: ${ref}`);
    }
    for (const path of subtask.files_to_change) {
      if (!isInside(path)) problems.push(`${subtask.id}: file outside the repository: ${path}`);
      const blocked = subtask.do_not_touch.find((glob) => matchesGlob(path, glob));
      if (blocked) problems.push(`${subtask.id}: ${path} is both in files_to_change and do_not_touch (${blocked})`);
    }
  }
  return problems;
}

export function planPrompt(request: { prompt: string; acceptance: string[] }, flavorId: string, lean = false): string {
  const lines = [
    `Plan the following change in this repository (stack: ${flavorId}).`,
    '',
    '## Request',
    request.prompt,
  ];
  if (request.acceptance.length) {
    lines.push('', '## Acceptance criteria given by the user (include all of them)', ...request.acceptance.map((a) => `- ${a}`));
  }
  if (lean) {
    lines.push(
      '',
      '## Depth',
      'This is a small change (mode quick). Keep the plan lean: one subtask unless the change clearly needs more, and read only the files you must.',
    );
  }
  return lines.join('\n');
}

export function planGate(deps: GateDeps): GateHandler {
  return async (ctx) => {
    const { run, store } = ctx;
    const request = parseArtifact(RequestSchema, store.readArtifact(run.run_id, 'request.json'), 'request.json');
    const jsonSchema = toJsonSchema(PlanOutputSchema);

    const quick = run.mode === 'quick';
    let call = await callClaude(ctx, deps, {
      gate: 'plan',
      prompt: planPrompt(request, deps.flavor.id, quick),
      jsonSchema,
      ...(quick ? { effort: 'low' as const } : {}),
    });
    if (!call.result.ok) return { ...callOutcome(call), result: 'blocked', reason: failureReason('plan', call.result) };

    let problems = problemsOf(call.result.structuredOutput, run.worktree);
    if (problems.length) {
      const first = call;
      // One correction round in the same session, then a human decides.
      call = await callClaude(ctx, deps, {
        gate: 'plan',
        prompt: `Your plan has problems. Fix them and call the StructuredOutput tool (it is available in this session) with the full corrected plan:\n${problems.map((p) => `- ${p}`).join('\n')}`,
        jsonSchema,
        gateSpentUsd: first.result.costUsd,
        ...(first.result.sessionId ? { resume: first.result.sessionId } : {}),
      });
      const outcome = callOutcome(call, first.result.costUsd, usageTokens(first.result.usage));
      if (!call.result.ok) return { ...outcome, result: 'blocked', reason: failureReason('plan', call.result) };
      problems = problemsOf(call.result.structuredOutput, run.worktree);
      if (problems.length) {
        return { ...outcome, result: 'blocked', reason: `Plan still invalid after one correction:\n${problems.join('\n')}` };
      }
      store.writeArtifact(run.run_id, 'plan.json', call.result.structuredOutput);
      store.appendEvent(run.run_id, 'artifact.written', { name: 'plan.json' }, 'plan');
      return { ...outcome, result: 'ok', artifacts: ['plan.json'] };
    }

    store.writeArtifact(run.run_id, 'plan.json', call.result.structuredOutput);
    store.appendEvent(run.run_id, 'artifact.written', { name: 'plan.json' }, 'plan');
    return { ...callOutcome(call), result: 'ok', artifacts: ['plan.json'] };
  };
}

function problemsOf(output: unknown, worktree: string): string[] {
  if (output === undefined) {
    return ['You answered in text instead of calling the StructuredOutput tool.'];
  }
  const parsed = PlanOutputSchema.safeParse(output);
  if (!parsed.success) return parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
  return validatePlan(parsed.data, worktree);
}

export function replanPrompt(plan: PlanOutput, subtask: Subtask, reason: string): string {
  return [
    `The executor could not do subtask ${subtask.id} of your plan and reported:`,
    reason,
    '',
    'Read the code it refers to and rewrite only this subtask so it fits the code.',
    `Keep the id ${subtask.id} and keep it within the plan's acceptance criteria:`,
    ...plan.acceptance_criteria.map((c) => `- ${c.id}: ${c.text}`),
    '',
    '## Subtask as planned',
    '```json',
    JSON.stringify(subtask, null, 2),
    '```',
    '',
    'Return the corrected subtask by calling the StructuredOutput tool.',
  ].join('\n');
}

export interface Replan {
  subtask?: Subtask;
  problem?: string;
  call: LlmCall;
}

// M1-05: the planner rewrites one blocked subtask, in its own session, with the same checks as a full plan.
export async function replanSubtask(
  ctx: GateContext,
  deps: GateDeps,
  plan: PlanOutput,
  subtask: Subtask,
  reason: string,
  pendingRunUsd: number,
): Promise<Replan> {
  const resume = ctx.run.gates.plan?.session_id;
  const call = await callClaude(ctx, deps, {
    gate: 'plan',
    prompt: replanPrompt(plan, subtask, reason),
    jsonSchema: toJsonSchema(SubtaskSchema),
    pendingRunUsd,
    ...(resume ? { resume } : {}),
  });
  if (!call.result.ok) return { call, problem: failureReason('plan', call.result) };
  const parsed = SubtaskSchema.safeParse(call.result.structuredOutput);
  if (!parsed.success) return { call, problem: 'the planner returned an invalid subtask' };
  if (parsed.data.id !== subtask.id) return { call, problem: `the planner changed the subtask id to ${parsed.data.id}` };
  const problems = validatePlan({ ...plan, subtasks: [parsed.data] }, ctx.run.worktree);
  if (problems.length) return { call, problem: problems.join('; ') };
  return { call, subtask: parsed.data };
}
