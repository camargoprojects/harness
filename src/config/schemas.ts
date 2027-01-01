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

// Gates that may consult product knowledge (.orchestrator/knowledge); execute gets only what the plan cites.
export const KNOWLEDGE_GATES = ['plan', 'execute', 'review'] as const;
const knowledgeBaseId = z.string().regex(/^[a-z0-9][a-z0-9-]*$/, 'use lowercase letters, digits and dashes');

// One link of the knowledge map: gate `gate` may consult base `base` in this run.
export const KnowledgeEdgeSchema = z.strictObject({ base: knowledgeBaseId, gate: z.enum(KNOWLEDGE_GATES) });
export type KnowledgeEdge = z.infer<typeof KnowledgeEdgeSchema>;

export const RequestSchema = z.object({
  run_id: nonEmpty,
  prompt: nonEmpty,
  intent: nonEmpty,
  repo: nonEmpty,
  base: nonEmpty.default('main'),
  flavor: nonEmpty.optional(),
  mode: ModeSchema.optional(),
  acceptance: z.array(nonEmpty).default([]),
  // The developer's choice of knowledge for this run (base -> gate links); absent = the bases' defaults.
  knowledge: z.array(KnowledgeEdgeSchema).optional(),
  // The GitHub issue the request came from; its body is in the prompt and its criteria in acceptance.
  issue: z.strictObject({ number: z.int().positive(), title: nonEmpty, url: nonEmpty }).optional(),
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

// What the planner is asked to send: a plan or, when the request is not a change to this repository, the reason
// (pt-BR) with empty lists. Without this way out it invented subtasks (run 0004). plan.json is always a PlanOutput.
export const PlanOutputLlmSchema = z.object({
  not_a_change: z.string().nullable(),
  summary: z.string(),
  acceptance_criteria: z.array(AcceptanceCriterionSchema),
  subtasks: z.array(SubtaskSchema),
  risks: z.array(nonEmpty),
});

// ---------- execute / fix ----------

// summary is last on purpose: after a long summary Haiku 5.5 left out the fields that followed it
// (5 failed StructuredOutput attempts in a real run).
// A way forward a blocked agent proposes: the developer picks one with a click (label, pt-BR) and its
// guidance (English) goes to the next attempt. The developer never has to write the instruction.
export const EscalationOptionSchema = z.strictObject({ label: nonEmpty, guidance: nonEmpty });
export type EscalationOption = z.infer<typeof EscalationOptionSchema>;
export const MAX_ESCALATION_OPTIONS = 3;

export const ExecuteOutputSchema = z.object({
  status: z.enum(['done', 'blocked']),
  // Required when blocked: why the plan does not fit the code. Empty string when done.
  blocked_reason: z.string(),
  // Ways forward when blocked; [] when done. Absent in reports from before this field.
  options: z.array(EscalationOptionSchema).default([]),
  files_changed: z.array(nonEmpty),
  // Free text goes last: Haiku 5.5 dropped the fields that came after a long summary.
  summary: nonEmpty,
});
// What the executor is asked to send: every field required.
export const ExecuteOutputLlmSchema = ExecuteOutputSchema.extend({ options: z.array(EscalationOptionSchema).max(MAX_ESCALATION_OPTIONS) });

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
    // Files under .orchestrator/ the run added, changed or deleted: the project's own harness settings.
    project_modified: z.array(nonEmpty).optional(),
  })
  .refine(
    (v) => v.all_green === (v.checks.every((c) => c.status === 'pass') && v.tests_modified.length === 0 && !v.project_modified?.length),
    { message: 'all_green must be true exactly when every check passes and no test or project setting was modified', path: ['all_green'] },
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

// How the request showed which repository it is about, checked by code: its id, name or alias, a path,
// the GitHub remote, the run it continues, or the developer's choice among the options.
export const RepoEvidenceSchema = z.strictObject({
  kind: z.enum(['name', 'path', 'remote', 'follow_up', 'chosen']),
  text: nonEmpty,
});
export type RepoEvidence = z.infer<typeof RepoEvidenceSchema>;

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
  // Absent in runs from before the registry and in runs created by internal commands with a path.
  repo_evidence: RepoEvidenceSchema.optional(),
  base: nonEmpty,
  branch: nonEmpty,
  worktree: nonEmpty,
  // The flavor's setup (e.g. npm ci) finished in the worktree; set by intake.
  setup_done: z.boolean().optional(),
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
      // not_a_change: the planner found nothing to change in the repository; a conversation answers it.
      kind: z.enum(['approval', 'escalation', 'blocked', 'not_a_change']),
      reason: nonEmpty,
      // Ways forward the blocked agent proposed, shown as buttons.
      options: z.array(EscalationOptionSchema).max(MAX_ESCALATION_OPTIONS).optional(),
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
export type ExecuteOutput = z.input<typeof ExecuteOutputSchema>;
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
// ---------- project (.orchestrator/flavor.yaml in the target repository) ----------

export const CHECK_PARSERS = ['eslint-json', 'tsc', 'vitest-json', 'exit-code'] as const;

const argv = z.array(nonEmpty).min(1);

export const FlavorCheckSchema = z.object({
  id: nonEmpty,
  // argv form: commands run without a shell, so nothing in them is ever shell-interpreted.
  run: argv,
  parser: z.enum(CHECK_PARSERS),
  required: z.boolean().default(true),
});

// Strict: the repository file only adds to the engine flavor. Keys that would grant something
// (permissions.allow, models, budget) are rejected instead of ignored.
export const ProjectFileSchema = z.strictObject({
  // Engine flavor this project builds on; when set, it wins over detection.
  extends: z.string().regex(/^[a-z0-9-]+$/).optional(),
  // Engine versions the file was written for, e.g. ">=0.1.0 <0.3.0".
  requires: z
    .string()
    .regex(/^(?:(?:>=|<=|>|<|=)?\d+\.\d+\.\d+)(?: +(?:>=|<=|>|<|=)?\d+\.\d+\.\d+)*$/)
    .optional(),
  // Shown to the planner and the executor; the harness never runs them itself.
  commands: z
    .strictObject({
      build: argv.optional(),
      test: argv.optional(),
      test_file: argv.refine((a) => a.some((part) => part.includes('{file}')), 'test_file must contain {file}').optional(),
      lint_file: argv.refine((a) => a.some((part) => part.includes('{file}')), 'lint_file must contain {file}').optional(),
    })
    .default({}),
  // Extra checks for the verify gate, with a parser from the closed list.
  checks: z.array(FlavorCheckSchema).default([]),
  test_globs: z.array(nonEmpty).default([]),
  permissions: z.strictObject({ deny: z.array(nonEmpty).default([]) }).default({ deny: [] }),
});
export type ProjectFile = z.infer<typeof ProjectFileSchema>;

// The project file as a run read it, once, when the run was created.
export const ProjectArtifactSchema = z.object({
  path: z.literal('.orchestrator/flavor.yaml'),
  // base: committed at the run base; checkout: kept out of git in the developer's checkout.
  source: z.enum(['base', 'checkout']),
  ref: z.string().nullable(),
  hash: z.string().regex(/^[a-f0-9]{64}$/),
  project: ProjectFileSchema,
});
export type ProjectArtifact = z.infer<typeof ProjectArtifactSchema>;

// ---------- lessons ----------

export const LessonMetaSchema = z.object({
  title: z.string().min(1),
  // project (this machine, one repo by path) | repo (committed in the repo's .orchestrator/lessons) | flavor:<id> | global
  scope: z.string().regex(/^(project|repo|global|flavor:[a-z0-9-]+)$/),
  repo: z.string().optional(),
  gates: z.array(z.enum(['plan', 'execute', 'review', 'fix'])).min(1),
  applies_when: z
    .object({ globs: z.array(z.string()).default([]), keywords: z.array(z.string()).default([]) })
    .optional(),
  status: z.enum(['candidate', 'active', 'retired']),
  retired_reason: z.string().optional(),
  evidence: z.object({ runs: z.array(z.string()) }).passthrough(),
  counters: z.object({ loaded: z.int().nonnegative(), helpful: z.int().nonnegative(), harmful: z.int().nonnegative() }),
  created: z.string(),
});

// Lessons committed in the target repository (.orchestrator/lessons), read at the run base when the run was created.
export const RepoLessonsSchema = z.object({
  ref: nonEmpty,
  lessons: z.array(z.object({ id: nonEmpty, meta: LessonMetaSchema, body: z.string() })),
});
export type RepoLessons = z.infer<typeof RepoLessonsSchema>;

// Product knowledge committed in .orchestrator/knowledge/<base>/: base.yaml plus one Markdown entry per rule,
// term, decision... Gates consult it as reference data; it never widens permissions.
const calendarDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'use YYYY-MM-DD');

export const KnowledgeBaseFileSchema = z.strictObject({
  id: knowledgeBaseId,
  title: nonEmpty,
  owner: nonEmpty,
  reviewed_at: calendarDate,
  // In every run unless the developer turns it off; otherwise only when added to a run.
  default: z.boolean(),
  // Gates that may consult the base; execute gets only the entries the plan cites.
  gates: z.array(z.enum(KNOWLEDGE_GATES)).min(1),
});

export const KnowledgeEntryMetaSchema = z.strictObject({
  id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]*$/, 'use letters, digits and dashes'),
  title: nonEmpty,
  type: z.enum(['rule', 'glossary', 'decision', 'integration', 'failure', 'flow']),
  scope: z
    .strictObject({ globs: z.array(nonEmpty).default([]), keywords: z.array(nonEmpty).default([]) })
    .default({ globs: [], keywords: [] }),
  status: z.enum(['active', 'superseded']),
  superseded_by: z.string().optional(),
  owner: z.string().optional(),
  reviewed_at: calendarDate.optional(),
  source: z.string().optional(),
});

// knowledge.json: the bases a run consults, read from the repository at the run's base commit.
// gates are this run's links; default_gates what base.yaml declares. origin: default (as declared),
// changed (a default base with other links), added (a base outside the default, added for this run).
export const KnowledgeSnapshotSchema = z.object({
  ref: nonEmpty,
  bases: z.array(
    KnowledgeBaseFileSchema.omit({ default: true, gates: true }).extend({
      gates: z.array(z.enum(KNOWLEDGE_GATES)),
      default_gates: z.array(z.enum(KNOWLEDGE_GATES)),
      origin: z.enum(['default', 'changed', 'added']),
      hash: nonEmpty,
      entries: z.array(z.object({ meta: KnowledgeEntryMetaSchema, body: z.string() })),
    }),
  ),
  // Default bases the developer turned off for this run.
  removed: z.array(knowledgeBaseId),
  problems: z.array(z.object({ path: nonEmpty, reason: nonEmpty })),
});
export type KnowledgeSnapshot = z.infer<typeof KnowledgeSnapshotSchema>;
export type KnowledgeEntryMeta = z.infer<typeof KnowledgeEntryMetaSchema>;

// ---------- repository registry (~/.orchestrator/repos.yaml) ----------

// A repository the harness may send work to. Requests name it by id, name or alias; remote is the
// GitHub repository as github.com/<owner>/<name>, or null without one.
const kebabId = z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'use kebab-case: lowercase letters, digits and single dashes');
const githubRemote = z.string().regex(/^github\.com\/[\w.-]+\/[\w.-]+$/, 'use github.com/<owner>/<name>');

export const RepoEntrySchema = z.strictObject({
  id: kebabId,
  name: nonEmpty,
  aliases: z.array(nonEmpty).default([]),
  path: nonEmpty.refine((path) => path.startsWith('/'), 'use an absolute path'),
  remote: githubRemote.nullable(),
  added_at: isoDate,
});
export const RepoRegistrySchema = z.array(RepoEntrySchema).refine(hasUniqueIds, 'repository ids must be unique');
export type RepoEntry = z.infer<typeof RepoEntrySchema>;

// products/<id>/product.yaml in the harness: a product and its repositories, by GitHub remote. The target
// repository never says which product it belongs to.
export const ProductFileSchema = z.strictObject({
  id: kebabId,
  name: nonEmpty,
  aliases: z.array(nonEmpty).default([]),
  repos: z.array(githubRemote).refine((repos) => new Set(repos.map((r) => r.toLowerCase())).size === repos.length, 'a repository is listed twice'),
});
export type ProductFile = z.infer<typeof ProductFileSchema>;

// ---------- conversations (~/.orchestrator/conversations/<id>.json) ----------

export const MAX_SUGGESTIONS = 3;
export const MAX_CHANGES = 5;
export const MAX_MISSING = 5;

// A change to a repository that the answer leads to. It becomes a run only when the developer confirms it.
export const CockpitChangeSchema = z.object({
  repo: nonEmpty,
  kind: z.enum(['feature', 'review-only']),
  title: nonEmpty,
  request: nonEmpty,
});
export const CockpitSuggestionSchema = z.object({ label: nonEmpty, text: nonEmpty });
// The long free text goes last (see ExecuteOutputSchema).
export const CockpitOutputSchema = z.object({
  missing: z.array(nonEmpty).max(MAX_MISSING),
  changes: z.array(CockpitChangeSchema).max(MAX_CHANGES),
  suggestions: z.array(CockpitSuggestionSchema).max(MAX_SUGGESTIONS),
  reply: nonEmpty,
});

// Something the answer looked at, recorded by code from the session's tool calls. ok: null while it runs.
export const ConversationSourceSchema = z.object({
  kind: z.enum(['file', 'search', 'github', 'git', 'web']),
  label: nonEmpty,
  ok: z.boolean().nullable(),
});
export type ConversationSource = z.infer<typeof ConversationSourceSchema>;

// Something the answer does beyond reading the projects. It waits for the developer before it runs.
export const ConversationActionSchema = z.object({
  // The tool call it stands for.
  id: nonEmpty,
  // look: only reads, but outside the registered repositories (a page, another folder).
  kind: z.enum(['command', 'change', 'look', 'other']),
  title: nonEmpty,
  // Exactly what runs: the command, the lines that change, the address.
  detail: z.string(),
  // Leaves the machine or cannot be undone: asked even after "allow everything until it finishes".
  always_asks: z.boolean(),
  // refused: the developer said no. skipped: the answer ended before a decision. stopped: cut while running.
  status: z.enum(['waiting', 'running', 'done', 'failed', 'refused', 'skipped', 'stopped']),
});
export type ConversationAction = z.infer<typeof ConversationActionSchema>;

export const ConversationMessageSchema = z.discriminatedUnion('role', [
  z.object({ role: z.literal('user'), at: isoDate, text: nonEmpty }),
  z.object({
    role: z.literal('assistant'),
    at: isoDate,
    ended_at: isoDate.nullable(),
    // limit: reached the cap of one message (budget.message_usd) before it finished.
    status: z.enum(['working', 'done', 'limit', 'stopped', 'failed']),
    // Markdown, pt-BR; empty while there is no answer.
    text: z.string(),
    error: nonEmpty.nullable(),
    sources: z.array(ConversationSourceSchema),
    // Missing in conversations from before they could act.
    actions: z.array(ConversationActionSchema).default([]),
    missing: z.array(nonEmpty),
    suggestions: z.array(CockpitSuggestionSchema),
    changes: z.array(CockpitChangeSchema.extend({ run_id: nonEmpty.nullable() })),
    model: nonEmpty,
    // null: the session was cut before it reported its cost.
    cost_usd: z.number().nonnegative().nullable(),
  }),
]);
export type ConversationMessage = z.infer<typeof ConversationMessageSchema>;
export type ConversationAnswer = Extract<ConversationMessage, { role: 'assistant' }>;

export const ConversationSchema = z.object({
  id: z.string().regex(/^\d+$/),
  title: nonEmpty,
  created_at: isoDate,
  updated_at: isoDate,
  // The Claude Code session that holds the context, resumed by the next message.
  session_id: nonEmpty.nullable(),
  // What that session had cost by its last answer; each message's own cost is the difference.
  session_cost_usd: z.number().nonnegative().default(0),
  messages: z.array(ConversationMessageSchema).min(1),
});
export type Conversation = z.infer<typeof ConversationSchema>;

export const exportedSchemas = {
  'conversation': ConversationSchema,
  'cockpit-output': CockpitOutputSchema,
  'repo-lessons': RepoLessonsSchema,
  'knowledge': KnowledgeSnapshotSchema,
  'project': ProjectArtifactSchema,
  'repos': RepoRegistrySchema,
  'product': ProductFileSchema,
  'request': RequestSchema,
  'classify-output': ClassifyOutputSchema,
  'plan-output': PlanOutputSchema,
  'execute-output': ExecuteOutputLlmSchema,
  'retro-output': RetroOutputSchema,
  'verify': VerifySchema,
  'review-output': ReviewOutputSchema,
  'review': ReviewSchema,
  'run': RunSchema,
} as const;

export function toJsonSchema(schema: z.ZodType): object {
  return z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' });
}
