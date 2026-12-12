import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  PlanOutputSchema,
  RequestSchema,
  ReviewSchema,
  VerifySchema,
  parseArtifact,
  type PlanOutput,
  type Request,
  type Review,
  type Run,
  type Verify,
} from '../config/schemas.js';
import type { GateHandler } from '../maestro/engine.js';
import { git } from '../maestro/workspace.js';

export type GhFn = (cwd: string, args: string[]) => string;

export const gh: GhFn = (cwd, args) =>
  execFileSync('gh', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function readOptional<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}

type IssueRef = NonNullable<Request['issue']>;

export function prTitle(plan: PlanOutput | undefined, run: Run, issue?: IssueRef): string {
  const text = issue?.title ?? plan?.summary.split(/(?<=\.)\s/)[0] ?? run.branch;
  return text.length > 72 ? `${text.slice(0, 69)}...` : text;
}

export function prBody(run: Run, plan?: PlanOutput, verify?: Verify, review?: Review, escalation?: string, issue?: IssueRef): string {
  const lines = [`Orchestrator run \`${run.run_id}\` (${run.pipeline}, flavor ${run.flavor}, mode ${run.mode}).`, ''];
  // GitHub closes the issue when this PR is merged into the default branch.
  if (issue) lines.push(`Closes #${issue.number}.`, '');
  if (plan) lines.push('## Summary', plan.summary, '');
  if (plan) {
    lines.push('## Acceptance criteria');
    for (const criterion of plan.acceptance_criteria) {
      const coverage = review?.criteria_coverage.find((c) => c.id === criterion.id);
      const mark = coverage?.status === 'covered' ? 'x' : ' ';
      lines.push(`- [${mark}] ${criterion.id}: ${criterion.text}${coverage?.evidence ? ` (${coverage.evidence})` : ''}`);
    }
    lines.push('');
  }
  if (verify) {
    lines.push('## Checks', ...verify.checks.map((c) => `- ${c.id}: ${c.status}`), '');
  }
  if (run.review_depth) {
    const label = run.review_depth.depth === 'skip' ? 'skipped' : run.review_depth.depth;
    lines.push('## Review', `- ${label}: ${run.review_depth.reason}`, '');
  }
  const pending = review?.findings.filter((f) => f.severity === 'blocker' || f.severity === 'major') ?? [];
  if (run.draft) {
    lines.push('## Pending (delivered as draft)');
    if (escalation) lines.push(`- Escalation: ${escalation}`);
    lines.push(...pending.map((f) => `- ${f.id} [${f.severity}] ${f.file}:${f.lines[0]}: ${f.problem}`), '');
  }
  lines.push('## Cost', '| Gate | Model | Cost (USD) |', '|---|---|---|');
  for (const [gate, state] of Object.entries(run.gates)) {
    if (state && state.cost_usd > 0) lines.push(`| ${gate} | ${state.model ?? '-'} | ${state.cost_usd.toFixed(3)} |`);
  }
  lines.push(`| **total** | | **${run.budget.spent_usd.toFixed(3)}** |`);
  return lines.join('\n');
}

export function planDoc(plan: PlanOutput, request: string): string {
  const lines = ['# Plan', '', `> ${request}`, '', '## Summary', plan.summary, '', '## Acceptance criteria'];
  lines.push(...plan.acceptance_criteria.map((c) => `- ${c.id}: ${c.text}`), '');
  for (const s of plan.subtasks) {
    lines.push(`## ${s.id}: ${s.goal}`, '', `- Files to change: ${s.files_to_change.join(', ')}`);
    if (s.context_files.length) lines.push(`- Context: ${s.context_files.join(', ')}`);
    if (s.do_not_touch.length) lines.push(`- Do not touch: ${s.do_not_touch.join(', ')}`);
    lines.push(`- Verify: \`${s.verify_cmd}\``, '', '### Steps', ...s.steps.map((step, i) => `${i + 1}. ${step}`), '');
    lines.push('### Acceptance', ...s.acceptance.map((a) => `- ${a}`), '');
  }
  if (plan.risks.length) lines.push('## Risks', ...plan.risks.map((r) => `- ${r}`), '');
  return lines.join('\n');
}

export function reviewReport(run: Run, verify?: Verify, review?: Review, discarded = 0): string {
  const pass = run.gates.review?.result === 'pass';
  // "error" means the check could not run (missing tool or dependencies), which says nothing about the code.
  const errored = verify?.checks.filter((c) => c.status === 'error') ?? [];
  const otherwiseClean =
    !verify?.checks.some((c) => c.status === 'fail') &&
    !verify?.tests_modified.length &&
    !review?.findings.some((f) => f.severity === 'blocker' || f.severity === 'major') &&
    !!review?.criteria_coverage.every((c) => c.status === 'covered');
  const verdict = pass ? 'pass' : errored.length && otherwiseClean ? 'inconclusive (some checks could not run)' : 'changes requested';
  const scope = run.target === 'worktree' ? ' (working tree: commits and uncommitted changes)' : '';
  const lines = ['# Review report', '', `Base \`${run.base}\`, branch \`${run.branch}\`${scope}, flavor ${run.flavor}.`, ''];
  lines.push(`**Verdict: ${verdict}**`, '');
  if (verify) lines.push('## Checks', ...verify.checks.map((c) => `- ${c.id}: ${c.status}`), '');
  if (errored.length) {
    lines.push('## Checks that could not run', 'Install the project dependencies (e.g. `npm ci`) and run the review again.');
    lines.push(...errored.map((c) => `- ${c.id} (\`${c.command}\`): ${(c.failures[0]?.message ?? '').split('\n')[0]!.slice(0, 160)}`), '');
  }
  if (verify?.tests_modified.length) lines.push('## Existing tests modified', ...verify.tests_modified.map((t) => `- ${t}`), '');
  if (verify?.project_modified?.length) lines.push('## Project harness settings changed (.orchestrator/)', ...verify.project_modified.map((t) => `- ${t}`), '');
  if (review?.criteria_coverage.length) {
    lines.push('## Acceptance criteria', ...review.criteria_coverage.map((c) => `- [${c.status === 'covered' ? 'x' : ' '}] ${c.id}${c.evidence ? ` (${c.evidence})` : ''}`), '');
  }
  lines.push('## Findings');
  if (!review?.findings.length) lines.push('- None.');
  for (const f of review?.findings ?? []) {
    lines.push(`- ${f.id} [${f.severity}] ${f.file}:${f.lines[0]}-${f.lines[1]} (${f.rubric_id}): ${f.problem}`, `  - Fix: ${f.suggested_fix}`);
  }
  if (discarded) lines.push('', `${discarded} finding(s) discarded for invalid evidence.`);
  lines.push('', `Cost: US$ ${run.budget.spent_usd.toFixed(3)}`);
  return lines.join('\n');
}

function completeLocal(ctx: Parameters<GateHandler>[0], name: string, content: string) {
  const { run, store } = ctx;
  const path = store.writeText(run.run_id, name, content);
  const delivery = { strategy: ctx.def.strategy, path, pushed: false, pr_url: null };
  store.writeArtifact(run.run_id, 'delivery.json', delivery);
  store.appendEvent(run.run_id, 'delivery.completed', delivery, 'deliver');
  return { result: 'ok' as const, artifacts: [name, 'delivery.json'] };
}

// Push + PR, idempotent: an existing open PR for the branch is reused, never duplicated.
export function deliverGate(ghFn: GhFn = gh): GateHandler {
  return async (ctx) => {
    const { run, store } = ctx;
    const plan = readOptional(() => parseArtifact(PlanOutputSchema, store.readArtifact(run.run_id, 'plan.json'), 'plan'));
    const verify = readOptional(() => parseArtifact(VerifySchema, store.readArtifact(run.run_id, 'verify.json'), 'verify'));
    const review = readOptional(() => parseArtifact(ReviewSchema, store.readArtifact(run.run_id, 'review.json'), 'review'));

    if (ctx.def.strategy === 'plan_doc') {
      if (!plan) throw new Error('plan_doc delivery needs plan.json');
      const request = parseArtifact(RequestSchema, store.readArtifact(run.run_id, 'request.json'), 'request.json');
      return completeLocal(ctx, 'plan.md', planDoc(plan, request.prompt));
    }
    if (ctx.def.strategy === 'review_report') {
      const discarded = store
        .readEvents(run.run_id)
        .filter((e) => e.type === 'artifact.written' && e.data.name === 'review.json')
        .at(-1)?.data.discarded;
      return completeLocal(ctx, 'review-report.md', reviewReport(run, verify, review, Array.isArray(discarded) ? discarded.length : 0));
    }

    const remote = readOptional(() => git(run.worktree, ['remote', 'get-url', 'origin']));
    if (!remote) {
      const delivery = { branch: run.branch, pushed: false, pr_url: null, note: 'No "origin" remote; the branch was kept locally.' };
      store.writeArtifact(run.run_id, 'delivery.json', delivery);
      store.appendEvent(run.run_id, 'delivery.completed', delivery, 'deliver');
      return { result: 'ok', artifacts: ['delivery.json'] };
    }

    git(run.worktree, ['push', '-u', 'origin', run.branch]);
    const existing = JSON.parse(ghFn(run.worktree, ['pr', 'list', '--head', run.branch, '--state', 'open', '--json', 'url'])) as { url: string }[];
    let url = existing[0]?.url;
    if (!url) {
      const dir = mkdtempSync(join(tmpdir(), 'orc-pr-'));
      try {
        const bodyFile = join(dir, 'body.md');
        const escalation = store
          .readEvents(run.run_id)
          .filter((e) => e.type === 'escalation.raised')
          .at(-1)?.data.reason;
        const issue = readOptional(() => parseArtifact(RequestSchema, store.readArtifact(run.run_id, 'request.json'), 'request.json'))?.issue;
        writeFileSync(bodyFile, prBody(run, plan, verify, review, typeof escalation === 'string' ? escalation : undefined, issue));
        const args = ['pr', 'create', '--base', run.base, '--head', run.branch, '--title', prTitle(plan, run, issue), '--body-file', bodyFile];
        if (run.draft) args.push('--draft');
        url = ghFn(run.worktree, args).split('\n').pop()!;
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }

    const delivery = { branch: run.branch, pushed: true, pr_url: url, draft: run.draft ?? false };
    store.writeArtifact(run.run_id, 'delivery.json', delivery);
    store.appendEvent(run.run_id, 'delivery.completed', delivery, 'deliver');
    return { result: 'ok', artifacts: ['delivery.json'] };
  };
}
