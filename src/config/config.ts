import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';
import { parseArtifact } from './schemas.js';

const llmGates = ['intake', 'plan', 'execute', 'review', 'fix', 'retro'] as const;
export type LlmGate = (typeof llmGates)[number];

const perGate = <T extends z.ZodType>(value: T) => z.partialRecord(z.enum(llmGates), value);

const DEFAULT_MODELS: Record<LlmGate, string> = {
  intake: 'claude-haiku-5-5',
  plan: 'claude-opus-5-5',
  execute: 'claude-haiku-5-5',
  review: 'claude-sonnet-5-5',
  fix: 'claude-sonnet-5-5',
  retro: 'claude-haiku-5-5',
};

const DEFAULT_GATE_USD: Record<LlmGate, number> = { intake: 0.02, plan: 0.4, execute: 1, review: 0.4, fix: 0.5, retro: 0.05 };

// A config.yaml only lists what it changes; the defaults fill the other gates.
export const ConfigSchema = z.object({
  models: perGate(z.string().min(1))
    .prefault({})
    .transform((models) => ({ ...DEFAULT_MODELS, ...models })),
  // Reviewer model when the diff calls for a deep review (sensitive paths, large change, mode full).
  review_deep_model: z.string().min(1).default('claude-opus-5-5'),
  // The conversation: it has to understand an open request, look for what it needs and judge, so it is not a cheap one.
  cockpit_model: z.string().min(1).default('claude-opus-5-5'),
  // D24: a stronger model the gate's session may consult (`--advisor`, claude >= 2.1.260).
  // Not merged with the default: `advisors: {}` in config.yaml turns it off.
  advisors: perGate(z.string().min(1)).default({ execute: 'claude-opus-5-5' }),
  budget: z
    .object({
      run_usd: z.number().positive().default(2),
      // One message of a conversation in the panel.
      message_usd: z.number().positive().default(1),
      gate_usd: perGate(z.number().positive())
        .prefault({})
        .transform((caps) => ({ ...DEFAULT_GATE_USD, ...caps })),
    })
    .prefault({}),
  // Plugins built into Claude Code (`claude plugin list`, "@builtin") that every gate session turns off
  // through --settings: they add context and are not on any gate's allowlist. New Claude Code versions
  // may ship more; the isolation check names them, and they are added here.
  disabled_builtin_plugins: z
    .array(z.string().regex(/^[\w.-]+$/))
    .default([
      'cc-plugin-agents-md',
      'cc-plugin-telemetry',
      'cc-plugin-privacy',
      'cc-plugin-plugin-authoring',
      'cc-plugin-verbs',
      'cc-plugin-easel',
    ]),
  gate_timeout_min: z.number().positive().default(30),
  language: z.string().min(1).default('pt-BR'),
  // macOS notifications when a run pauses, fails or finishes.
  notifications: z.boolean().default(true),
  git_author: z
    .object({ name: z.string().min(1), email: z.string().min(1) })
    .default({ name: 'Orchestrator', email: 'orchestrator@localhost' }),
  // Where a repository given by its GitHub link is cloned; absent = the folder that holds the harness.
  projects_dir: z
    .string()
    .refine((path) => path.startsWith('/'), 'use an absolute path')
    .optional(),
});

export type OrchestratorConfig = z.infer<typeof ConfigSchema>;

export function projectsDir(config: OrchestratorConfig, harnessRoot: string): string {
  return config.projects_dir ?? dirname(harnessRoot);
}

export function orchestratorHome(): string {
  return process.env.ORCHESTRATOR_HOME ?? join(homedir(), '.orchestrator');
}

export function loadConfig(path = join(orchestratorHome(), 'config.yaml')): OrchestratorConfig {
  const raw: unknown = existsSync(path) ? (parse(readFileSync(path, 'utf8')) ?? {}) : {};
  return parseArtifact(ConfigSchema, raw, path);
}
