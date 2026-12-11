import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Run } from '../src/config/schemas.js';
import { lessonMarkdown } from '../src/gates/retro.js';
import {
  approveLesson,
  explainSelection,
  lessonsSection,
  listLessons,
  markLoaded,
  readLesson,
  retireLesson,
  selectLessons,
  type Lesson,
  type LessonMeta,
} from '../src/lessons/lessons.js';

const query = { gate: 'execute', flavorId: 'node', repo: '/r', files: ['src/a.test.ts'], text: 'Add a debounce helper' };

function lesson(id: string, meta: Partial<LessonMeta> = {}, body = 'Rule text.'): Lesson {
  return {
    id,
    path: `/x/${id}.md`,
    body,
    meta: {
      title: id,
      scope: 'flavor:node',
      gates: ['execute'],
      status: 'active',
      evidence: { runs: ['0001'] },
      counters: { loaded: 0, helpful: 0, harmful: 0 },
      created: '2026-12-01',
      ...meta,
    },
  };
}

describe('selectLessons', () => {
  it('filters by status, gate and scope', () => {
    const picked = selectLessons(
      [
        lesson('ok'),
        lesson('candidate', { status: 'candidate' }),
        lesson('other-gate', { gates: ['review'] }),
        lesson('other-flavor', { scope: 'flavor:angular' }),
        lesson('this-repo', { scope: 'project', repo: '/r' }),
        lesson('other-repo', { scope: 'project', repo: '/other' }),
        lesson('global', { scope: 'global' }),
      ],
      query,
    );
    expect(picked.map((l) => l.id).sort()).toEqual(['global', 'ok', 'this-repo']);
  });

  it('applies_when must match; glob hits rank above keyword hits, then helpful - harmful, then recency', () => {
    const picked = selectLessons(
      [
        lesson('no-match', { applies_when: { globs: ['**/*.sql'], keywords: ['billing'] } }),
        lesson('always'),
        lesson('keyword', { applies_when: { globs: [], keywords: ['Debounce'] } }),
        lesson('glob', { applies_when: { globs: ['**/*.test.ts'], keywords: [] } }),
        lesson('always-helpful', { counters: { loaded: 3, helpful: 2, harmful: 0 } }),
        lesson('always-newer', { created: '2026-12-09' }),
      ],
      query,
    );
    expect(picked.map((l) => l.id)).toEqual(['glob', 'keyword', 'always-helpful', 'always-newer', 'always']);
  });

  it('keeps at most 8 lessons and 1500 tokens', () => {
    const many = Array.from({ length: 12 }, (_, i) => lesson(`l${i}`));
    expect(selectLessons(many, query)).toHaveLength(8);

    const big = 'x'.repeat(2400); // ~600 tokens each
    const picked = selectLessons([lesson('a', {}, big), lesson('b', {}, big), lesson('c', {}, big), lesson('small')], query);
    expect(picked.map((l) => l.id)).toEqual(['a', 'b', 'small']);
  });

  it('renders a prompt section only when something was selected', () => {
    expect(lessonsSection([])).toBe('');
    expect(lessonsSection([lesson('t', { title: 'Use fake timers' })])).toContain('### Use fake timers\nRule text.');
  });
});

describe('lesson lifecycle', () => {
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'orc-lessons-'));
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  function candidateFromRetro(): string {
    const run = { run_id: '0007', repo: '/r' } as Run;
    const md = lessonMarkdown(
      { title: 'Use fake timers', scope: 'flavor', gates: ['execute', 'fix'], rule: 'Use vi.useFakeTimers().', why: 'Flaky.', example: '' },
      run,
      'node',
      '2026-12-10',
    );
    const dir = join(home, 'lessons', 'candidates');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, '0007-1-use-fake-timers.md'), md);
    return '0007-1-use-fake-timers';
  }

  it('reads what the retro gate writes', () => {
    const id = candidateFromRetro();
    const [read] = listLessons(home, 'candidate');
    expect(read).toMatchObject({ id, meta: { scope: 'flavor:node', status: 'candidate', gates: ['execute', 'fix'] } });
    expect(read!.body).toContain('**Rule:** Use vi.useFakeTimers().');
  });

  it('approve moves a candidate to active with applies_when; markLoaded counts uses', () => {
    const id = candidateFromRetro();
    const active = approveLesson(home, id, { globs: ['**/*.test.ts'], keywords: [] });
    expect(listLessons(home, 'candidate')).toEqual([]);
    expect(readLesson(active.path).meta).toMatchObject({ status: 'active', applies_when: { globs: ['**/*.test.ts'] } });

    markLoaded([active]);
    expect(readLesson(active.path).meta.counters.loaded).toBe(1);
  });

  it('retire keeps the file under retired/ with the reason', () => {
    const id = candidateFromRetro();
    const retired = retireLesson(home, id, 'rejected: too specific');
    expect(existsSync(retired.path)).toBe(true);
    expect(readLesson(retired.path).meta).toMatchObject({ status: 'retired', retired_reason: 'rejected: too specific' });
    expect(() => approveLesson(home, id)).toThrow('not found');
  });
});

describe('explainSelection', () => {
  it('says why each active lesson in scope was or was not given to the gate', () => {
    const lessons = [
      lesson('glob', { applies_when: { globs: ['src/**'], keywords: ['debounce'] } }),
      lesson('always'),
      lesson('review-only', { gates: ['review'] }),
      lesson('sql', { applies_when: { globs: ['**/*.sql'], keywords: [] } }),
      lesson('other-flavor', { scope: 'flavor:python' }),
    ];
    const selected = selectLessons(lessons, query, 1);
    const explained = explainSelection(lessons, query, selected);
    expect(explained.map((l) => [l.id, l.decision])).toEqual([
      ['glob', 'loaded'],
      ['always', 'over_cap'],
      ['review-only', 'other_gate'],
      ['sql', 'no_match'],
    ]);
    expect(explained[0]).toMatchObject({ globs: [{ glob: 'src/**', file: 'src/a.test.ts' }], keywords: ['debounce'] });
  });
});
