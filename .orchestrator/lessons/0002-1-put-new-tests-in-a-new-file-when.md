---
title: Put new tests in a new file when the plan touches a test file the check guards
scope: repo
gates:
  - plan
  - execute
status: active
evidence:
  runs:
    - "0002"
counters:
  loaded: 0
  helpful: 0
  harmful: 0
created: 2026-12-12
---
**Rule:** If a subtask must add tests and the existing test file is covered by the modified-existing-tests check, the planner must assign the new tests to a new test file (for example test/<area>-<name>.new.test.ts) and must not assign edits to the existing test file. The executor must not append to an existing test file unless the plan explicitly lists that file as allowed to change.
**Why:** In this run the executor appended new `it` blocks to test/ui-lib.test.ts and also changed two import lines in it. The check flagged the file as modified existing tests, the fix gate could not clear it, and the run escalated. Restoring the file would have removed the tests the acceptance criteria require. The plan did not foresee the conflict. Whether the check compares only test bodies or the whole file was not confirmed; the rule avoids depending on that.
**Example:** Bad: plan says "add knowledgeSummary tests to test/ui-lib.test.ts". Good: plan says "add knowledgeSummary tests to test/ui-lib-summary.test.ts (new file); do not edit test/ui-lib.test.ts".
