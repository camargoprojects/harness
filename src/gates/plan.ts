import { existsSync } from 'node:fs';
import { isAbsolute, join, matchesGlob, normalize } from 'node:path';
import {
  PlanOutputLlmSchema,
  PlanOutputSchema,
  RequestSchema,
  SubtaskSchema,
  parseArtifact,
  toJsonSchema,
  type PlanOutput,
  type Subtask,
} from '../config/schemas.js';
import type { GateContext, GateHandler } from '../maestro/engine.js';
import { projectCommandsBlock } from './checks.js';
import { callClaude, callOutcome, failureReason, usageTokens, type GateDeps, type LlmCall } from './llm.js';

function stripRange(path: string): string {
  return path.replace(/:\d+(-\d+)?$/, '');
}

function isInside(path: string): boolean {
  const clean = normalize(path);
  return !isAbsolute(clean) && !clean.startsWith('..');
}

// True when a Claude Code permission rule such as `Bash(npx vitest *)` allows this exact command.
function bashRuleAllows(rule: string, command: string): boolean {
  const match = /^Bash\((.+)\)$/.exec(rule);
  if (!match) return false;
  const pattern = match[1]!;
  if (!pattern.endsWith(' *')) return command === pattern;
  const prefix = pattern.slice(0, -2);
  return command === prefix || command.startsWith(`${prefix} `);
}

// The executor runs verify_cmd under the flavor allowlist; a command it cannot run blocks the subtask
// (eval M2-11: denied pipes and `; echo` made Claude Code turn the shell off for the session).
export function verifyCmdProblem(command: string, allow: string[]): string | null {
  if (/[|;<>&$`\n]/.test(command.replace(/&&/g, ' '))) {
    return 'uses shell operators (only && between commands is allowed: no pipes, ;, redirects or $)';
  }
  const denied = command
    .split('&&')
    .map((part) => part.trim())
    .filter((part) => !allow.some((rule) => bashRuleAllows(rule, part)));
  return denied.length ? `is not allowed for the executor: ${denied.join(', ')} (allowed: ${allow.join(', ')})` : null;
}

// Deterministic checks the schema cannot express: paths exist and stay inside the repo, no contradictions,
// and, given the flavor allowlist, every verify_cmd is something the executor may run.
export function validatePlan(plan: PlanOutput, worktree: string, allow?: string[]): string[] {
  const problems: string[] = [];
  for (const subtask of plan.subtasks) {
    // A flavor that grants no shell commands has nothing to check the command against.
    const shell = allow?.some((rule) => rule.startsWith('Bash(')) ? allow : undefined;
    const commandProblem = shell ? verifyCmdProblem(subtask.verify_cmd, shell) : null;
    if (commandProblem) problems.push(`${subtask.id}: verify_cmd "${subtask.verify_cmd}" ${commandProblem}`);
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

export function planPrompt(
  request: { prompt: string; acceptance: string[] },
  flavorId: string,
  lean = false,
  allow: string[] = [],
  project: string[] = [],
): string {
  const lines = [
    `Plan the following change in this repository (stack: ${flavorId}).`,
    '',
    '## Request',
    request.prompt,
  ];
  if (request.acceptance.length) {
    lines.push('', '## Acceptance criteria given by the user (include all of them)', ...request.acceptance.map((a) => `- ${a}`));
  }
  const commands = allow.filter((rule) => rule.startsWith('Bash(')).map((rule) => rule.slice(5, -1));
  if (commands.length) {
    lines.push('', '## Commands the executor may run (verify_cmd must use only these)', ...commands.map((c) => `- \`${c}\``));
  }
  lines.push(...project);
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
    const jsonSchema = toJsonSchema(PlanOutputLlmSchema);

    const quick = run.mode === 'quick';
    let call = await callClaude(ctx, deps, {
      gate: 'plan',
      prompt: planPrompt(request, deps.flavor.id, quick, deps.flavor.permissions.allow, projectCommandsBlock(deps.flavor)),
      jsonSchema,
      ...(quick ? { effort: 'low' as const } : {}),
    });
    if (!call.result.ok) return { ...callOutcome(call), result: 'blocked', reason: failureReason('plan', call.result) };

    const reason = notAChange(call.result.structuredOutput);
    if (reason) return { ...callOutcome(call), result: 'blocked', kind: 'not_a_change', reason };

    let problems = problemsOf(call.result.structuredOutput, run.worktree, deps.flavor.permissions.allow);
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
      const late = notAChange(call.result.structuredOutput);
      if (late) return { ...outcome, result: 'blocked', kind: 'not_a_change', reason: late };
      problems = problemsOf(call.result.structuredOutput, run.worktree, deps.flavor.permissions.allow);
      if (problems.length) {
        return { ...outcome, result: 'blocked', reason: `Plan still invalid after one correction:\n${problems.join('\n')}` };
      }
      store.writeArtifact(run.run_id, 'plan.json', PlanOutputSchema.parse(call.result.structuredOutput));
      store.appendEvent(run.run_id, 'artifact.written', { name: 'plan.json' }, 'plan');
      return { ...outcome, result: 'ok', artifacts: ['plan.json'] };
    }

    store.writeArtifact(run.run_id, 'plan.json', PlanOutputSchema.parse(call.result.structuredOutput));
    store.appendEvent(run.run_id, 'artifact.written', { name: 'plan.json' }, 'plan');
    return { ...callOutcome(call), result: 'ok', artifacts: ['plan.json'] };
  };
}

// The planner's reason when the request asks for nothing to change here; null for a plan. A plan that also carries
// a reason is still a plan: the subtasks are what counts.
function notAChange(output: unknown): string | null {
  const answer = output as { not_a_change?: unknown; subtasks?: unknown } | undefined;
  const reason = typeof answer?.not_a_change === 'string' ? answer.not_a_change.trim() : '';
  return reason && !(Array.isArray(answer?.subtasks) && answer.subtasks.length) ? reason : null;
}

function problemsOf(output: unknown, worktree: string, allow: string[]): string[] {
  if (output === undefined) {
    return ['You answered in text instead of calling the StructuredOutput tool.'];
  }
  const parsed = PlanOutputSchema.safeParse(output);
  if (!parsed.success) return parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
  return validatePlan(parsed.data, worktree, allow);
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
  const problems = validatePlan({ ...plan, subtasks: [parsed.data] }, ctx.run.worktree, deps.flavor.permissions.allow);
  if (problems.length) return { call, problem: problems.join('; ') };
  return { call, subtask: parsed.data };
}
