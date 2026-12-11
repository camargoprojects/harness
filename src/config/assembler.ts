import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { InitInfo, RunnerOptions } from '../runner/gate-runner.js';
import type { LlmGate, OrchestratorConfig } from './config.js';
import type { Flavor } from './flavor.js';

interface GateProfile {
  agent: 'classifier' | 'planner' | 'executor' | 'reviewer' | 'retro';
  tools: string[];
  allowed: (flavor: Flavor) => string[];
  denied: (flavor: Flavor) => string[];
  effort?: RunnerOptions['effort'];
}

const READ_ONLY = ['Read', 'Grep', 'Glob'];
const WRITE = ['Read', 'Edit', 'Write', 'Grep', 'Glob', 'Bash'];

// Least privilege per gate: the reviewer cannot edit, the planner cannot run commands.
const PROFILES: Record<LlmGate, GateProfile> = {
  // Only runs when the deterministic mode rules cannot decide; it needs no tools.
  intake: { agent: 'classifier', tools: [], allowed: () => [], denied: () => [], effort: 'low' },
  plan: { agent: 'planner', tools: READ_ONLY, allowed: () => READ_ONLY, denied: (f) => f.permissions.deny },
  execute: {
    agent: 'executor',
    tools: WRITE,
    allowed: (f) => ['Read', 'Edit', 'Write', 'Grep', 'Glob', ...f.permissions.allow],
    denied: (f) => f.permissions.deny,
  },
  fix: {
    agent: 'executor',
    tools: WRITE,
    allowed: (f) => ['Read', 'Edit', 'Write', 'Grep', 'Glob', ...f.permissions.allow],
    denied: (f) => f.permissions.deny,
  },
  review: {
    agent: 'reviewer',
    tools: [...READ_ONLY, 'Bash'],
    allowed: () => [...READ_ONLY, 'Bash(git diff *)', 'Bash(git show *)', 'Bash(git log *)'],
    denied: (f) => f.permissions.deny,
  },
  retro: { agent: 'retro', tools: ['Read'], allowed: () => ['Read'], denied: () => [], effort: 'low' },
};

export interface GateSpec {
  gate: LlmGate;
  cwd: string;
  prompt: string;
  remainingBudgetUsd: number;
  jsonSchema?: object;
  resume?: string;
  model?: string;
  effort?: RunnerOptions['effort'];
}

export interface IsolationExpectation {
  tools: string[];
  mcpServers: string[];
  plugins: string[];
  personalSkills: string[];
}

export interface AssembledGate {
  options: RunnerOptions;
  model: string;
  budgetUsd: number;
  expected: IsolationExpectation;
}

export interface AssemblerContext {
  config: OrchestratorConfig;
  flavor: Flavor;
  harnessRoot: string;
  personalSkills: string[];
}

export class BudgetExhaustedError extends Error {}

export function agentPrompt(harnessRoot: string, agent: string): string {
  const text = readFileSync(join(harnessRoot, 'plugins', 'orchestrator-core', 'agents', `${agent}.md`), 'utf8');
  // Drop the YAML frontmatter; only the body is the system prompt.
  return text.replace(/^---\n[\s\S]*?\n---\n/, '').trim();
}

function pluginName(dir: string): string {
  const manifest = JSON.parse(readFileSync(join(dir, '.claude-plugin', 'plugin.json'), 'utf8')) as { name: string };
  return manifest.name;
}

export function personalSkillNames(claudeHome = join(homedir(), '.claude')): string[] {
  const dir = join(claudeHome, 'skills');
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
}

export function resolveModel(gate: LlmGate, ctx: AssemblerContext, override?: string): string {
  const model = override ?? ctx.flavor.models[gate] ?? ctx.config.models[gate];
  if (!model) throw new Error(`No model configured for gate "${gate}"`);
  return model;
}

export function gateBudget(gate: LlmGate, config: OrchestratorConfig, remainingRunUsd: number): number {
  const gateCap = config.budget.gate_usd[gate] ?? config.budget.run_usd;
  const budget = Math.min(gateCap, remainingRunUsd);
  if (budget <= 0) throw new BudgetExhaustedError(`Run budget exhausted before gate "${gate}"`);
  return Number(budget.toFixed(4));
}

function effortOf(effort: RunnerOptions['effort']): Pick<RunnerOptions, 'effort'> {
  return effort ? { effort } : {};
}

export function assembleGate(spec: GateSpec, ctx: AssemblerContext): AssembledGate {
  const profile = PROFILES[spec.gate];
  const model = resolveModel(spec.gate, ctx, spec.model);
  const budgetUsd = gateBudget(spec.gate, ctx.config, spec.remainingBudgetUsd);
  const pluginDirs = [join(ctx.harnessRoot, 'plugins', 'orchestrator-core'), ctx.flavor.dir];

  const options: RunnerOptions = {
    cwd: spec.cwd,
    prompt: spec.prompt,
    model,
    maxBudgetUsd: budgetUsd,
    appendSystemPrompt: agentPrompt(ctx.harnessRoot, profile.agent),
    tools: profile.tools,
    allowedTools: profile.allowed(ctx.flavor),
    disallowedTools: profile.denied(ctx.flavor),
    pluginDirs,
    settingSources: 'project,local',
    ...(ctx.config.disabled_builtin_plugins.length
      ? { settings: { enabledPlugins: Object.fromEntries(ctx.config.disabled_builtin_plugins.map((name) => [`${name}@builtin`, false])) } }
      : {}),
    permissionMode: 'dontAsk',
    timeoutMs: ctx.config.gate_timeout_min * 60_000,
    // ORCHESTRATOR_GATE tells the repo's own hooks (e.g. the Stop check) that the verify gate owns the checks.
    env: { ...process.env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', ORCHESTRATOR_GATE: '1' },
    ...(spec.jsonSchema ? { jsonSchema: spec.jsonSchema } : {}),
    ...(spec.resume ? { resume: spec.resume } : {}),
    ...effortOf(spec.effort ?? profile.effort),
    ...(ctx.config.advisors[spec.gate] ? { advisor: ctx.config.advisors[spec.gate] } : {}),
  };

  return {
    options,
    model,
    budgetUsd,
    expected: {
      tools: profile.tools,
      mcpServers: [],
      plugins: pluginDirs.map(pluginName),
      personalSkills: ctx.personalSkills,
    },
  };
}

// Compares what the session actually loaded (system/init) with what the gate is allowed to see.
export function isolationViolations(init: InitInfo, expected: IsolationExpectation): string[] {
  const violations: string[] = [];
  const allowedTools = new Set([...expected.tools, 'StructuredOutput']);
  for (const tool of init.tools) {
    if (!allowedTools.has(tool)) violations.push(`unexpected tool: ${tool}`);
  }
  for (const server of init.mcpServers) {
    if (!expected.mcpServers.includes(server)) violations.push(`unexpected MCP server: ${server}`);
  }
  for (const plugin of init.plugins) {
    if (!expected.plugins.includes(plugin)) violations.push(`unexpected plugin: ${plugin}`);
  }
  const personal = new Set(expected.personalSkills);
  for (const skill of init.skills) {
    const [namespace] = skill.split(':');
    if (personal.has(skill)) violations.push(`personal skill loaded: ${skill}`);
    else if (skill.includes(':') && !expected.plugins.includes(namespace!)) {
      violations.push(`skill from unexpected plugin: ${skill}`);
    }
  }
  return violations;
}
