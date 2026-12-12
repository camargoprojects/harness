---
name: close-issue
description: Close a GitHub issue of the harness - run all checks, update the issue, summarize for the user.
disable-model-invocation: true
argument-hint: "<issue number, e.g. 23>"
---

Close issue #$ARGUMENTS of `camargoprojects/harness`.

1. Run `npm run typecheck`, `npm run lint`, `npm test`. If a schema changed, `npm run schemas` and confirm the drift test passes. Stop and report if anything is red.
2. With `gh issue view` / `gh issue edit`, check off the finished tasks in the issue body. Keep everything else as is.
3. If a real run happened, add a comment (`gh issue comment`) in pt-BR with its cost per gate, fix cycles, review findings and where it got stuck.
4. If the work was merged through a PR with "Closes #N", GitHub closes the issue; otherwise close it with `gh issue close` only when every task is done.
5. Reply to the user in Portuguese: what changed (files), checks result, anything left open and why. Do not commit unless the user asks.
