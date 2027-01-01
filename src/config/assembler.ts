import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, matchesGlob } from 'node:path';
import { parse } from 'yaml';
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
// Files a conversation never reads, in any repository.
const SECRET_FILES = ['.env', '.env.*', '*.pem', '*.key', 'id_rsa', 'id_ed25519'];
const WRITE = ['Read', 'Edit', 'Write', 'Grep', 'Glob', 'Bash'];
const WEB = ['WebSearch', 'WebFetch'];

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
  agent: GateProfile['agent'];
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

// loaded: in the session from the start. matched/not_matched: a path-scoped rule that Claude Code loads when
// the session reads a matching file. not_imported: AGENTS.md exists but no CLAUDE.md imports it (@AGENTS.md).
export interface InstructionFile {
  path: string;
  status: 'loaded' | 'matched' | 'not_matched' | 'not_imported';
  tokens: number;
  paths: string[];
  matched: string | null;
}

const MEMORY_FILES = ['CLAUDE.md', join('.claude', 'CLAUDE.md'), 'CLAUDE.local.md'];

function ruleFiles(dir: string, prefix: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((entry) =>
      entry.isDirectory()
        ? ruleFiles(join(dir, entry.name), `${prefix}${entry.name}/`)
        : entry.name.endsWith('.md')
          ? [`${prefix}${entry.name}`]
          : [],
    );
}

function rulePaths(text: string): string[] {
  const front = /^---\n([\s\S]*?)\n---/.exec(text);
  if (!front) return [];
  const paths = (parse(front[1]!) as { paths?: unknown } | null)?.paths;
  if (typeof paths === 'string') return [paths];
  return Array.isArray(paths) ? paths.filter((p): p is string => typeof p === 'string') : [];
}

// The repository's own instruction files a gate session gets from Claude Code (setting sources project,local).
export function repoInstructions(cwd: string, files: string[]): InstructionFile[] {
  const tokens = (text: string) => Math.ceil(text.length / 4);
  const read = (path: string) => readFileSync(join(cwd, path), 'utf8');
  const memory = MEMORY_FILES.filter((p) => existsSync(join(cwd, p))).map((path) => ({ path, text: read(path) }));
  const result: InstructionFile[] = memory.map(({ path, text }) => ({ path, status: 'loaded', tokens: tokens(text), paths: [], matched: null }));
  if (existsSync(join(cwd, 'AGENTS.md'))) {
    const imported = memory.some(({ text }) => /(^|\s)@AGENTS\.md\b/.test(text));
    result.push({ path: 'AGENTS.md', status: imported ? 'loaded' : 'not_imported', tokens: tokens(read('AGENTS.md')), paths: [], matched: null });
  }
  for (const rel of ruleFiles(join(cwd, '.claude', 'rules'), '')) {
    const path = `.claude/rules/${rel}`;
    const text = read(path);
    const paths = rulePaths(text);
    const matched = files.find((f) => paths.some((p) => matchesGlob(f, p))) ?? null;
    const status = !paths.length ? 'loaded' : matched ? 'matched' : 'not_matched';
    result.push({ path, status, tokens: tokens(text), paths, matched });
  }
  return result;
}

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

// What every session of the harness gets, whatever its work: only the project's settings, no built-in plugins,
// no permission prompts (what is not allowed is denied) and no auto memory.
function isolatedSession(config: OrchestratorConfig) {
  return {
    settingSources: 'project,local',
    ...(config.disabled_builtin_plugins.length
      ? { settings: { enabledPlugins: Object.fromEntries(config.disabled_builtin_plugins.map((name) => [`${name}@builtin`, false])) } }
      : {}),
    permissionMode: 'dontAsk' as const,
    timeoutMs: config.gate_timeout_min * 60_000,
    // ORCHESTRATOR_GATE tells the repo's own hooks (e.g. the Stop check) that the verify gate owns the checks.
    env: { ...process.env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', ORCHESTRATOR_GATE: '1' },
  };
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
    ...isolatedSession(ctx.config),
    ...(spec.jsonSchema ? { jsonSchema: spec.jsonSchema } : {}),
    ...(spec.resume ? { resume: spec.resume } : {}),
    ...effortOf(spec.effort ?? profile.effort),
    ...(ctx.config.advisors[spec.gate] ? { advisor: ctx.config.advisors[spec.gate] } : {}),
  };

  return {
    options,
    agent: profile.agent,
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

export interface CockpitSpec {
  cwd: string;
  prompt: string;
  // Where to look, written by code; it goes with the agent prompt, sent again on every message.
  sources: string;
  // The folders the file tools read without asking, besides cwd.
  readDirs: string[];
  // The harness's own read-only server (src/cockpit/mcp.ts): its command, and its tools by name.
  server: { name: string; command: string; args: string[]; env: Record<string, string>; tools: string[] };
  jsonSchema: object;
  resume?: string;
}

// A conversation: any request, answered or carried out. Reading is free (the file tools inside cwd and readDirs,
// GitHub and git through the harness's server, which only takes commands that read, and web searches). Everything
// else asks the developer first, through the runner's onPermission; without someone to ask it is refused. Every
// terminal command asks, even one that only reads: Claude Code lets `grep -r` print a file that SECRET_FILES denies.
export function assembleCockpit(spec: CockpitSpec, ctx: Omit<AssemblerContext, 'flavor'>): Pick<AssembledGate, 'options' | 'model' | 'expected'> {
  const { server } = spec;
  const pluginDirs = [join(ctx.harnessRoot, 'plugins', 'orchestrator-core')];
  const serverTools = server.tools.map((tool) => `mcp__${server.name}__${tool}`);
  const session = isolatedSession(ctx.config);
  const tools = [...WRITE, ...WEB];
  return {
    model: ctx.config.cockpit_model,
    options: {
      cwd: spec.cwd,
      prompt: spec.prompt,
      model: ctx.config.cockpit_model,
      maxBudgetUsd: ctx.config.budget.message_usd,
      appendSystemPrompt: `${agentPrompt(ctx.harnessRoot, 'cockpit')}\n\n${spec.sources}`,
      // A conversation outlives a repository added meanwhile and an update of the harness.
      freshSystemPrompt: true,
      tools,
      allowedTools: [...serverTools, 'WebSearch'],
      disallowedTools: SECRET_FILES.map((glob) => `Read(//**/${glob})`),
      pluginDirs,
      addDirs: spec.readDirs,
      mcpConfig: JSON.stringify({ mcpServers: { [server.name]: { command: server.command, args: server.args, env: server.env } } }),
      ...session,
      permissionMode: 'default',
      settings: { ...session.settings, permissions: { ask: ['Bash'] } },
      // The server's tools must be in the session from the start, not behind a tool search that --tools leaves out.
      env: { ...session.env, ENABLE_TOOL_SEARCH: 'false' },
      jsonSchema: spec.jsonSchema,
      ...(spec.resume ? { resume: spec.resume } : {}),
    },
    expected: {
      tools: [...tools, ...serverTools],
      mcpServers: [server.name],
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
