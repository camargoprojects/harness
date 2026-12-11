import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { awakeTimeLeft, buildArgs, jsonFromText, runClaude, sleptBetween, type ClaudeBinary, type RunnerOptions } from '../src/runner/gate-runner.js';

const fake = fileURLToPath(new URL('./fixtures/fake-claude.mjs', import.meta.url));
const stream = (name: string) => fileURLToPath(new URL(`./fixtures/streams/${name}.jsonl`, import.meta.url));
const binary = (mode: string): ClaudeBinary => ['node', fake, mode];

const base: RunnerOptions = { cwd: tmpdir(), prompt: 'Read note.txt', model: 'haiku', maxBudgetUsd: 0.05 };

describe('buildArgs', () => {
  it('always isolates settings, MCP and permissions', () => {
    const args = buildArgs(base);
    expect(args.slice(0, 4)).toEqual(['-p', '--output-format', 'stream-json', '--verbose']);
    expect(args).toEqual(expect.arrayContaining(['--setting-sources', 'project,local', '--strict-mcp-config']));
    expect(args).toEqual(expect.arrayContaining(['--permission-mode', 'dontAsk', '--max-budget-usd', '0.05']));
    expect(args).toContain('--exclude-dynamic-system-prompt-sections');
  });

  it('passes optional flags only when set', () => {
    const args = buildArgs({
      ...base,
      jsonSchema: { type: 'object' },
      resume: 'sess-1',
      tools: ['Read', 'Edit'],
      pluginDirs: ['/p/core', '/p/node'],
      advisor: 'opus',
    });
    expect(args).toEqual(expect.arrayContaining(['--json-schema', '{"type":"object"}', '--resume', 'sess-1']));
    expect(args).toEqual(expect.arrayContaining(['--tools', 'Read,Edit', '--advisor', 'opus']));
    expect(args.filter((a) => a === '--plugin-dir')).toHaveLength(2);
    expect(buildArgs(base)).not.toContain('--resume');
  });

  it('passes per-session settings as JSON', () => {
    const args = buildArgs({ ...base, settings: { enabledPlugins: { 'x@builtin': false } } });
    expect(args[args.indexOf('--settings') + 1]).toBe('{"enabledPlugins":{"x@builtin":false}}');
    expect(buildArgs(base)).not.toContain('--settings');
  });

  it('never puts the prompt in argv', () => {
    expect(buildArgs({ ...base, prompt: 'rm -rf / ; echo $HOME' })).not.toContain('rm -rf / ; echo $HOME');
  });
});

describe('runClaude', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orc-runner-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('parses a real successful stream with structured output', async () => {
    const seen: string[] = [];
    const result = await runClaude(
      { ...base, onMessage: (m) => seen.push(m.type) },
      binary(stream('success-structured')),
    );
    expect(result).toMatchObject({
      ok: true,
      subtype: 'success',
      sessionId: '8abf8e83-9fc1-4785-b160-ae626ec4e065',
      numTurns: 3,
      structuredOutput: { word: 'hello' },
      exitCode: 0,
    });
    expect(result.costUsd).toBeCloseTo(0.01308085);
    expect(result.init).toMatchObject({ tools: ['Read', 'StructuredOutput'], mcpServers: [], plugins: [] });
    expect(seen[0]).toBe('system');
    expect(seen.at(-1)).toBe('result');
  });

  it('reports a budget overrun as a failure with its cost', async () => {
    const result = await runClaude(base, binary(stream('budget-exceeded')));
    expect(result).toMatchObject({ ok: false, subtype: 'error_max_budget_usd', exitCode: 1 });
    expect(result.errors).toEqual(['Reached maximum budget ($0.0001)']);
    expect(result.costUsd).toBeCloseTo(0.000527);
  });

  it('surfaces API errors reported inside a "success" result', async () => {
    const result = await runClaude(base, binary(stream('api-error')));
    expect(result.ok).toBe(false);
    expect(result.errors[0]).toMatch(/does not support this model/);
  });

  it('drops the "$schema" key from --json-schema (claude 2.1.148 ignores the schema otherwise)', () => {
    const args = buildArgs({ ...base, jsonSchema: { $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'object' } });
    expect(JSON.parse(args[args.indexOf('--json-schema') + 1]!)).toEqual({ type: 'object' });
  });

  it('reads a JSON answer from the final text when the model skipped the StructuredOutput tool', () => {
    expect(jsonFromText('Here:\n```json\n{"a": 1}\n```\nDone.')).toEqual({ a: 1 });
    expect(jsonFromText('{"a": 2}')).toEqual({ a: 2 });
    expect(jsonFromText('## Plan\nno json here')).toBeUndefined();
    expect(jsonFromText('```json\n{"a": 1}\n```\n```json\n{"b": 2}\n```')).toBeUndefined();
    expect(jsonFromText('```json\n{broken\n```')).toBeUndefined();
  });

  it('sends the prompt through stdin', async () => {
    const capture = join(dir, 'capture.json');
    await runClaude(
      { ...base, prompt: 'hello "quoted" $VAR', env: { ...process.env, FAKE_CLAUDE_CAPTURE: capture } },
      binary(stream('success-structured')),
    );
    const { argv, stdin } = JSON.parse(readFileSync(capture, 'utf8')) as { argv: string[]; stdin: string };
    expect(stdin).toBe('hello "quoted" $VAR');
    expect(argv).toContain('--model');
  });

  it('kills a session that exceeds the timeout', async () => {
    const started = Date.now();
    const result = await runClaude({ ...base, timeoutMs: 300 }, binary('--hang'));
    expect(result).toMatchObject({ ok: false, timedOut: true, subtype: 'timeout' });
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it('stops a session when aborted', async () => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 200);
    const result = await runClaude({ ...base, signal: controller.signal }, binary('--hang'));
    expect(result).toMatchObject({ ok: false, aborted: true });
  });

  it('reports a missing binary without throwing', async () => {
    const result = await runClaude(base, ['/nonexistent/claude']);
    expect(result).toMatchObject({ ok: false, exitCode: null, subtype: 'no_result' });
  });
});

describe('sleep-aware timeout', () => {
  it('detects sleep only when a heartbeat arrives far later than scheduled', () => {
    expect(sleptBetween(0, 5_000, 5_000)).toBe(0);
    expect(sleptBetween(0, 12_000, 5_000)).toBe(0);
    expect(sleptBetween(0, 5_000 + 40 * 60_000, 5_000)).toBe(40 * 60_000);
  });

  it('counts only awake time against the timeout', () => {
    expect(awakeTimeLeft(900_000, 900_000, 0)).toBe(0);
    expect(awakeTimeLeft(900_000, 900_000, 600_000)).toBe(600_000);
    expect(awakeTimeLeft(900_000, 2_000_000, 600_000)).toBe(0);
  });
});
