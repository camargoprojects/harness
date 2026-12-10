import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { z } from 'zod';
import { GateIdSchema, ModeSchema, parseArtifact, type GateId } from '../config/schemas.js';

const GateDefSchema = z.object({
  kind: z.enum(['llm', 'deterministic']),
  agent: z.string().min(1).optional(),
  // Pause for human approval after this gate when the run is in one of these modes.
  approval_modes: z.array(ModeSchema).default([]),
  // intake: run the flavor setup (e.g. npm ci). Pipelines that never run code turn it off.
  setup: z.boolean().default(true),
  // deliver: what the run produces. pr = push + pull request; plan_doc / review_report = a Markdown file.
  strategy: z.enum(['pr', 'plan_doc', 'review_report']).default('pr'),
});

const TransitionSchema = z.object({
  ok: GateIdSchema.optional(),
  pass: GateIdSchema.optional(),
  fail: GateIdSchema.optional(),
});

export const PipelineSchema = z
  .object({
    id: z.string().min(1),
    version: z.int().positive(),
    start: GateIdSchema,
    gates: z.partialRecord(GateIdSchema, GateDefSchema),
    // A gate with no transitions entry is terminal: completing it finishes the run.
    transitions: z.partialRecord(GateIdSchema, TransitionSchema),
    limits: z.object({ max_fix_iterations: z.int().nonnegative() }).default({ max_fix_iterations: 2 }),
  })
  .superRefine((pipeline, ctx) => {
    const declared = new Set(Object.keys(pipeline.gates));
    if (!declared.has(pipeline.start)) {
      ctx.addIssue({ code: 'custom', path: ['start'], message: `start gate "${pipeline.start}" is not declared` });
    }
    for (const [from, edges] of Object.entries(pipeline.transitions)) {
      if (!declared.has(from)) {
        ctx.addIssue({ code: 'custom', path: ['transitions', from], message: `gate "${from}" is not declared` });
      }
      for (const [result, to] of Object.entries(edges ?? {})) {
        if (to && !declared.has(to)) {
          ctx.addIssue({
            code: 'custom',
            path: ['transitions', from, result],
            message: `target gate "${to}" is not declared`,
          });
        }
      }
    }
  });

export type Pipeline = z.infer<typeof PipelineSchema>;
export type GateDef = z.infer<typeof GateDefSchema>;

export function parsePipeline(yamlText: string, source = 'pipeline'): Pipeline {
  return parseArtifact(PipelineSchema, parse(yamlText), source);
}

export function loadPipeline(path: string): Pipeline {
  return parsePipeline(readFileSync(path, 'utf8'), path);
}

export function gateDef(pipeline: Pipeline, gate: GateId): GateDef {
  const def = pipeline.gates[gate];
  if (!def) throw new Error(`Gate "${gate}" is not part of pipeline ${pipeline.id}`);
  return def;
}
