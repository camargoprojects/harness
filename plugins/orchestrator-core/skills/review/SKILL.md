---
name: review
description: Review the current branch the way the Orchestrator review gate does (evidence required, severity rules). Ad hoc, no run is recorded.
disable-model-invocation: true
argument-hint: "[base branch, default main] [what the change should do]"
---

Review the changes of the current branch. Arguments: $ARGUMENTS (the first word, if it names a branch, is the base; default `main`; the rest describes what the change should do).

Read `${CLAUDE_SKILL_DIR}/../../agents/reviewer.md` and follow its method and rules exactly, with these differences:

- Get the diff yourself with `git diff <base>...HEAD`, and run the project's lint, typecheck and test commands (from CLAUDE.md) as the deterministic checks.
- Acceptance criteria come from the arguments; if there are none, review for correctness against the commit messages.
- There is no flavor rubric here: use the repository's CLAUDE.md rules as the rubric and cite the rule instead of a rubric id.
- Every finding needs file, line range and an exact quote from the diff; drop any finding you cannot back with a quote.
- Present the result as Markdown: verdict (pass only if checks are green and there is no blocker or major finding), checks, criteria coverage, findings by severity. Do not call a StructuredOutput tool.
- Do not edit any file, commit or push.

To get a recorded run with cost tracking instead, the user can run `orc review --repo <path> --base <base>`.
