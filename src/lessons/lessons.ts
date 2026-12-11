import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { basename, join, matchesGlob } from 'node:path';
import { parse, stringify } from 'yaml';
import type { z } from 'zod';
import { LessonMetaSchema, parseArtifact } from '../config/schemas.js';
import { git } from '../maestro/workspace.js';

export { LessonMetaSchema };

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

// A Markdown file with YAML frontmatter: the parsed frontmatter and the trimmed body.
export function splitFrontmatter(path: string, text: string): { data: unknown; body: string } {
  const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text);
  if (!match) throw new Error(`${path}: missing YAML frontmatter`);
  return { data: parse(match[1]!), body: match[2]!.trim() };
}

export function parseLesson(path: string, text: string): Lesson {
  const { data, body } = splitFrontmatter(path, text);
  return { id: basename(path, '.md'), path, meta: parseArtifact(LessonMetaSchema, data, path), body };
}

export function readLesson(path: string): Lesson {
  return parseLesson(path, readFileSync(path, 'utf8'));
}

export function lessonText(lesson: Pick<Lesson, 'meta' | 'body'>): string {
  return `---\n${stringify(lesson.meta).trim()}\n---\n${lesson.body}\n`;
}

function writeLesson(path: string, lesson: Pick<Lesson, 'meta' | 'body'>): void {
  writeFileSync(path, lessonText(lesson));
}

export const REPO_LESSONS_DIR = '.orchestrator/lessons';

// Active lessons committed in the repository at `ref`; the developer's checkout is never read, so a
// lesson changes only through a reviewed commit.
export function readRepoLessons(repo: string, ref: string): Lesson[] {
  let names: string;
  try {
    names = git(repo, ['ls-tree', '--name-only', `${ref}:${REPO_LESSONS_DIR}`]);
  } catch {
    return [];
  }
  return names
    .split('\n')
    .filter((name) => name.endsWith('.md'))
    .map((name) => {
      const path = `${REPO_LESSONS_DIR}/${name}`;
      return parseLesson(path, git(repo, ['show', `${ref}:${path}`]));
    })
    .filter((l) => l.meta.status === 'active')
    .map((l) => ({ ...l, meta: { ...l.meta, scope: 'repo' } }));
}

export function listLessons(home: string, status: LessonStatus): Lesson[] {
  const dir = statusDir(home, status);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.md'))
    .sort()
    .map((f) => readLesson(join(dir, f)));
}

export function findLesson(home: string, id: string, from: LessonStatus[]): Lesson {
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
  // Repository lessons come only from this run's repository snapshot.
  if (meta.scope === 'global' || meta.scope === 'repo') return true;
  if (meta.scope === 'project') return meta.repo === q.repo;
  return meta.scope === `flavor:${q.flavorId}`;
}

export interface LessonMatch {
  globs: { glob: string; file: string }[];
  keywords: string[];
}

export interface ScopeRule {
  globs: string[];
  keywords: string[];
}

const matches = (meta: LessonMeta, q: SelectionQuery) => scopeMatches(meta.applies_when, q);
const matchScore = (meta: LessonMeta, q: SelectionQuery) => scopeScore(meta.applies_when, q);

// Which of a rule's globs match the task's files and which keywords appear in its text.
export function scopeMatches(when: ScopeRule | undefined, q: Pick<SelectionQuery, 'files' | 'text'>): LessonMatch {
  const text = q.text.toLowerCase();
  const globs = (when?.globs ?? []).flatMap((glob) => {
    const file = q.files.find((f) => matchesGlob(f, glob));
    return file ? [{ glob, file }] : [];
  });
  return { globs, keywords: (when?.keywords ?? []).filter((k) => text.includes(k.toLowerCase())) };
}

// A rule must match a file or a keyword (files weigh double); an empty rule always applies.
export function scopeScore(when: ScopeRule | undefined, q: Pick<SelectionQuery, 'files' | 'text'>): number | undefined {
  if (!when || (!when.globs.length && !when.keywords.length)) return 0;
  const m = scopeMatches(when, q);
  return m.globs.length + m.keywords.length > 0 ? 2 * m.globs.length + m.keywords.length : undefined;
}

export type LessonDecision = 'loaded' | 'other_gate' | 'no_match' | 'over_cap';
export interface LessonExplanation extends LessonMatch {
  id: string;
  title: string;
  decision: LessonDecision;
}

// Why each active lesson in scope was or was not given to a gate (shown in the panel's context view).
export function explainSelection(lessons: Lesson[], q: SelectionQuery, selected: Lesson[]): LessonExplanation[] {
  const chosen = new Set(selected.map((l) => l.id));
  return lessons
    .filter((l) => l.meta.status === 'active' && inScope(l.meta, q))
    .map((l) => {
      const decision: LessonDecision = chosen.has(l.id)
        ? 'loaded'
        : !l.meta.gates.includes(q.gate as LessonMeta['gates'][number])
          ? 'other_gate'
          : matchScore(l.meta, q) === undefined
            ? 'no_match'
            : 'over_cap';
      return { id: l.id, title: l.meta.title, decision, ...matches(l.meta, q) };
    });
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

// Repository lessons are committed files: their counters are not written back.
export function markLoaded(lessons: Lesson[]): void {
  for (const l of lessons.filter((x) => x.meta.scope !== 'repo')) {
    writeLesson(l.path, { meta: { ...l.meta, counters: { ...l.meta.counters, loaded: l.meta.counters.loaded + 1 } }, body: l.body });
  }
}
