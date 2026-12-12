import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { renderSchemaFile } from '../src/config/export-schemas.js';
import {
  ArtifactError,
  PlanOutputSchema,
  RequestSchema,
  ReviewSchema,
  RunSchema,
  VerifySchema,
  exportedSchemas,
  parseArtifact,
} from '../src/config/schemas.js';

function fixture(name: string): Record<string, unknown> {
  return JSON.parse(readFileSync(new URL(`./fixtures/artifacts/${name}.json`, import.meta.url), 'utf8'));
}

describe('valid fixtures', () => {
  it.each([
    ['request', RequestSchema],
    ['plan-output', PlanOutputSchema],
    ['verify', VerifySchema],
    ['review', ReviewSchema],
    ['run', RunSchema],
  ] as const)('%s parses', (name, schema) => {
    expect(() => parseArtifact(schema, fixture(name), name)).not.toThrow();
  });

  it('fills request defaults', () => {
    const request = parseArtifact(RequestSchema, fixture('request'), 'request');
    expect(request.base).toBe('main');
    expect(request.acceptance).toEqual([]);
  });
});

describe('invalid artifacts fail with readable errors', () => {
  it('rejects a subtask without verify_cmd and names the path', () => {
    const plan = fixture('plan-output') as { subtasks: Record<string, unknown>[] };
    delete plan.subtasks[0]!.verify_cmd;
    expect(() => parseArtifact(PlanOutputSchema, plan, 'plan')).toThrow(/subtasks\[0\]\.verify_cmd/);
  });

  it('rejects duplicated subtask ids', () => {
    const plan = fixture('plan-output') as { subtasks: { id: string }[] };
    plan.subtasks[1]!.id = 'S1';
    expect(() => parseArtifact(PlanOutputSchema, plan, 'plan')).toThrow(/subtask ids must be unique/);
  });

  it('rejects all_green inconsistent with the checks', () => {
    const verify = { ...fixture('verify'), all_green: true };
    expect(() => parseArtifact(VerifySchema, verify, 'verify')).toThrow(/all_green/);
  });

  it('rejects all_green when a test file was modified', () => {
    const verify = {
      all_green: true,
      checks: [{ id: 'test', command: 'npm test', status: 'pass', duration_ms: 1, failures: [] }],
      tests_modified: ['test/health.test.ts'],
    };
    expect(() => parseArtifact(VerifySchema, verify, 'verify')).toThrow(/all_green/);
  });

  it('rejects a finding with an inverted line range', () => {
    const review = fixture('review') as { findings: { lines: number[] }[] };
    review.findings[0]!.lines = [14, 10];
    expect(() => parseArtifact(ReviewSchema, review, 'review')).toThrow(/start <= end/);
  });

  it('rejects an unknown run status', () => {
    const run = { ...fixture('run'), status: 'sleeping' };
    expect(() => parseArtifact(RunSchema, run, 'run')).toThrow(ArtifactError);
  });

  it('prefixes the error with the artifact name', () => {
    expect(() => parseArtifact(RunSchema, {}, 'run.json')).toThrow(/^Invalid run\.json:/);
  });
});

describe('exported JSON Schemas', () => {
  it.each(Object.entries(exportedSchemas))('schemas/%s.schema.json is up to date', (name, schema) => {
    const onDisk = readFileSync(new URL(`../schemas/${name}.schema.json`, import.meta.url), 'utf8');
    expect(onDisk, 'run `npm run schemas` to regenerate').toBe(renderSchemaFile(schema));
  });

  it('LLM-facing schemas require every field', () => {
    const plan = JSON.parse(renderSchemaFile(PlanOutputSchema)) as { required: string[] };
    expect(plan.required).toEqual(['summary', 'acceptance_criteria', 'subtasks', 'risks']);
  });

  // Haiku 5.5 dropped the fields that came after a long summary; free text goes last.
  it('the executor report asks for the short fields before the summary', () => {
    const exec = JSON.parse(renderSchemaFile(exportedSchemas['execute-output'])) as { properties: object };
    expect(Object.keys(exec.properties)).toEqual(['status', 'blocked_reason', 'options', 'files_changed', 'summary']);
  });

  // claude 2.1.148 silently drops the StructuredOutput tool for schemas using tuples ("prefixItems").
  it.each(['classify-output', 'plan-output', 'execute-output', 'review-output', 'retro-output'] as const)(
    '%s avoids JSON Schema keywords claude --json-schema rejects',
    (name) => {
      expect(renderSchemaFile(exportedSchemas[name])).not.toContain('prefixItems');
    },
  );
});
