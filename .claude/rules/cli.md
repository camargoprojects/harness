---
paths:
  - "src/cli/**"
---
# CLI

The `orc` commands and the composition root (`commands.ts` wires Claude, the store and the gates). It is the internal and automation surface: a user-facing capability must also be reachable from the panel or a prompt.

## Map

- Natural-language request confirmed before it runs (b887b15, `src/cli/intent.ts`) → code turns the request into a proposal; nothing runs until the person confirms → `test/intent.test.ts`, `test/server.test.ts`
- GitHub issue as the spec (f4cc00b, `src/cli/issue.ts`) → the acceptance criteria are read from the issue by code → `test/issue.test.ts`
- Next issue decided by code (#42, `src/cli/issue.ts` `nextIssues`) → only `pronta` or `interativa`, never `épico`, none that depends on an open issue; milestone then number; a question never creates a run → `test/next-issues.test.ts`
