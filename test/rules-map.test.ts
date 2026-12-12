import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Block 4 of CLAUDE.md: each layer's rules carry a map of what was delivered and the test that guards it.
const rulesDir = new URL('../.claude/rules/', import.meta.url);
const rules = readdirSync(rulesDir)
  .filter((file) => file.endsWith('.md'))
  .map((file) => ({ file, text: readFileSync(new URL(file, rulesDir), 'utf8') }));
const claudeMd = readFileSync(new URL('../CLAUDE.md', import.meta.url), 'utf8');

const mapOf = (text: string) => text.split(/^## Map$/m)[1] ?? '';
const BULLET = /^- .+ \(.+\) → .+ → .+$/;

describe('subsystem map in .claude/rules', () => {
  it('every rules file is path-scoped and maps at least one feature in the bullet format', () => {
    expect(rules.length).toBeGreaterThan(0);
    for (const { file, text } of rules) {
      expect(text, file).toMatch(/^---\npaths:\n/);
      expect(mapOf(text).split('\n').filter((line) => BULLET.test(line)).length, file).toBeGreaterThan(0);
    }
  });

  it('maps each of the nine architecture invariants exactly once', () => {
    const ids = rules.flatMap(({ text }) => [...mapOf(text).matchAll(/^- Invariant (\d):/gm)].map((m) => m[1]));
    expect(ids.sort()).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9']);
  });

  it('cites only tests that exist', () => {
    const cited = rules.flatMap(({ text }) => text.match(/test\/[\w.-]+\.test\.ts/g) ?? []);
    expect(cited.length).toBeGreaterThan(0);
    expect(cited.filter((path) => !existsSync(new URL(`../${path}`, import.meta.url)))).toEqual([]);
  });

  it('lists every rules file in block 4 of CLAUDE.md', () => {
    expect(rules.map(({ file }) => file).filter((file) => !claudeMd.includes(`\`${file}\``))).toEqual([]);
  });
});
