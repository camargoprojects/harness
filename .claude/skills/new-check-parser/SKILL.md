---
name: new-check-parser
description: Add a parser for a new check output format to the closed list used by flavors.
disable-model-invocation: true
argument-hint: "<parser-id> <tool and output format>"
---

Add the check parser described here: $ARGUMENTS

1. Get a real output sample of the tool (passing and failing) and save it under `test/fixtures/` with personal paths removed. Never invent the format.
2. Add the parser id to `PARSERS` in `src/config/flavor.ts` and the parsing function in `src/gates/checks.ts`, returning `CheckFailure` items with file and line when the tool gives them.
3. If the tool writes its report to a file, use the `{report}` placeholder in the flavor command instead of parsing stdout.
4. Test both samples in `test/gates-units.test.ts`, including a crash or unexpected output (the check must fail, not pass).
5. Use the parser in the flavor's `flavor.yaml`, run typecheck, lint and tests, and check off the task in the GitHub issue.
