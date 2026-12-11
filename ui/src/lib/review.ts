import type { Finding, Review } from '../../../src/config/schemas.js';

const number = (name: string) => Number(/-(\d+)\.json$/.exec(name)?.[1] ?? 0);

// Per-iteration copies (review-1.json, review-2.json...) in order; the plain file when there are none.
export function iterationFiles(names: string[], prefix: 'review' | 'verify'): string[] {
  const numbered = names.filter((n) => new RegExp(`^${prefix}-\\d+\\.json$`).test(n)).sort((a, b) => number(a) - number(b));
  return numbered.length ? numbered : names.filter((n) => n === `${prefix}.json`);
}

export type TaggedFinding = Finding & { iteration: number; resolved: boolean };

// A finding from an earlier review is resolved when the last review has none with the same rubric item and file.
export function tagFindings(reviews: Pick<Review, 'iteration' | 'findings'>[]): TaggedFinding[] {
  const last = reviews.reduce((max, r) => Math.max(max, r.iteration), 0);
  const open = new Set(reviews.filter((r) => r.iteration === last).flatMap((r) => r.findings.map((f) => `${f.rubric_id}|${f.file}`)));
  return reviews.flatMap((r) =>
    r.findings.map((f) => ({ ...f, iteration: r.iteration, resolved: r.iteration < last && !open.has(`${f.rubric_id}|${f.file}`) })),
  );
}

export const SEVERITY_LABEL: Record<Finding['severity'], string> = { blocker: 'BLOCKER', major: 'MAJOR', minor: 'MINOR', nit: 'NIT' };
export const blocking = (f: Pick<Finding, 'severity'>) => f.severity === 'blocker' || f.severity === 'major';
