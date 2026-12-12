# Orchestrator

A personal harness that runs coding tasks through a fixed pipeline of gates
(intake → plan → execute → verify → review ⇄ fix → deliver → retro) on top of `claude -p`.
Principle: the strong model plans, the cheap model executes, the code decides.

**Product principle: the developer never types commands.** The two entry points are the panel
and a natural-language prompt in Claude Code. The `orc` CLI is the engine's internal and automation
surface (tests, evals, scripts), not the user interface. A new user-facing capability is done only
when it is reachable from the panel or from a prompt; a CLI-only feature is unfinished.

Where the truth lives (read, don't duplicate here):
- Work to do: the repo's GitHub issues (one issue = one run; label `pronta` = complete spec)
- Long-term design: `docs/VISION.md`; decisions D1–D25: `~/.claude/plans/orchestrator-decisions.md`

## If you are running inside an Orchestrator gate

Your agent prompt and the plan you were given take precedence over this file.
Touch only the files your subtask lists. Never commit, push, or edit issues.

## Commands (for working on the harness itself)

- Install: `npm ci`
- All tests / one file: `npm test` / `npx vitest run test/engine.test.ts`
- Typecheck / lint / build: `npm run typecheck` / `npm run lint` / `npm run build` (also builds the panel)
- Panel: `npm run build && node dist/cli/index.js serve --open`
- Evals (real runs, spend quota): `orc eval [--tasks ...]`, then `orc eval report`
- Regenerate `schemas/*.schema.json` after changing a Zod schema: `npm run schemas`
- Run the CLI from source build: `npm run build && node dist/cli/index.js <command>`

## Architecture invariants

Each one is enforced where noted; if a change needs to break one, stop and ask.

1. **The Maestro routes; models never do.** Transitions come from `pipelines/*.yaml` and are
   decided in `src/maestro/engine.ts`. `src/maestro` imports nothing but `src/config/schemas`.
   (test/architecture.test.ts)
2. **Only the runner spawns Claude.** `src/runner/gate-runner.ts` is the only `spawn`;
   gates get Claude as the `claude` dependency, wired in `src/cli/commands.ts`. (architecture test)
3. **Gates talk only through artifacts** validated by the Zod schemas in `src/config/schemas.ts`,
   written with `store.writeArtifact`. Never pass state through conversation or globals.
4. **Pass/fail is computed in code**: `decide()` in `src/gates/review.ts`, `all_green` in
   `src/gates/verify.ts`. Never take a model's verdict as the result.
5. **Only the Maestro commits** (`commitAll` in `src/maestro/workspace.ts`). Agents are denied
   `git commit`/`git push`. (test/assembler.test.ts)
6. **Every LLM call has a budget and an isolation check**: go through `callClaude` in
   `src/gates/llm.ts`, never call the runner directly from a gate. (test/pipeline.test.ts)
7. **The review runs in a fresh, read-only session**: never `--resume` the executor's session.
   (test/pipeline.test.ts)
8. **Flavors are data.** Check parsers are a closed list in `src/gates/checks.ts`; a flavor
   cannot add code.
9. **Model ids live only in `src/config/config.ts`** defaults; flavors and `config.yaml`
   override them. (architecture test)

## Layers

| Path | Owns |
|---|---|
| `src/maestro/` | engine, guards, run store, worktree/git helpers (no Claude) |
| `src/runner/` | `claude -p` process, stream parsing |
| `src/gates/` | one handler per gate; `llm.ts` is the shared Claude call |
| `src/config/` | Zod schemas, config, flavor loading, per-gate session assembly |
| `src/cli/` | `orc` commands; composition root |
| `src/evals/` | golden tasks: loading, hidden-test/mutant graders, `orc eval` and its report |
| `src/server/` | `orc serve`: local API + SSE for the panel (127.0.0.1, host/origin/token checks) |
| `ui/` | panel (React + Vite + Tailwind); imports only types from `src/`; built to `dist/ui` |
| `plugins/orchestrator-core/agents/` | agent prompts (planner, executor, reviewer, retro) |
| `plugins/orchestrator/` | the developer's entry: a model-invoked skill that turns a plain request into `orc ask`; never loaded in gate sessions |
| `flavors/<id>/` | `flavor.yaml`, rubric, plugin manifest |
| `evals/` | fixture repos and golden tasks |

## Never (highest blast radius first)

- Run the real `claude` in tests, or spend the user's quota on real runs without their OK.
  Tests use the fake in `test/fixtures/fake-claude.mjs` or a fake `ClaudeFn`.
- Use a shell for subprocesses: `execFile`/`execFileSync`/`spawn` with argv arrays only.
  (architecture test)
- Weaken a guard, budget cap or isolation check to make a run pass.
- Edit an existing test to make it pass, or hand-edit `schemas/*.json` (generated).
- Add a dependency without saying why.

## Language

Code, identifiers, agent prompts, artifacts and commit messages: English.
Everything the user reads (CLI output, PR body, notifications): pt-BR.

## Done means

`npm run typecheck`, `npm run lint` and `npm test` are green (a Stop hook checks this in
interactive sessions), new behavior has a test, and `npm run schemas` was run if a schema changed.

## Gotchas

- claude 2.1.148: a `"$schema"` key or a tuple (`prefixItems`) in `--json-schema` silently drops
  the StructuredOutput tool. Use arrays with `.length()` instead of `z.tuple`.
- LLM-facing schemas require every field; use `""`/`null`/`[]` instead of optional fields.
- Vitest 5's JSON reporter only writes to a file: the flavor passes `--outputFile={report}`.
- `exactOptionalPropertyTypes` is on: spread optional fields (`...(x ? { x } : {})`),
  never assign `undefined`.
- Claude Code ignores a repo's `CLAUDE.md` and `.claude/rules` when the session's cwd is under its own temp folder
  (`/private/tmp/claude-<uid>/`, e.g. a scratchpad). Put `ORCHESTRATOR_HOME` and test repos elsewhere for real runs.
- Path-specific rules live in `.claude/rules/`; procedures in `.claude/skills/` (`/new-gate`,
  `/new-check-parser`, `/close-issue`).
