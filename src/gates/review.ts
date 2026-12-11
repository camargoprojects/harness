import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  PlanOutputSchema,
  RequestSchema,
  ReviewOutputSchema,
  VerifySchema,
  parseArtifact,
  toJsonSchema,
  type Finding,
  type PlanOutput,
  type Review,
  type ReviewTarget,
  type ReviewOutput,
  type Verify,
} from '../config/schemas.js';
import { flavorRef } from '../config/flavor.js';
import type { GateHandler } from '../maestro/engine.js';
import type { RunStore } from '../maestro/run-store.js';
import { changedFiles, diffAgainstBase, diffStats } from '../maestro/workspace.js';
import { callClaude, callOutcome, failureReason, type GateDeps } from './llm.js';
import { raisedMode, reviewDepth } from './mode.js';

const MAX_DIFF_CHARS = 60_000;
const BLOCKING = new Set<Finding['severity']>(['blocker', 'major']);

const squash = (text: string) => text.replace(/\s+/g, ' ').trim();

// A finding survives only if it points at a changed file, at lines that exist, quoting text that is really there.
export function evidenceProblem(finding: Finding, worktree: string, changed: Set<string>): string | null {
  if (!changed.has(finding.file)) return 'file not in the diff';
  const path = join(worktree, finding.file);
  if (!existsSync(path)) return 'file does not exist';
  const lines = readFileSync(path, 'utf8').split('\n');
  const [start = 0, end = 0] = finding.lines;
  if (end > lines.length) return `lines ${start}-${end} beyond end of file (${lines.length})`;
  // Allow a small margin: models are often off by a few lines.
  const window = lines.slice(Math.max(0, start - 4), Math.min(lines.length, end + 3)).join('\n');
  if (!squash(window).includes(squash(finding.quote))) return 'quote not found at the given lines';
  return null;
}

export type Criterion = PlanOutput['acceptance_criteria'][number];

// The plan's criteria; without a plan (review-only), the ones given with --acceptance.
// The user's criteria when the request has them: criteria the planner added are guidance for the executor,
// not grounds to fail a review (eval M2-11: an invented "tests go in file X" failed a correct run).
export function acceptanceCriteria(store: RunStore, runId: string, requested: string[]): Criterion[] {
  if (requested.length) return requested.map((text, i) => ({ id: `AC-${i + 1}`, text }));
  try {
    return parseArtifact(PlanOutputSchema, store.readArtifact(runId, 'plan.json'), 'plan.json').acceptance_criteria;
  } catch {
    return [];
  }
}

export interface ReviewDecision {
  pass: boolean;
  blocking: Finding[];
  uncovered: string[];
  discarded: { id: string; reason: string }[];
}

export function decide(output: ReviewOutput, criteria: Criterion[], verify: Verify, worktree: string, changed: string[]): ReviewDecision {
  const changedSet = new Set(changed);
  const discarded: ReviewDecision['discarded'] = [];
  const valid = output.findings.filter((finding) => {
    const problem = evidenceProblem(finding, worktree, changedSet);
    if (problem) discarded.push({ id: finding.id, reason: problem });
    return !problem;
  });
  const blocking = valid.filter((f) => BLOCKING.has(f.severity));
  const covered = new Set(output.criteria_coverage.filter((c) => c.status === 'covered').map((c) => c.id));
  const uncovered = criteria.map((c) => c.id).filter((id) => !covered.has(id));
  return { pass: verify.all_green && blocking.length === 0 && uncovered.length === 0, blocking, uncovered, discarded };
}

export function reviewFingerprint(finding: Finding): string {
  return `${finding.rubric_id}|${finding.file}`;
}

export function reviewPrompt(args: {
  request: string;
  criteria: Criterion[];
  verify: Verify;
  diff: string;
  target?: ReviewTarget;
  rubric: string;
}): string {
  const diff =
    args.diff.length > MAX_DIFF_CHARS
      ? `${args.diff.slice(0, MAX_DIFF_CHARS)}\n[diff truncated; read the files for the rest]`
      : args.diff;
  return [
    'Review this change.',
    '',
    '## Original request',
    args.request,
    '',
    '## Acceptance criteria',
    ...(args.criteria.length ? args.criteria.map((c) => `- ${c.id}: ${c.text}`) : ['(none given: review for correctness against the request and the rubric)']),
    '',
    '## Deterministic checks',
    ...args.verify.checks.map((c) => `- ${c.id}: ${c.status}`),
    '',
    '## Rubric',
    '```yaml',
    args.rubric.trim(),
    '```',
    '',
    args.target === 'worktree' ? '## Changes against the base branch (commits and uncommitted files on disk)' : '## Diff against the base branch',
    '```diff',
    diff,
    '```',
  ].join('\n');
}

export function reviewGate(deps: GateDeps): GateHandler {
  return async (ctx) => {
    const { run, store } = ctx;
    const request = parseArtifact(RequestSchema, store.readArtifact(run.run_id, 'request.json'), 'request.json');
    const criteria = acceptanceCriteria(store, run.run_id, request.acceptance);
    const verify = parseArtifact(VerifySchema, store.readArtifact(run.run_id, 'verify.json'), 'verify.json');
    const rubric = readFileSync(join(deps.flavor.dir, deps.flavor.review.rubric), 'utf8');
    const target = run.target ?? 'commits';
    const changed = changedFiles(run.worktree, run.base, target);

    // D21, second moment: the real diff decides how deep the review goes; mode and depth only go up.
    const depth = reviewDepth(run, diffStats(run.worktree, run.base, target));
    run.review_depth = depth;
    const mode = raisedMode(run.mode, depth.depth);
    if (mode !== run.mode) {
      run.mode = mode;
      run.mode_reason = `raised after execute: ${depth.reason}`;
      store.appendEvent(run.run_id, 'mode.decided', { mode, reason: run.mode_reason, source: 'diff' }, 'review');
    }
    if (depth.depth === 'skip') return { result: 'pass', skipped: true };

    // Fresh session on purpose: the reviewer never sees the executor's conversation.
    const call = await callClaude(ctx, deps, {
      gate: 'review',
      ...(depth.depth === 'deep' ? { model: deps.config.review_deep_model } : {}),
      prompt: reviewPrompt({ request: request.prompt, criteria, verify, diff: diffAgainstBase(run.worktree, run.base, target), target, rubric }),
      jsonSchema: toJsonSchema(ReviewOutputSchema),
      files: changed,
    });
    const base = callOutcome(call);
    if (!call.result.ok) return { ...base, result: 'blocked', reason: failureReason('review', call.result) };

    const parsed = ReviewOutputSchema.safeParse(call.result.structuredOutput);
    if (!parsed.success) return { ...base, result: 'blocked', reason: 'Reviewer returned an invalid review' };

    const decision = decide(parsed.data, criteria, verify, run.worktree, changed);
    const iteration = run.gates.review?.attempts ?? 1;
    const review: Review = {
      run_id: run.run_id,
      iteration,
      reviewer: { model: call.model, rubric: flavorRef(deps.flavor) },
      criteria_coverage: parsed.data.criteria_coverage,
      findings: parsed.data.findings.filter((f) => !decision.discarded.some((d) => d.id === f.id)),
    };
    store.writeArtifact(run.run_id, `review-${iteration}.json`, review);
    store.writeArtifact(run.run_id, 'review.json', review);
    store.appendEvent(
      run.run_id,
      'artifact.written',
      { name: 'review.json', pass: decision.pass, blocking: decision.blocking.length, uncovered: decision.uncovered, discarded: decision.discarded },
      'review',
    );

    run.loop.fingerprints = [
      ...run.loop.fingerprints.filter((fp) => !fp.startsWith(`r${iteration}:`)),
      ...[...new Set(decision.blocking.map(reviewFingerprint))].map((fp) => `r${iteration}:${fp}`),
      ...decision.uncovered.map((id) => `r${iteration}:uncovered|${id}`),
    ];
    return { ...base, result: decision.pass ? 'pass' : 'fail', artifacts: ['review.json', `review-${iteration}.json`] };
  };
}
