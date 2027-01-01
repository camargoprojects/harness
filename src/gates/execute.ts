import { ExecuteOutputLlmSchema, ExecuteOutputSchema, PlanOutputSchema, parseArtifact, toJsonSchema, type PlanOutput, type Subtask } from '../config/schemas.js';
import type { GateContext, GateHandler, GateOutcome } from '../maestro/engine.js';
import { commitAll } from '../maestro/workspace.js';
import { projectCommandsBlock } from './checks.js';
import { addAdvisor, callClaude, failureReason, usageTokens, type AdvisorUse, type GateDeps } from './llm.js';
import { replanSubtask } from './plan.js';
import { addTokens } from '../maestro/engine.js';
import type { Tokens } from '../config/schemas.js';

interface Progress {
  subtasks: Record<string, { status: 'done'; sha: string | null; summary: string }>;
  session_id?: string;
  // Subtasks the planner already rewrote once after a block; a second block goes to the human.
  replanned?: string[];
}

const PROGRESS = 'execute-progress.json';

export function guidanceBlock(guidance: string[] | undefined): string[] {
  if (!guidance?.length) return [];
  return ['', '## Guidance from the human reviewer (follow it)', ...guidance.map((g) => `- ${g}`)];
}

export function subtaskPrompt(plan: PlanOutput, subtask: Subtask, guidance?: string[], project: string[] = []): string {
  return [
    `Implement subtask ${subtask.id} of this plan.`,
    '',
    `Plan summary: ${plan.summary}`,
    '',
    'Acceptance criteria of the whole change:',
    ...plan.acceptance_criteria.map((c) => `- ${c.id}: ${c.text}`),
    '',
    '## Your subtask',
    '```json',
    JSON.stringify(subtask, null, 2),
    '```',
    ...project,
    ...guidanceBlock(guidance),
  ].join('\n');
}

function readProgress(ctx: GateContext): Progress {
  try {
    return ctx.store.readArtifact(ctx.run.run_id, PROGRESS) as Progress;
  } catch {
    return { subtasks: {} };
  }
}

// The title is the first sentence; the whole goal goes to the body.
export function commitMessage(id: string, goal: string): string {
  const firstSentence = goal.trim().split(/(?<=\.)\s/)[0];
  const title = `${id}: ${firstSentence}`;
  const short = title.length > 72 ? `${title.slice(0, 69)}...` : title;
  return `${short}\n\n${goal.trim()}`;
}

// Runs the plan's subtasks in one continuing session (--resume), committing after each one.
export function executeGate(deps: GateDeps): GateHandler {
  return async (ctx) => {
    const { run, store } = ctx;
    const plan = parseArtifact(PlanOutputSchema, store.readArtifact(run.run_id, 'plan.json'), 'plan.json');
    const progress = readProgress(ctx);
    const jsonSchema = toJsonSchema(ExecuteOutputLlmSchema);
    let cost = 0;
    let tokens: Tokens | undefined;
    let model: string | undefined;
    let contextTokens: number | undefined;
    let advisor: AdvisorUse | undefined;

    for (let index = 0; index < plan.subtasks.length; index++) {
      const subtask = plan.subtasks[index]!;
      if (progress.subtasks[subtask.id]) continue;

      const call = await callClaude(ctx, deps, {
        gate: 'execute',
        // The session continues with --resume, so the commands are said once, in its first prompt.
        prompt: subtaskPrompt(plan, subtask, run.guidance, progress.session_id ? [] : projectCommandsBlock(deps.flavor)),
        jsonSchema,
        gateSpentUsd: cost,
        ...(progress.session_id ? { resume: progress.session_id } : {}),
      });
      cost += call.result.costUsd;
      const used = usageTokens(call.result.usage);
      if (used) tokens = addTokens(tokens, used);
      model = call.model;
      contextTokens ??= call.contextTokens;
      advisor = addAdvisor(advisor, call.advisor);
      if (call.result.sessionId) progress.session_id = call.result.sessionId;
      store.writeArtifact(run.run_id, PROGRESS, progress);

      const base: Partial<GateOutcome> = {
        cost_usd: cost,
        model,
        ...(tokens ? { tokens } : {}),
        ...(contextTokens !== undefined ? { context_tokens: contextTokens } : {}),
        ...(advisor ? { advisor } : {}),
        ...(progress.session_id ? { session_id: progress.session_id } : {}),
      };
      if (!call.result.ok) return { ...base, result: 'blocked', reason: failureReason('execute', call.result) };

      const output = ExecuteOutputSchema.safeParse(call.result.structuredOutput);
      if (!output.success) return { ...base, result: 'blocked', reason: `${subtask.id}: executor returned an invalid report` };
      if (output.data.status === 'blocked') {
        const reason = `${subtask.id} blocked: ${output.data.blocked_reason || output.data.summary}`;
        const options = output.data.options;
        if (progress.replanned?.includes(subtask.id)) return { ...base, result: 'blocked', reason: `${reason} (after one replan)`, options };

        progress.replanned = [...(progress.replanned ?? []), subtask.id];
        store.writeArtifact(run.run_id, PROGRESS, progress);
        const replan = await replanSubtask(ctx, deps, plan, subtask, reason, cost);
        cost += replan.call.result.costUsd;
        const replanTokens = usageTokens(replan.call.result.usage);
        if (replanTokens) tokens = addTokens(tokens, replanTokens);
        if (!replan.subtask) {
          return { ...base, cost_usd: cost, ...(tokens ? { tokens } : {}), result: 'blocked', reason: `${reason}; replanning failed: ${replan.problem}`, options };
        }

        if (!progress.replanned.slice(0, -1).length) store.writeArtifact(run.run_id, 'plan-original.json', plan);
        plan.subtasks[index] = replan.subtask;
        store.writeArtifact(run.run_id, 'plan.json', plan);
        store.appendEvent(run.run_id, 'artifact.written', { name: 'plan.json', replanned: subtask.id, reason }, 'execute');
        index--; // run the rewritten subtask in the same executor session
        continue;
      }

      const sha = commitAll(run.worktree, commitMessage(subtask.id, subtask.goal), deps.gitAuthor);
      progress.subtasks[subtask.id] = { status: 'done', sha, summary: output.data.summary };
      store.writeArtifact(run.run_id, PROGRESS, progress);
      store.appendEvent(run.run_id, 'artifact.written', { name: PROGRESS, subtask: subtask.id, sha }, 'execute');
    }

    return {
      result: 'ok',
      cost_usd: cost,
      ...(tokens ? { tokens } : {}),
      ...(model ? { model } : {}),
      ...(contextTokens !== undefined ? { context_tokens: contextTokens } : {}),
      ...(advisor ? { advisor } : {}),
      ...(progress.session_id ? { session_id: progress.session_id } : {}),
      artifacts: [PROGRESS],
    };
  };
}
