import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { basename, join, matchesGlob } from 'node:path';
import { parse, stringify } from 'yaml';
import { z } from 'zod';
import { parseArtifact } from '../config/schemas.js';

export const LessonMetaSchema = z.object({
  title: z.string().min(1),
  // project | flavor:<id> | global
  scope: z.string().regex(/^(project|global|flavor:[a-z0-9-]+)$/),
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
export type LessonMeta = z.infer<typeof LessonMetaSchema>;

export interface Lesson {
  id: string;
  path: string;
  meta: LessonMeta;
  body: string;
}

export type LessonStatus = LessonMeta['status'];

export const lessonsRoot = (home: string) => join(home, 'lessons');
const statusDir = (home: string, status: LessonStatus) =>
  join(lessonsRoot(home), status === 'candidate' ? 'candidates' : status);

export function readLesson(path: string): Lesson {
  const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(readFileSync(path, 'utf8'));
  if (!match) throw new Error(`${path}: missing YAML frontmatter`);
  return {
    id: basename(path, '.md'),
    path,
    meta: parseArtifact(LessonMetaSchema, parse(match[1]!), path),
    body: match[2]!.trim(),
  };
}

function writeLesson(path: string, lesson: Pick<Lesson, 'meta' | 'body'>): void {
  writeFileSync(path, `---\n${stringify(lesson.meta).trim()}\n---\n${lesson.body}\n`);
}

export function listLessons(home: string, status: LessonStatus): Lesson[] {
  const dir = statusDir(home, status);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.md'))
    .sort()
    .map((f) => readLesson(join(dir, f)));
}

function findLesson(home: string, id: string, from: LessonStatus[]): Lesson {
  for (const status of from) {
    const path = join(statusDir(home, status), `${id}.md`);
    if (existsSync(path)) return readLesson(path);
  }
  throw new Error(`Lesson "${id}" not found among ${from.join('/')} lessons`);
}

function move(home: string, lesson: Lesson, meta: LessonMeta): Lesson {
  const dir = statusDir(home, meta.status);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${lesson.id}.md`);
  writeLesson(lesson.path, { meta, body: lesson.body });
  renameSync(lesson.path, path);
  return { ...lesson, path, meta };
}

export function approveLesson(home: string, id: string, appliesWhen?: { globs: string[]; keywords: string[] }): Lesson {
  const lesson = findLesson(home, id, ['candidate']);
  return move(home, lesson, { ...lesson.meta, status: 'active', ...(appliesWhen ? { applies_when: appliesWhen } : {}) });
}

// Nothing is deleted: rejected candidates and retired lessons keep their file under retired/.
export function retireLesson(home: string, id: string, reason: string): Lesson {
  const lesson = findLesson(home, id, ['candidate', 'active']);
  return move(home, lesson, { ...lesson.meta, status: 'retired', retired_reason: reason });
}

export interface SelectionQuery {
  gate: string;
  flavorId: string;
  repo: string;
  files: string[];
  text: string;
}

export const MAX_LESSONS = 8;
export const MAX_LESSON_TOKENS = 1500;
// Rough count, good enough for a cap: ~4 characters per token.
export const estimateTokens = (text: string) => Math.ceil(text.length / 4);

function inScope(meta: LessonMeta, q: SelectionQuery): boolean {
  if (meta.scope === 'global') return true;
  if (meta.scope === 'project') return meta.repo === q.repo;
  return meta.scope === `flavor:${q.flavorId}`;
}

// Lessons with applies_when must match a file or a keyword; ones without it always apply.
function matchScore(meta: LessonMeta, q: SelectionQuery): number | undefined {
  const when = meta.applies_when;
  if (!when || (!when.globs.length && !when.keywords.length)) return 0;
  const text = q.text.toLowerCase();
  const globHits = when.globs.filter((g) => q.files.some((f) => matchesGlob(f, g))).length;
  const keywordHits = when.keywords.filter((k) => text.includes(k.toLowerCase())).length;
  return globHits + keywordHits > 0 ? 2 * globHits + keywordHits : undefined;
}

export function selectLessons(lessons: Lesson[], q: SelectionQuery, max = MAX_LESSONS, maxTokens = MAX_LESSON_TOKENS): Lesson[] {
  const ranked = lessons
    .filter((l) => l.meta.status === 'active' && l.meta.gates.includes(q.gate as LessonMeta['gates'][number]) && inScope(l.meta, q))
    .map((l) => ({ l, score: matchScore(l.meta, q) }))
    .filter((x): x is { l: Lesson; score: number } => x.score !== undefined)
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.l.meta.counters.helpful - b.l.meta.counters.harmful - (a.l.meta.counters.helpful - a.l.meta.counters.harmful) ||
        b.l.meta.created.localeCompare(a.l.meta.created),
    );
  const selected: Lesson[] = [];
  let tokens = 0;
  for (const { l } of ranked) {
    if (selected.length >= max) break;
    const cost = estimateTokens(lessonLine(l));
    if (tokens + cost > maxTokens) continue;
    selected.push(l);
    tokens += cost;
  }
  return selected;
}

const lessonLine = (l: Lesson) => `### ${l.meta.title}\n${l.body}`;

export function lessonsSection(lessons: Lesson[]): string {
  if (!lessons.length) return '';
  return ['## Lessons from earlier runs (follow them)', ...lessons.map(lessonLine)].join('\n\n');
}

export function markLoaded(lessons: Lesson[]): void {
  for (const l of lessons) {
    writeLesson(l.path, { meta: { ...l.meta, counters: { ...l.meta.counters, loaded: l.meta.counters.loaded + 1 } }, body: l.body });
  }
}
