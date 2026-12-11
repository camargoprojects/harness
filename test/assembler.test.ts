import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  BudgetExhaustedError,
  agentPrompt,
  assembleGate,
  gateBudget,
  isolationViolations,
  repoInstructions,
  personalSkillNames,
  type AssemblerContext,
} from '../src/config/assembler.js';
import { ConfigSchema } from '../src/config/config.js';
import { detectFlavor, loadFlavor } from '../src/config/flavor.js';
import type { InitInfo } from '../src/runner/gate-runner.js';

const harnessRoot = fileURLToPath(new URL('..', import.meta.url));
const flavor = loadFlavor(join(harnessRoot, 'flavors', 'node'));
const config = ConfigSchema.parse({});
const ctx: AssemblerContext = { config, flavor, harnessRoot, personalSkills: ['contabilidade-2026', 'lissandra'] };

const cleanInit: InitInfo = {
  sessionId: 's',
  model: 'claude-haiku-5-5',
  tools: ['Read', 'Grep', 'Glob', 'StructuredOutput'],
  mcpServers: [],
  plugins: ['orchestrator-core', 'flavor-node'],
  skills: ['claude-api', 'run'],
};

describe('flavor', () => {
  it('loads the node flavor with argv-form checks', () => {
    expect(flavor.id).toBe('node');
    expect(flavor.checks.map((c) => c.id)).toEqual(['lint', 'types', 'test', 'secrets']);
    expect(flavor.checks[0]!.run[0]).toBe('npx');
  });

  describe('detection', () => {
    let dir: string;
    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    it('detects node when package.json exists and angular.json does not', () => {
      dir = mkdtempSync(join(tmpdir(), 'orc-detect-'));
      const flavors = join(harnessRoot, 'flavors');
      expect(detectFlavor(flavors, dir)).toBeNull();
      writeFileSync(join(dir, 'package.json'), '{}');
      expect(detectFlavor(flavors, dir)?.id).toBe('node');
      writeFileSync(join(dir, 'angular.json'), '{}');
      expect(detectFlavor(flavors, dir)).toBeNull();
    });
  });
});

describe('assembleGate', () => {
  it('gives the planner read-only tools, the planner prompt and the plan model', () => {
    const gate = assembleGate({ gate: 'plan', cwd: '/w', prompt: 'p', remainingBudgetUsd: 2 }, ctx);
    expect(gate.model).toBe('claude-opus-5-5');
    expect(gate.options.tools).toEqual(['Read', 'Grep', 'Glob']);
    expect(gate.options.appendSystemPrompt).toMatch(/^You are the planner/);
    expect(gate.options.appendSystemPrompt).not.toContain('---');
    expect(gate.budgetUsd).toBe(0.4);
  });

  it('marks gate sessions so repo hooks skip checks the verify gate owns, and turns off auto memory', () => {
    const gate = assembleGate({ gate: 'execute', cwd: '/w', prompt: 'p', remainingBudgetUsd: 2 }, ctx);
    expect(gate.options.env).toMatchObject({ ORCHESTRATOR_GATE: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' });
  });

  it('lets the executor run only the flavor-allowed commands and denies git commit/push', () => {
    const gate = assembleGate({ gate: 'execute', cwd: '/w', prompt: 'p', remainingBudgetUsd: 2 }, ctx);
    expect(gate.model).toBe('claude-haiku-5-5');
    expect(gate.options.allowedTools).toContain('Bash(npx vitest *)');
    expect(gate.options.disallowedTools).toEqual(expect.arrayContaining(['Bash(git commit *)', 'Bash(git push *)']));
    expect(gate.options.permissionMode).toBe('dontAsk');
  });

  it('keeps the reviewer read-only', () => {
    const gate = assembleGate({ gate: 'review', cwd: '/w', prompt: 'p', remainingBudgetUsd: 2 }, ctx);
    expect(gate.options.tools).not.toContain('Edit');
    expect(gate.options.tools).not.toContain('Write');
    expect(gate.options.allowedTools).toContain('Bash(git diff *)');
  });

  it('loads the core and flavor plugins and expects exactly those', () => {
    const gate = assembleGate({ gate: 'plan', cwd: '/w', prompt: 'p', remainingBudgetUsd: 2 }, ctx);
    expect(gate.options.pluginDirs).toHaveLength(2);
    expect(gate.expected.plugins).toEqual(['orchestrator-core', 'flavor-node']);
  });

  it('honors a per-run model override', () => {
    const gate = assembleGate({ gate: 'review', cwd: '/w', prompt: 'p', remainingBudgetUsd: 2, model: 'claude-opus-5-5' }, ctx);
    expect(gate.model).toBe('claude-opus-5-5');
  });

  it('every agent prompt file exists', () => {
    for (const agent of ['planner', 'executor', 'reviewer', 'retro']) {
      expect(agentPrompt(harnessRoot, agent).length).toBeGreaterThan(200);
    }
  });
});

describe('config', () => {
  it('fills the gates a partial config.yaml leaves out with the defaults', () => {
    const partial = ConfigSchema.parse({ models: { plan: 'opus' }, budget: { run_usd: 1, gate_usd: { plan: 0.3 } } });
    expect(partial.models).toMatchObject({ plan: 'opus', intake: 'claude-haiku-5-5', review: 'claude-sonnet-5-5' });
    expect(partial.budget).toMatchObject({ run_usd: 1, gate_usd: { plan: 0.3, intake: 0.02, execute: 1 } });
    expect(partial.review_deep_model).toBe('claude-opus-5-5');
  });
});

describe('intake classifier and effort', () => {
  it('runs the classifier on Haiku with no tools and low effort', () => {
    const gate = assembleGate({ gate: 'intake', cwd: '/w', prompt: 'p', remainingBudgetUsd: 2 }, ctx);
    expect(gate.model).toBe('claude-haiku-5-5');
    expect(gate.options.tools).toEqual([]);
    expect(gate.options.effort).toBe('low');
    expect(gate.options.appendSystemPrompt).toMatch(/^You are the request classifier/);
    expect(gate.budgetUsd).toBe(0.02);
  });

  it('gives the executor an Opus advisor by default (D24); advisors: {} turns it off', () => {
    const at = (gate: 'execute' | 'plan', c: AssemblerContext) => assembleGate({ gate, cwd: '/w', prompt: 'p', remainingBudgetUsd: 2 }, c).options.advisor;
    expect(at('execute', ctx)).toBe('claude-opus-5-5');
    expect(at('plan', ctx)).toBeUndefined();
    expect(at('execute', { ...ctx, config: ConfigSchema.parse({ advisors: {} }) })).toBeUndefined();
  });

  it('turns off the Claude Code built-in plugins in every gate session; the list is configurable', () => {
    const settings = (c: AssemblerContext) => assembleGate({ gate: 'review', cwd: '/w', prompt: 'p', remainingBudgetUsd: 2 }, c).options.settings;
    const disabled = settings(ctx)?.enabledPlugins as Record<string, boolean>;
    expect(disabled['cc-plugin-easel@builtin']).toBe(false);
    expect(Object.values(disabled).every((on) => on === false)).toBe(true);
    expect(settings({ ...ctx, config: ConfigSchema.parse({ disabled_builtin_plugins: ['cc-plugin-new'] }) })).toEqual({
      enabledPlugins: { 'cc-plugin-new@builtin': false },
    });
    expect(settings({ ...ctx, config: ConfigSchema.parse({ disabled_builtin_plugins: [] }) })).toBeUndefined();
    // Turning them off is the fix; the isolation check still rejects any that load.
    const init = { sessionId: 's', model: 'm', tools: [], mcpServers: [], plugins: ['cc-plugin-easel'], skills: [] };
    expect(isolationViolations(init, { tools: [], mcpServers: [], plugins: [], personalSkills: [] })).toEqual([
      'unexpected plugin: cc-plugin-easel',
    ]);
  });

  it('lets a call override the effort of its gate profile', () => {
    expect(assembleGate({ gate: 'plan', cwd: '/w', prompt: 'p', remainingBudgetUsd: 2 }, ctx).options.effort).toBeUndefined();
    expect(assembleGate({ gate: 'plan', cwd: '/w', prompt: 'p', remainingBudgetUsd: 2, effort: 'low' }, ctx).options.effort).toBe('low');
  });
});

describe('gateBudget', () => {
  it('caps the gate at the smaller of its own cap and what is left of the run', () => {
    expect(gateBudget('execute', config, 2)).toBe(1);
    expect(gateBudget('execute', config, 0.3)).toBe(0.3);
  });

  it('refuses to start a gate when the run budget is gone', () => {
    expect(() => gateBudget('plan', config, 0)).toThrow(BudgetExhaustedError);
  });
});

describe('isolationViolations', () => {
  const expected = { tools: ['Read', 'Grep', 'Glob'], mcpServers: [], plugins: ['orchestrator-core', 'flavor-node'], personalSkills: ['contabilidade-2026'] };

  it('accepts a clean session (built-in skills are allowed)', () => {
    expect(isolationViolations(cleanInit, expected)).toEqual([]);
  });

  it('flags personal skills, foreign plugins, MCP servers and extra tools', () => {
    const dirty: InitInfo = {
      ...cleanInit,
      tools: [...cleanInit.tools, 'Bash'],
      mcpServers: ['github'],
      plugins: [...cleanInit.plugins, 'some-plugin'],
      skills: ['contabilidade-2026', 'some-plugin:deploy', 'flavor-node:conventions'],
    };
    expect(isolationViolations(dirty, expected)).toEqual([
      'unexpected tool: Bash',
      'unexpected MCP server: github',
      'unexpected plugin: some-plugin',
      'personal skill loaded: contabilidade-2026',
      'skill from unexpected plugin: some-plugin:deploy',
    ]);
  });

  it('lists personal skills from ~/.claude/skills', () => {
    const home = mkdtempSync(join(tmpdir(), 'orc-claude-home-'));
    mkdirSync(join(home, 'skills', 'my-skill'), { recursive: true });
    expect(personalSkillNames(home)).toEqual(['my-skill']);
    expect(personalSkillNames(join(home, 'missing'))).toEqual([]);
    rmSync(home, { recursive: true, force: true });
  });
});

describe('interactive skills of orchestrator-core', () => {
  const pluginDir = fileURLToPath(new URL('../plugins/orchestrator-core/', import.meta.url));

  it.each([
    ['plan', 'planner'],
    ['review', 'reviewer'],
  ])('/orchestrator-core:%s is user-only and reuses the %s prompt', (skill, agent) => {
    const text = readFileSync(join(pluginDir, 'skills', skill, 'SKILL.md'), 'utf8');
    const front = parse(/^---\n([\s\S]*?)\n---/.exec(text)![1]!) as Record<string, unknown>;
    expect(front.name).toBe(skill);
    // Hidden from the model, so gate sessions that load the plugin do not pay for the description.
    expect(front['disable-model-invocation']).toBe(true);
    expect(text).toContain(`\${CLAUDE_SKILL_DIR}/../../agents/${agent}.md`);
    expect(existsSync(join(pluginDir, 'agents', `${agent}.md`))).toBe(true);
  });
});

describe('developer plugin (natural-language entry)', () => {
  const pluginDir = fileURLToPath(new URL('../plugins/orchestrator/', import.meta.url));
  const text = readFileSync(join(pluginDir, 'skills', 'harness', 'SKILL.md'), 'utf8');
  const front = parse(/^---\n([\s\S]*?)\n---/.exec(text)![1]!) as Record<string, unknown>;

  it('is picked by the model from plain requests and drives the harness CLI from this checkout', () => {
    expect(front['disable-model-invocation']).toBeUndefined();
    expect(String(front.description)).toContain('preciso de uma revisão de código');
    expect(text).toContain('node "${CLAUDE_PLUGIN_ROOT}/../../dist/cli/index.js"');
    const pkg = JSON.parse(readFileSync(join(pluginDir, '../../package.json'), 'utf8')) as { bin: { orc: string } };
    expect(pkg.bin.orc).toBe('dist/cli/index.js');
    // Each run spends quota: the skill always asks before starting one.
    expect(text).toContain('never skip the confirmation');
  });

  it('never reaches a gate session: a gate that sees it fails the isolation check', () => {
    const init = { sessionId: 's', model: 'm', tools: [], mcpServers: [], plugins: ['orchestrator-core', 'orchestrator'], skills: ['orchestrator:harness'] };
    expect(isolationViolations(init, { tools: [], mcpServers: [], plugins: ['orchestrator-core'], personalSkills: [] })).toEqual([
      'unexpected plugin: orchestrator',
      'skill from unexpected plugin: orchestrator:harness',
    ]);
  });
});

describe('repoInstructions', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  const repoWith = (files: Record<string, string>) => {
    const dir = mkdtempSync(join(tmpdir(), 'orc-instr-'));
    dirs.push(dir);
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(join(dir, path, '..'), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
    return dir;
  };

  it('lists CLAUDE.md, AGENTS.md and path-scoped rules with whether the session gets them', () => {
    const dir = repoWith({
      'CLAUDE.md': '# Project\n'.repeat(10),
      'AGENTS.md': '# Agents\n',
      '.claude/rules/api.md': '---\npaths:\n  - "src/routes/**"\n---\n# API rules\n',
      '.claude/rules/db.md': '---\npaths: "src/db/**"\n---\n# DB\n',
      '.claude/rules/style/general.md': '# Always\n',
    });
    const files = repoInstructions(dir, ['src/routes/users.ts', 'test/users.test.ts']);
    expect(files.map(({ path, status, paths, matched }) => ({ path, status, paths, matched }))).toEqual([
      { path: 'CLAUDE.md', status: 'loaded', paths: [], matched: null },
      { path: 'AGENTS.md', status: 'not_imported', paths: [], matched: null },
      { path: '.claude/rules/api.md', status: 'matched', paths: ['src/routes/**'], matched: 'src/routes/users.ts' },
      { path: '.claude/rules/db.md', status: 'not_matched', paths: ['src/db/**'], matched: null },
      { path: '.claude/rules/style/general.md', status: 'loaded', paths: [], matched: null },
    ]);
    expect(files[0]!.tokens).toBe(25);
  });

  it('counts AGENTS.md as loaded when a CLAUDE.md imports it, and returns nothing for a bare repo', () => {
    const dir = repoWith({ 'CLAUDE.md': 'See @AGENTS.md\n', 'AGENTS.md': '# Agents\n' });
    expect(repoInstructions(dir, []).map((f) => [f.path, f.status])).toEqual([
      ['CLAUDE.md', 'loaded'],
      ['AGENTS.md', 'loaded'],
    ]);
    expect(repoInstructions(repoWith({ 'README.md': 'x' }), [])).toEqual([]);
  });
});
