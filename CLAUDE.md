# Orchestrator

A personal harness that runs coding tasks through a fixed pipeline of gates
(intake → plan → execute → verify → review ⇄ fix → deliver → retro) on top of `claude -p`.
Principle: the strong model plans, the cheap model executes, the code decides.

**Product principle: the developer never types commands.** The entry points are the panel and a
natural-language prompt in Claude Code; the `orc` CLI is the internal and automation surface (tests,
evals, scripts). A user-facing capability is done only when the panel or a prompt reaches it; a
CLI-only feature is unfinished.

Where the truth lives (read, don't duplicate here): work in the repo's GitHub issues; design in
`docs/VISION.md`; decisions D1–D25 in `~/.claude/plans/orchestrator-decisions.md`.

## If you are running inside an Orchestrator gate

Your agent prompt and the plan you were given take precedence over this file.
Touch only the files your subtask lists. Never commit, push, or edit issues.

## 1. Toolchain and network

- Node >= 24; install with `npm ci`. If it fails with `EACCES` in `~/.npm`, set
  `npm_config_cache=~/.orchestrator/cache/npm` (runs will do it themselves, #3).
- `gh` and `gitleaks` live in `/opt/homebrew/bin`; a PATH inherited from VS Code or a hook may lack it.
- `npm run build` (also builds the panel), then `node dist/cli/index.js <command>`, e.g. `serve --open`.
- Gate agents never install anything: the flavor's setup, run by the intake, does. Say why when you
  add a dependency.
- claude 2.1.148: a `"$schema"` key or a tuple (`prefixItems`) in `--json-schema` silently drops the
  StructuredOutput tool. Use arrays with `.length()` instead of `z.tuple`.
- Claude Code ignores `CLAUDE.md` and `.claude/rules` when the cwd is under its temp folder
  (`/private/tmp/claude-<uid>/`): keep `ORCHESTRATOR_HOME` and test repos elsewhere for real runs.

## 2. Git and PRs

- One issue = one run. Label `pronta`: complete spec; `interativa`: needs an interactive session.
- PR body with `Closes #n`. In a run only the Maestro commits; the push is the developer's.
- Never hand-edit `schemas/*.json` or `dist/` (generated). A run never changes `.orchestrator/**`.
- Never edit an existing test to make it pass.
- English: code, identifiers, agent prompts, artifacts, commit messages. pt-BR: everything the user
  reads (CLI output, PR body, notifications).

## 3. Orchestration

Architecture invariants, enforced where noted; if a change needs to break one, stop and ask.

1. The Maestro routes; models never do. Transitions come from `pipelines/*.yaml`, decided in
   `src/maestro/engine.ts`; `src/maestro` imports nothing but `src/config/schemas`. (architecture test)
2. Only `src/runner/gate-runner.ts` spawns Claude; gates get it as the `claude` dependency, wired in
   `src/cli/commands.ts`. (architecture test)
3. Gates talk only through artifacts validated by `src/config/schemas.ts`, written with
   `store.writeArtifact`; never through conversation or globals.
4. Pass/fail is computed in code (`decide()` in `src/gates/review.ts`, `all_green` in
   `src/gates/verify.ts`), never taken from a model's verdict.
5. In a run only the Maestro commits (`commitAll` in `src/maestro/workspace.ts`); gate agents are denied
   `git commit`/`git push`. (assembler test)
6. Every LLM call goes through `src/gates/llm.ts` (budget and isolation check): `callClaude` for gates,
   `callCockpit` for a conversation, never the runner directly. (pipeline and cockpit tests)
7. The review runs in a fresh, read-only session, never `--resume` of the executor's. (pipeline test)
8. Flavors are data: check parsers are a closed list in `src/gates/checks.ts`.
9. Model ids live only in `src/config/config.ts` defaults; flavors and `config.yaml` override them.
   (architecture test)

Also: subprocesses use `execFile`/`execFileSync`/`spawn` with argv arrays, never a shell
(architecture test); never weaken a guard, budget cap or isolation check to make a run pass.
Cockpit: a Claude Code session in the harness takes any request through the `harness` skill
(`plugins/orchestrator/`, never loaded in gate sessions); the panel does it through `src/cockpit`.
Investigating is free: any request, a plan of anything included, is answered by reading whatever it needs
(code, GitHub, git, runs). Doing has no list either: in the panel the request is the permission, and each
command, file change or page runs at once and is listed (`src/cockpit/actions.ts`). A run (evidence of its repository, `orc ask`,
`orc repos resolve`, and their confirmation) is for a change that deserves a plan, tests and a review. In a
Claude Code session a hook denies edits in the other registered repositories.

## 4. Subsystem map

Each layer's rules and map of delivered features are in `.claude/rules/`, loaded when you touch its
paths: `maestro.md` (`src/maestro`, `pipelines/`; no Claude), `runner.md`, `gates.md`, `config.md`,
`schemas.md`, `flavors.md`, `knowledge.md`, `lessons.md`, `cli.md` (composition root), `cockpit.md`, `server.md`
(`src/server`, `ui/`), `prompts.md` (`plugins/`). Golden tasks: `src/evals`, `evals/`. Procedures:
`.claude/skills/` (`/new-gate`, `/new-check-parser`, `/close-issue`). A PR that delivers a feature
adds one bullet to its layer's map.

## 5. Verification

- Done means `npm run typecheck`, `npm run lint` and `npm test` green (a Stop hook checks it in
  interactive sessions) and a test for new behavior. One file: `npx vitest run test/engine.test.ts`.
- Changed a Zod schema: `npm run schemas`.
- Never run the real `claude` in tests (use `test/fixtures/fake-claude.mjs` or a fake `ClaudeFn`) or
  spend the user's quota on real runs without their OK. Evals are real runs: `orc eval [--tasks ...]`,
  then `orc eval report`.
- Model ids only in `src/config/config.ts`.
- `exactOptionalPropertyTypes` is on: spread optional fields (`...(x ? { x } : {})`), never assign
  `undefined`.
