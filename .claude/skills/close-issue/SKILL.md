---
name: close-issue
description: Close a roadmap activity - run all checks, update docs/ROADMAP.md, summarize for the user.
disable-model-invocation: true
argument-hint: "<issue id, e.g. M1-01>"
---

Close roadmap activity $ARGUMENTS.

1. Run `npm run typecheck`, `npm run lint`, `npm test`. If a schema changed, `npm run schemas` and confirm the drift test passes. Stop and report if anything is red.
2. In `docs/ROADMAP.md`, mark the finished checklist items `[x]`, the issue status, and add a line to "Histórico" with today's date. Keep everything else as is.
3. If a real run happened, record its cost per gate in the issue's notes.
4. Reply to the user in Portuguese: what changed (files), checks result, anything left `[ ]` or `[!]` and why. Do not commit unless the user asks.
