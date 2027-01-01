import { describe, expect, it } from 'vitest';
import { commitMessage } from '../src/gates/execute.js';
import { prTitle } from '../src/gates/deliver.js';
import type { PlanOutput, Run } from '../src/config/schemas.js';

const run = { run_id: '0005', branch: 'orc/0005-x', gates: {}, budget: { limit_usd: 2, spent_usd: 0 } } as unknown as Run;
const longTitle = 'Cliente da API do conhecimento com rotas de leitura, escrita e validação de todos os campos do catálogo';

describe('commitMessage: the title is the first sentence, the body is the whole goal', () => {
  it('a short goal keeps its title without ellipsis', () => {
    const message = commitMessage('S1', 'Create the health handler');
    expect(message.split('\n')[0]).toBe('S1: Create the health handler');
    expect(message).not.toContain('...');
    expect(message.split('\n\n')[1]).toBe('Create the health handler');
  });

  it('a long single-sentence goal is cut to 72 characters with ellipsis and keeps the full body', () => {
    const goal =
      'Implement the complete cockpit conversation persistence layer including migration of older runs, validation of every stored artifact and a full retry policy for failed writes.';
    const message = commitMessage('S1', goal);
    const [title] = message.split('\n');
    expect(title).toHaveLength(72);
    expect(title!.endsWith('...')).toBe(true);
    expect(message.slice(message.indexOf('\n\n') + 2)).toBe(goal);
  });

  it('a multi-sentence goal uses only the first sentence as title and the full goal as body', () => {
    const goal = 'Finish and validate the handler. The earlier block was environmental and the checks now pass.';
    const message = commitMessage('S1', goal);
    const [title] = message.split('\n');
    expect(title).toBe('S1: Finish and validate the handler.');
    expect(title!.length).toBeLessThanOrEqual(72);
    expect(message).toContain(`\n\n${goal}`);
  });
});

describe('prTitle never exceeds 72 characters', () => {
  it('cuts a long issue title with ellipsis', () => {
    const issue = { number: 12, title: longTitle, url: 'https://github.com/o/r/issues/12' };
    const title = prTitle(undefined, run, issue);
    expect(title.length).toBeLessThanOrEqual(72);
    expect(title.endsWith('...')).toBe(true);
  });

  it('cuts a long first sentence of the plan summary when there is no issue', () => {
    const plan = {
      summary: 'Wire the cockpit conversation persistence layer across every gate and keep the full history of each run for review.',
      acceptance_criteria: [],
      subtasks: [],
      risks: [],
    } as unknown as PlanOutput;
    const title = prTitle(plan, run);
    expect(title.length).toBeLessThanOrEqual(72);
    expect(title.endsWith('...')).toBe(true);
  });
});
