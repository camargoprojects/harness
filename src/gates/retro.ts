import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  RetroOutputSchema,
  ReviewSchema,
  VerifySchema,
  parseArtifact,
  toJsonSchema,
  type LessonProposal,
  type Run,
} from '../config/schemas.js';
import type { GateHandler } from '../maestro/engine.js';
import type { RunStore } from '../maestro/run-store.js';
import { slugify } from '../maestro/workspace.js';
import { callClaude, callOutcome, type GateDeps } from './llm.js';

const MIN_BUDGET_USD = 0.02;

export function needsRetro(run: Run): boolean {
  return run.loop.fix_iterations > 0 || run.loop.fingerprints.length > 0;
}

function collectProblems(run: Run, store: RunStore): string[] {
  const lines: string[] = [];
  for (let i = 1; i <= (run.gates.verify?.attempts ?? 0); i++) {
    try {
      const verify = parseArtifact(VerifySchema, store.readArtifact(run.run_id, `verify-${i}.json`), 'verify');
      for (const check of verify.checks.filter((c) => c.status !== 'pass')) {
        lines.push(`- verify #${i}, check ${check.id}: ${check.failures.map((f) => f.message).join(' | ')}`);
      }
    } catch {
      // missing iteration: nothing to report
    }
  }
  for (let i = 1; i <= (run.gates.review?.attempts ?? 0); i++) {
    try {
      const review = parseArtifact(ReviewSchema, store.readArtifact(run.run_id, `review-${i}.json`), 'review');
      for (const f of review.findings.filter((x) => x.severity === 'blocker' || x.severity === 'major')) {
        lines.push(`- review #${i}, ${f.rubric_id} ${f.file}: ${f.problem}`);
      }
    } catch {
      // missing iteration: nothing to report
    }
  }
  for (const event of store.readEvents(run.run_id).filter((e) => e.type === 'escalation.raised')) {
    lines.push(`- escalation: ${String(event.data.reason)}`);
  }
  return lines;
}

export function lessonMarkdown(lesson: LessonProposal, run: Run, flavorId: string, date: string): string {
  const scope = lesson.scope === 'flavor' ? `flavor:${flavorId}` : 'project';
  return [
    '---',
    `title: ${JSON.stringify(lesson.title)}`,
    `scope: ${scope}`,
    `repo: ${JSON.stringify(run.repo)}`,
    `gates: [${lesson.gates.join(', ')}]`,
    'status: candidate',
    `evidence: { runs: ["${run.run_id}"] }`,
    'counters: { loaded: 0, helpful: 0, harmful: 0 }',
    `created: ${date}`,
    '---',
    `**Rule:** ${lesson.rule}`,
    `**Why:** ${lesson.why}`,
    ...(lesson.example ? [`**Example:** ${lesson.example}`] : []),
    '',
  ].join('\n');
}

// Runs only when something went wrong; never blocks delivery.
export function retroGate(deps: GateDeps & { home: string }): GateHandler {
  return async (ctx) => {
    const { run, store } = ctx;
    const remaining = run.budget.limit_usd - run.budget.spent_usd;
    if (!needsRetro(run) || remaining < MIN_BUDGET_USD) return { result: 'ok', skipped: true };

    const problems = collectProblems(run, store);
    const call = await callClaude(ctx, deps, {
      gate: 'retro',
      prompt: ['What went wrong in this run:', ...problems].join('\n'),
      jsonSchema: toJsonSchema(RetroOutputSchema),
    });
    const base = callOutcome(call);
    const parsed = RetroOutputSchema.safeParse(call.result.structuredOutput);
    if (!call.result.ok || !parsed.success) return { ...base, result: 'ok', skipped: true };

    const dir = join(deps.home, 'lessons', 'candidates');
    mkdirSync(dir, { recursive: true });
    const date = new Date().toISOString().slice(0, 10);
    const files = parsed.data.lessons.map((lesson, i) => {
      const file = join(dir, `${run.run_id}-${i + 1}-${slugify(lesson.title)}.md`);
      writeFileSync(file, lessonMarkdown(lesson, run, deps.flavor.id, date));
      store.appendEvent(run.run_id, 'lesson.proposed', { title: lesson.title, file }, 'retro');
      return file;
    });
    return { ...base, result: 'ok', artifacts: files };
  };
}
