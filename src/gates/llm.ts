import type { AssembledGate, AssemblerContext, CockpitSpec, GateSpec, InstructionFile } from '../config/assembler.js';
import { assembleCockpit, assembleGate, isolationViolations, repoInstructions } from '../config/assembler.js';
import type { LlmGate } from '../config/config.js';
import { KnowledgeSnapshotSchema, PlanOutputSchema, RepoLessonsSchema, parseArtifact, type Tokens } from '../config/schemas.js';
import { citedRefs, knowledgeGate, knowledgeSection, selectKnowledge, type KnowledgeExplanation } from '../knowledge/knowledge.js';
import {
  estimateTokens,
  explainSelection,
  listLessons,
  lessonsSection,
  markLoaded,
  selectLessons,
  REPO_LESSONS_DIR,
  type Lesson,
  type LessonExplanation,
} from '../lessons/lessons.js';
import { addTokens } from '../maestro/engine.js';
import type { GateContext } from '../maestro/engine.js';
import { parseInit, type InitInfo, type PermissionAnswer, type PermissionRequest, type RunnerOptions, type RunnerResult, type StreamMessage } from '../runner/gate-runner.js';

export type ClaudeFn = (options: RunnerOptions) => Promise<RunnerResult>;

export interface GateDeps extends AssemblerContext {
  claude: ClaudeFn;
  gitAuthor: { name: string; email: string };
  signal?: AbortSignal;
  // Orchestrator home; active lessons are read from <home>/lessons/active.
  home?: string;
}

// Files a gate works on, for matching lesson globs: the plan's files unless the gate says otherwise.
function planFiles(ctx: GateContext): string[] {
  try {
    const plan = PlanOutputSchema.parse(ctx.store.readArtifact(ctx.run.run_id, 'plan.json'));
    return [...new Set(plan.subtasks.flatMap((s) => [...s.files_to_change, ...s.context_files.map((f) => f.split(':')[0]!)]))];
  } catch {
    return [];
  }
}

// Lessons committed in the target repository, as the run read them at its base.
function repoLessons(ctx: GateContext): Lesson[] {
  if (!ctx.store.listArtifacts(ctx.run.run_id).includes('repo-lessons.json')) return [];
  const snapshot = parseArtifact(RepoLessonsSchema, ctx.store.readArtifact(ctx.run.run_id, 'repo-lessons.json'), 'repo-lessons.json');
  return snapshot.lessons.map((l) => ({ ...l, path: `${REPO_LESSONS_DIR}/${l.id}.md` }));
}

interface PreparedPrompt {
  prompt: string;
  files: string[];
  lessons: LessonExplanation[];
  lessonTokens: number;
  knowledge: KnowledgeExplanation[];
  knowledgeTokens: number;
}

function readArtifactText(ctx: GateContext, name: string): string {
  return ctx.store.listArtifacts(ctx.run.run_id).includes(name) ? JSON.stringify(ctx.store.readArtifact(ctx.run.run_id, name)) : '';
}

// Product knowledge for this gate, from the run's knowledge.json snapshot.
function knowledgeFor(ctx: GateContext, gate: LlmGate, files: string[], text: string): { section: string; explained: KnowledgeExplanation[] } {
  const kGate = knowledgeGate(gate);
  if (!kGate || !ctx.store.listArtifacts(ctx.run.run_id).includes('knowledge.json')) return { section: '', explained: [] };
  const snapshot = parseArtifact(KnowledgeSnapshotSchema, ctx.store.readArtifact(ctx.run.run_id, 'knowledge.json'), 'knowledge.json');
  const cited = kGate === 'execute' ? citedRefs(readArtifactText(ctx, 'plan.json')) : new Set<string>();
  const { selected, explained } = selectKnowledge(snapshot, { gate: kGate, files, text, cited });
  return { section: knowledgeSection(selected, kGate), explained };
}

// Appends the selected lessons and product knowledge to a fresh session's prompt (never to a resumed
// one: it already has them).
function withLessons(ctx: GateContext, deps: GateDeps, spec: { gate: LlmGate; prompt: string; resume?: string; files?: string[] }): PreparedPrompt {
  const files = spec.files ?? planFiles(ctx);
  const none = { prompt: spec.prompt, files, lessons: [], lessonTokens: 0, knowledge: [], knowledgeTokens: 0 };
  if (spec.resume) return none;
  let prompt = spec.prompt;
  let lessons: LessonExplanation[] = [];
  let lessonTokens = 0;
  if (deps.home) {
    const active = [...listLessons(deps.home, 'active'), ...repoLessons(ctx)];
    const query = { gate: spec.gate, flavorId: deps.flavor.id, repo: ctx.run.repo, files, text: spec.prompt };
    const selected = selectLessons(active, query);
    lessons = explainSelection(active, query, selected);
    if (selected.length) {
      markLoaded(selected);
      ctx.store.appendEvent(ctx.run.run_id, 'lesson.loaded', { lessons: selected.map((l) => l.id) }, ctx.gate);
      const section = lessonsSection(selected);
      prompt = `${prompt}\n\n${section}`;
      lessonTokens = estimateTokens(section);
    }
  }
  const knowledge = knowledgeFor(ctx, spec.gate, files, spec.prompt);
  if (knowledge.section) prompt = `${prompt}\n\n${knowledge.section}`;
  return { prompt, files, lessons, lessonTokens, knowledge: knowledge.explained, knowledgeTokens: estimateTokens(knowledge.section) };
}

// What one session was given, recorded as a context.assembled event so the panel can show it.
// Token parts are estimates (~4 characters per token); context_tokens is what the first turn actually used.
export interface ContextReport {
  call: number;
  agent: string;
  model: string;
  resumed: boolean;
  context_tokens: number | null;
  // knowledge: absent in runs recorded before the knowledge base existed.
  parts: { agent: number; instructions: number; lessons: number; knowledge?: number; prompt: number };
  instructions: InstructionFile[];
  lessons: LessonExplanation[];
  knowledge?: KnowledgeExplanation[];
  sections: string[];
  files: string[];
  isolation: { checked: boolean; plugins: string[]; mcp_servers: string[]; skills: string[]; tools: string[]; violations: string[] };
}

const promptSections = (prompt: string) => [...prompt.matchAll(/^#{2,3} (.+)$/gm)].map((m) => m[1]!.trim());

export interface LlmCall {
  result: RunnerResult;
  model: string;
  // Only for fresh sessions: a resumed one starts from the earlier conversation.
  contextTokens?: number;
  advisor?: AdvisorUse;
}

export interface AdvisorUse {
  model: string;
  calls: number;
  cost_usd: number;
}

// The advisor's share of the session cost: modelUsage entries of the advisor model (full id or alias).
export function advisorUse(advisor: string | undefined, calls: number, result: RunnerResult): AdvisorUse | undefined {
  if (!advisor) return undefined;
  const cost = Object.entries(result.modelCosts ?? {})
    .filter(([model]) => model.includes(advisor))
    .reduce((sum, [, usd]) => sum + usd, 0);
  return { model: advisor, calls, cost_usd: cost };
}

export function addAdvisor(a: AdvisorUse | undefined, b: AdvisorUse | undefined): AdvisorUse | undefined {
  if (!a || !b) return a ?? b;
  return { model: b.model, calls: a.calls + b.calls, cost_usd: a.cost_usd + b.cost_usd };
}

export function firstTurnTokens(message: StreamMessage): number | undefined {
  const usage = (message.message as { usage?: Record<string, unknown> } | undefined)?.usage;
  const t = usageTokens(usage);
  return t ? t.input + t.cache_read + t.cache_creation : undefined;
}

function summarizeInput(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object') return {};
  const record = input as Record<string, unknown>;
  const summary: Record<string, unknown> = {};
  for (const key of ['command', 'file_path', 'path', 'pattern']) {
    if (typeof record[key] === 'string') summary[key] = (record[key] as string).slice(0, 300);
  }
  return summary;
}

interface SessionWatch {
  signal?: AbortSignal;
  onInit?: (init: InitInfo) => void;
  onToolUse?: (use: { id: string; name: string; input: unknown }) => void;
  onToolResult?: (result: { id: string; ok: boolean }) => void;
  // Only a conversation has someone to ask; a gate's session is never given this.
  onPermission?: (request: PermissionRequest) => Promise<PermissionAnswer>;
}

interface CheckedSession {
  result: RunnerResult;
  init?: InitInfo;
  violations: string[];
  contextTokens?: number;
  advisorCalls: number;
}

// The only place a session starts, for gates and conversations alike: it is stopped at the first message if it
// loaded anything outside what the assembler expects. Callers decide how to record the violations.
async function checkedSession(claude: ClaudeFn, assembled: Pick<AssembledGate, 'options' | 'expected'>, watch: SessionWatch): Promise<CheckedSession> {
  const controller = new AbortController();
  if (watch.signal?.aborted) controller.abort();
  const stop = () => controller.abort();
  watch.signal?.addEventListener('abort', stop, { once: true });
  const session: Omit<CheckedSession, 'result'> = { violations: [], advisorCalls: 0 };

  const onMessage = (message: StreamMessage) => {
    if (message.type === 'system' && message.subtype === 'init') {
      const init = parseInit(message);
      session.init = init;
      session.violations = isolationViolations(init, assembled.expected);
      // Without the tool the session would run to the end and return no structured output.
      if (assembled.options.jsonSchema && !init.tools.includes('StructuredOutput')) {
        session.violations.push('the StructuredOutput tool was not registered (rejected --json-schema?)');
      }
      if (session.violations.length) controller.abort();
      watch.onInit?.(init);
    }
    const content = (message.message as { content?: unknown } | undefined)?.content;
    const blocks = (Array.isArray(content) ? content : []) as { type?: string; id?: string; name?: string; input?: unknown; tool_use_id?: string; is_error?: boolean }[];
    if (message.type === 'assistant') {
      const tokens = firstTurnTokens(message);
      if (session.contextTokens === undefined && tokens !== undefined) session.contextTokens = tokens;
      for (const block of blocks) {
        if (block.type === 'server_tool_use' && block.name === 'advisor') session.advisorCalls++;
        if (block.type === 'tool_use' && block.name && block.name !== 'StructuredOutput') {
          watch.onToolUse?.({ id: block.id ?? '', name: block.name, input: block.input });
        }
      }
    }
    if (message.type === 'user') {
      for (const block of blocks) if (block.type === 'tool_result' && block.tool_use_id) watch.onToolResult?.({ id: block.tool_use_id, ok: block.is_error !== true });
    }
  };

  try {
    const result = await claude({ ...assembled.options, signal: controller.signal, onMessage, ...(watch.onPermission ? { onPermission: watch.onPermission } : {}) });
    return { result, ...session };
  } finally {
    watch.signal?.removeEventListener('abort', stop);
  }
}

function isolationError(where: string, violations: string[]): Error {
  const hint = violations.some((v) => v.startsWith('unexpected plugin: cc-plugin-'))
    ? ' (a Claude Code built-in plugin: if it is harmless, add it to disabled_builtin_plugins in config.yaml)'
    : '';
  return new Error(`Isolation violation in ${where}: ${violations.join('; ')}${hint}`);
}

export interface CockpitDeps extends Omit<AssemblerContext, 'flavor'> {
  claude: ClaudeFn;
}

// One message of a conversation: the same checks as a gate, with the cap of budget.message_usd and no run.
export async function callCockpit(deps: CockpitDeps, spec: CockpitSpec, watch: Omit<SessionWatch, 'onInit'>): Promise<{ result: RunnerResult; model: string }> {
  const assembled = assembleCockpit(spec, deps);
  const { result, violations } = await checkedSession(deps.claude, assembled, watch);
  if (violations.length) throw isolationError('the conversation', violations);
  return { result, model: assembled.model };
}

// Runs one Claude Code session for a gate: assembles flags, enforces isolation, logs tool calls.
export async function callClaude(
  ctx: GateContext,
  deps: GateDeps,
  // gateSpentUsd: earlier calls of the same profile in this gate. pendingRunUsd: other spend of the current
  // gate not yet added to the run (e.g. the executor's cost when the planner is called from execute).
  spec: Omit<GateSpec, 'cwd' | 'remainingBudgetUsd'> & { gateSpentUsd?: number; pendingRunUsd?: number; files?: string[] },
): Promise<LlmCall> {
  const { run, store } = ctx;
  const runRemaining = run.budget.limit_usd - run.budget.spent_usd - (spec.gateSpentUsd ?? 0) - (spec.pendingRunUsd ?? 0);
  const gateCap = (deps.config.budget.gate_usd[spec.gate] ?? deps.config.budget.run_usd) - (spec.gateSpentUsd ?? 0);
  const gateSpec = { ...spec };
  delete gateSpec.files;
  const prepared = withLessons(ctx, deps, spec);
  const assembled = assembleGate(
    { ...gateSpec, prompt: prepared.prompt, cwd: run.worktree, remainingBudgetUsd: Math.min(runRemaining, gateCap) },
    deps,
  );
  const instructions = spec.resume ? [] : repoInstructions(run.worktree, prepared.files);

  const { result, init, violations, contextTokens, advisorCalls } = await checkedSession(deps.claude, assembled, {
    ...(deps.signal ? { signal: deps.signal } : {}),
    onInit: (loaded) => {
      if (loaded.claudeCodeVersion) run.claude_code_version = loaded.claudeCodeVersion;
    },
    onToolUse: ({ name, input }) => store.appendEvent(run.run_id, 'tool.called', { tool: name, ...summarizeInput(input) }, ctx.gate),
  });
  const previous = store.readEvents(run.run_id).filter((e) => e.type === 'context.assembled' && e.gate === ctx.gate).length;
  const report: ContextReport = {
    call: previous + 1,
    agent: assembled.agent,
    model: assembled.model,
    resumed: !!spec.resume,
    context_tokens: spec.resume ? null : (contextTokens ?? null),
    parts: {
      agent: estimateTokens(assembled.options.appendSystemPrompt ?? ''),
      instructions: instructions.filter((f) => f.status === 'loaded').reduce((sum, f) => sum + f.tokens, 0),
      lessons: prepared.lessonTokens,
      knowledge: prepared.knowledgeTokens,
      prompt: estimateTokens(spec.prompt),
    },
    instructions,
    lessons: prepared.lessons,
    knowledge: prepared.knowledge,
    sections: promptSections(spec.prompt),
    files: prepared.files,
    isolation: {
      checked: !!init,
      plugins: init?.plugins ?? [],
      mcp_servers: init?.mcpServers ?? [],
      skills: init?.skills ?? [],
      tools: init?.tools ?? [],
      violations,
    },
  };
  store.appendEvent(run.run_id, 'context.assembled', { ...report }, ctx.gate);
  if (violations.length) throw isolationError(`gate "${spec.gate}"`, violations);
  const advisor = advisorUse(assembled.options.advisor, advisorCalls, result);
  return {
    result,
    model: assembled.model,
    ...(contextTokens !== undefined && !spec.resume ? { contextTokens } : {}),
    ...(advisor ? { advisor } : {}),
  };
}

export function usageTokens(usage: Record<string, unknown> | undefined): Tokens | undefined {
  if (!usage) return undefined;
  const n = (key: string) => (typeof usage[key] === 'number' ? (usage[key] as number) : 0);
  return {
    input: n('input_tokens'),
    output: n('output_tokens'),
    cache_read: n('cache_read_input_tokens'),
    cache_creation: n('cache_creation_input_tokens'),
  };
}

// Cost, model, session and tokens of one call, in the shape a GateOutcome expects.
export function callOutcome(call: LlmCall, extraCostUsd = 0, extraTokens?: Tokens) {
  const tokens = usageTokens(call.result.usage);
  const merged = tokens && extraTokens ? addTokens(extraTokens, tokens) : (tokens ?? extraTokens);
  return {
    cost_usd: call.result.costUsd + extraCostUsd,
    model: call.model,
    ...(call.result.sessionId ? { session_id: call.result.sessionId } : {}),
    ...(merged ? { tokens: merged } : {}),
    ...(call.contextTokens !== undefined ? { context_tokens: call.contextTokens } : {}),
    ...(call.advisor ? { advisor: call.advisor } : {}),
  };
}

export function failureReason(gate: LlmGate, result: RunnerResult): string {
  if (result.subtype === 'error_max_budget_usd') return `Gate "${gate}" reached its budget ($${result.costUsd.toFixed(2)} spent)`;
  if (result.timedOut) {
    const slept = result.sleptMs ? ` (the computer also slept ${Math.round(result.sleptMs / 60_000)} min, not counted)` : '';
    return `Gate "${gate}" timed out${slept}`;
  }
  if (result.aborted) return `Gate "${gate}" was aborted`;
  return `Gate "${gate}" session ended with ${result.subtype}${result.errors.length ? `: ${result.errors.join('; ')}` : ''}`;
}
