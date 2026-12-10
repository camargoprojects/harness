import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';
import { parseArtifact } from './schemas.js';

export const PARSERS = ['eslint-json', 'tsc', 'vitest-json', 'exit-code'] as const;

const CheckSchema = z.object({
  id: z.string().min(1),
  // argv form: commands run without a shell, so nothing in them is ever shell-interpreted.
  run: z.array(z.string().min(1)).min(1),
  parser: z.enum(PARSERS),
  required: z.boolean().default(true),
});

export const FlavorSchema = z.object({
  id: z.string().min(1),
  version: z.string().min(1),
  domain: z.string().min(1),
  workspace: z.enum(['git', 'folder']),
  detect: z.object({
    all: z.array(z.string()).default([]),
    any: z.array(z.string()).default([]),
    none: z.array(z.string()).default([]),
  }),
  // Commands run once in a fresh worktree before any gate works in it (e.g. installing dependencies).
  setup: z.array(z.array(z.string().min(1)).min(1)).default([]),
  checks: z.array(CheckSchema).min(1),
  // Test files the executor must not modify (checked by the verify gate).
  test_globs: z.array(z.string().min(1)).default([]),
  review: z.object({ rubric: z.string().min(1) }),
  deliveries: z.array(z.string().min(1)).min(1),
  permissions: z.object({
    allow: z.array(z.string()).default([]),
    deny: z.array(z.string()).default([]),
  }),
  models: z.partialRecord(z.enum(['intake', 'plan', 'execute', 'review', 'fix', 'retro']), z.string().min(1)).default({}),
});

export type Flavor = z.infer<typeof FlavorSchema> & { dir: string };
export type Check = z.infer<typeof CheckSchema>;

export function loadFlavor(dir: string): Flavor {
  const path = join(dir, 'flavor.yaml');
  const flavor = parseArtifact(FlavorSchema, parse(readFileSync(path, 'utf8')), path);
  return { ...flavor, dir };
}

export function matchesWorkspace(flavor: Flavor, workspace: string): boolean {
  const has = (file: string) => existsSync(join(workspace, file));
  const { all, any, none } = flavor.detect;
  return all.every(has) && (any.length === 0 || any.some(has)) && !none.some(has);
}

export function detectFlavor(flavorsRoot: string, workspace: string): Flavor | null {
  const flavors = readdirSync(flavorsRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(flavorsRoot, entry.name, 'flavor.yaml')))
    .map((entry) => loadFlavor(join(flavorsRoot, entry.name)));
  return flavors.find((flavor) => matchesWorkspace(flavor, workspace)) ?? null;
}

export function flavorRef(flavor: Flavor): string {
  return `${flavor.id}@${flavor.version}`;
}
