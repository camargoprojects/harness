import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CLAUDE_MD_MAX_LINES, CLAUDE_MD_MAX_TOKENS } from '../src/cli/doctor.js';
import { estimateTokens } from '../src/lessons/lessons.js';

// Every gate session of a run on the harness loads this file: it keeps the five-block shape
// and the budget the doctor enforces on any target repository.
const text = readFileSync(new URL('../CLAUDE.md', import.meta.url), 'utf8');
const sections = text.split('\n').filter((line) => line.startsWith('## '));

const BLOCKS = [
  '## 1. Toolchain and network',
  '## 2. Git and PRs',
  '## 3. Orchestration',
  '## 4. Subsystem map',
  '## 5. Verification',
];

describe('the harness CLAUDE.md', () => {
  it('has the five blocks, each once and in order', () => {
    expect(sections.filter((section) => BLOCKS.includes(section))).toEqual(BLOCKS);
  });

  it('ends with the verification block', () => {
    expect(sections.at(-1)).toBe('## 5. Verification');
  });

  it('fits the token and line budget the doctor checks', () => {
    expect(estimateTokens(text)).toBeLessThanOrEqual(CLAUDE_MD_MAX_TOKENS);
    expect(text.split('\n').length).toBeLessThanOrEqual(CLAUDE_MD_MAX_LINES);
  });
});
