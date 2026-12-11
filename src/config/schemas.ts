import { z } from 'zod';

// Artifacts are the only thing gates exchange. LLM-facing schemas (*Output) have no defaults:
// every field is required so `claude -p --json-schema` asks the model for all of them.

export const GateIdSchema = z.enum(['intake', 'plan', 'execute', 'verify', 'review', 'fix', 'deliver', 'retro']);
export const ModeSchema = z.enum(['quick', 'standard', 'full']);

const nonEmpty = z.string().min(1);
const isoDate = z.iso.datetime();

function hasUniqueIds(items: { id: string }[]): boolean {
  return new Set(items.map((item) => item.id)).size === items.length;
}

// ---------- request ----------

export const RequestSchema = z.object({
  run_id: nonEmpty,
  prompt: nonEmpty,
  intent: nonEmpty,
  repo: nonEmpty,
  base: nonEmpty.default('main'),
  flavor: nonEmpty.optional(),
  mode: ModeSchema.optional(),
  acceptance: z.array(nonEmpty).default([]),
  created_at: isoDate,
});

// ---------- intake classifier (only when the mode rules cannot decide) ----------

export const ClassifyOutputSchema = z.object({
  mode: z.enum(['quick', 'standard']),
  reason: nonEmpty,
});

// ---------- plan ----------

export const SubtaskSchema = z.object({
  id: z.string().regex(/^S\d+$/, 'subtask id must look like S1, S2...'),
  goal: nonEmpty,
  files_to_change: z.array(nonEmpty).min(1),
  context_files: z.array(nonEmpty),
  steps: z.array(nonEmpty).min(1),
  acceptance: z.array(nonEmpty).min(1),
  verify_cmd: nonEmpty,
  do_not_touch: z.array(nonEmpty),
});

export const AcceptanceCriterionSchema = z.object({
  id: z.string().regex(/^AC-\d+$/, 'criterion id must look like AC-1, AC-2...'),
  text: nonEmpty,
});

export const PlanOutputSchema = z.object({
  summary: nonEmpty,
  acceptance_criteria: z
    .array(AcceptanceCriterionSchema)
    .min(1)
    .refine(hasUniqueIds, 'acceptance criterion ids must be unique'),
  subtasks: z
    .array(SubtaskSchema)
    .min(1)
    .refine(hasUniqueIds, 'subtask ids must be unique'),
  risks: z.array(nonEmpty),
});

// ---------- execute / fix ----------

// summary is last on purpose: after a long summary Haiku 5.5 left out the fields that followed it
// (5 failed StructuredOutput attempts in a real run).
export const ExecuteOutputSchema = z.object({
  status: z.enum(['done', 'blocked']),
  // Required when blocked: why the plan does not fit the code. Empty string when done.
  blocked_reason: z.string(),
  files_changed: z.array(nonEmpty),
  summary: nonEmpty,
});

// ---------- retro ----------

export const LessonProposalSchema = z.object({
  title: nonEmpty,
  scope: z.enum(['project', 'flavor']),
  gates: z.array(z.enum(['plan', 'execute', 'review', 'fix'])).min(1),
  rule: nonEmpty,
  why: nonEmpty,
  example: z.string(),
});

export const RetroOutputSchema = z.object({
  lessons: z.array(LessonProposalSchema).max(3),
});

// ---------- verify ----------

export const CheckFailureSchema = z.object({
  file: nonEmpty.optional(),
  line: z.int().positive().optional(),
  message: nonEmpty,
});

export const CheckResultSchema = z.object({
  id: nonEmpty,
  command: nonEmpty,
  status: z.enum(['pass', 'fail', 'error']),
  duration_ms: z.int().nonnegative(),
  failures: z.array(CheckFailureSchema),
});

export const VerifySchema = z
  .object({
    all_green: z.boolean(),
    checks: z.array(CheckResultSchema),
    tests_modified: z.array(nonEmpty),
  })
  .refine(
    (v) => v.all_green === (v.checks.every((c) => c.status === 'pass') && v.tests_modified.length === 0),
    { message: 'all_green must be true exactly when every check passes and no test was modified', path: ['all_green'] },
  );

// ---------- review ----------

export const SeveritySchema = z.enum(['blocker', 'major', 'minor', 'nit']);

export const FindingSchema = z.object({
  id: z.string().regex(/^F-\d+$/, 'finding id must look like F-1, F-2...'),
  severity: SeveritySchema,
  rubric_id: nonEmpty,
  file: nonEmpty,
  // An array of length 2, not z.tuple: claude 2.1.148 rejects the "prefixItems" a tuple exports to.
  lines: z
    .array(z.int().positive())
    .length(2)
    .refine(([start = 0, end = 0]) => start <= end, 'lines must be [start, end] with start <= end'),
  quote: nonEmpty,
  problem: nonEmpty,
  suggested_fix: nonEmpty,
});

export const CriterionCoverageSchema = z.object({
  id: z.string().regex(/^AC-\d+$/),
  status: z.enum(['covered', 'not_covered']),
  evidence: nonEmpty.nullable(),
});

export const ReviewOutputSchema = z.object({
  criteria_coverage: z.array(CriterionCoverageSchema),
  findings: z.array(FindingSchema).refine(hasUniqueIds, 'finding ids must be unique'),
});

export const ReviewSchema = ReviewOutputSchema.extend({
  run_id: nonEmpty,
  iteration: z.int().positive(),
  reviewer: z.object({ model: nonEmpty, rubric: nonEmpty }),
});

// ---------- run state ----------

export const RunStatusSchema = z.enum([
  'queued',
  'running',
  'awaiting_approval',
  'awaiting_human',
  'succeeded',
  'failed',
  'aborted',
]);

export const TokensSchema = z.object({
  input: z.int().nonnegative(),
  output: z.int().nonnegative(),
  cache_read: z.int().nonnegative(),
  cache_creation: z.int().nonnegative(),
});

export const GateStateSchema = z.object({
  status: z.enum(['pending', 'running', 'succeeded', 'failed', 'skipped']),
  result: z.enum(['ok', 'pass', 'fail']).optional(),
  attempts: z.int().nonnegative(),
  session_id: nonEmpty.optional(),
  model: nonEmpty.optional(),
  cost_usd: z.number().nonnegative(),
  tokens: TokensSchema.optional(),
  // Tokens of the first turn of the gate's latest fresh session: system prompt, tools, memory, prompt.
  context_tokens: z.int().nonnegative().optional(),
  // D24: consultations of the advisor model and their share of cost_usd.
  advisor: z.object({ model: nonEmpty, calls: z.int().nonnegative(), cost_usd: z.number().nonnegative() }).optional(),
  artifacts: z.array(nonEmpty),
  started_at: isoDate.optional(),
  ended_at: isoDate.optional(),
  error: nonEmpty.optional(),
});

export const ApprovalSchema = z.object({
  gate: GateIdSchema,
  by: nonEmpty,
  decision: z.enum(['approved', 'rejected', 'adjusted']),
  note: nonEmpty.optional(),
  at: isoDate,
});

// commits: base...HEAD. worktree: from the merge-base with base to the files on disk, uncommitted and new files included.
export const ReviewTargetSchema = z.enum(['commits', 'worktree']);
export type ReviewTarget = z.infer<typeof ReviewTargetSchema>;

export const RunSchema = z.object({
  run_id: nonEmpty,
  intent: nonEmpty,
  // Golden task id (evals/tasks) when the run comes from one; used by the baseline report.
  task: nonEmpty.optional(),
  pipeline: nonEmpty,
  flavor: nonEmpty,
  mode: ModeSchema,
  // Why the mode is what it is (rules, classifier, --mode, or raised after execute). Set by intake.
  mode_reason: nonEmpty.optional(),
  // Review depth chosen from the real diff after execute; it only goes up across iterations.
  review_depth: z.object({ depth: z.enum(['skip', 'standard', 'deep']), reason: nonEmpty }).optional(),
  repo: nonEmpty,
  base: nonEmpty,
  branch: nonEmpty,
  worktree: nonEmpty,
  // What a review-only run looks at; absent means "commits".
  target: ReviewTargetSchema.optional(),
  harness_sha: nonEmpty.optional(),
  claude_code_version: nonEmpty.optional(),
  status: RunStatusSchema,
  current_gate: GateIdSchema.nullable(),
  gates: z.partialRecord(GateIdSchema, GateStateSchema),
  loop: z.object({
    fix_iterations: z.int().nonnegative(),
    max: z.int().nonnegative(),
    // "<source><iteration>:<fingerprint>" of blocking problems, e.g. "r1:R-03|src/a.ts", "v2:test|test/a.test.ts".
    fingerprints: z.array(nonEmpty),
    // Set by verify when a check that passed before a fix fails after it.
    regression: nonEmpty.optional(),
  }),
  // Human guidance given on escalation; passed to the next fix.
  guidance: z.array(nonEmpty).optional(),
  // Deliver as a draft PR (chosen by the human after an escalation).
  draft: z.boolean().optional(),
  budget: z.object({
    limit_usd: z.number().positive(),
    spent_usd: z.number().nonnegative(),
  }),
  approvals: z.array(ApprovalSchema),
  // Why the run is waiting (status awaiting_approval / awaiting_human).
  pause: z
    .object({
      kind: z.enum(['approval', 'escalation', 'blocked']),
      reason: nonEmpty,
    })
    .optional(),
  error: nonEmpty.optional(),
  created_at: isoDate,
  updated_at: isoDate,
});

// ---------- events (events.jsonl) ----------

export const EventTypeSchema = z.enum([
  'run.created',
  'mode.decided',
  'model.escalated',
  'gate.started',
  'tool.called',
  'tool.result',
  'cost.updated',
  'artifact.written',
  'approval.requested',
  'approval.resolved',
  'escalation.raised',
  'gate.completed',
  'delivery.completed',
  'lesson.proposed',
  'lesson.loaded',
  'context.assembled',
]);

export const EventSchema = z.object({
  seq: z.int().positive(),
  at: isoDate,
  type: EventTypeSchema,
  gate: GateIdSchema.optional(),
  data: z.record(z.string(), z.unknown()),
});

export type Request = z.infer<typeof RequestSchema>;
export type OrcEvent = z.infer<typeof EventSchema>;
export type EventType = z.infer<typeof EventTypeSchema>;
export type PlanOutput = z.infer<typeof PlanOutputSchema>;
export type ClassifyOutput = z.infer<typeof ClassifyOutputSchema>;
export type Subtask = z.infer<typeof SubtaskSchema>;
export type Verify = z.infer<typeof VerifySchema>;
export type ExecuteOutput = z.infer<typeof ExecuteOutputSchema>;
export type RetroOutput = z.infer<typeof RetroOutputSchema>;
export type LessonProposal = z.infer<typeof LessonProposalSchema>;
export type ReviewOutput = z.infer<typeof ReviewOutputSchema>;
export type Review = z.infer<typeof ReviewSchema>;
export type Finding = z.infer<typeof FindingSchema>;
export type Run = z.infer<typeof RunSchema>;
export type GateId = z.infer<typeof GateIdSchema>;
export type Tokens = z.infer<typeof TokensSchema>;

export class ArtifactError extends Error {}

export function parseArtifact<T extends z.ZodType>(schema: T, data: unknown, name: string): z.infer<T> {
  const result = schema.safeParse(data);
  if (!result.success) {
    throw new ArtifactError(`Invalid ${name}:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}

// Schemas exported to schemas/*.schema.json. The *-output ones feed `claude -p --json-schema`.
export const exportedSchemas = {
  'request': RequestSchema,
  'classify-output': ClassifyOutputSchema,
  'plan-output': PlanOutputSchema,
  'execute-output': ExecuteOutputSchema,
  'retro-output': RetroOutputSchema,
  'verify': VerifySchema,
  'review-output': ReviewOutputSchema,
  'review': ReviewSchema,
  'run': RunSchema,
} as const;

export function toJsonSchema(schema: z.ZodType): object {
  return z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' });
}
