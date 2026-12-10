---
paths:
  - "flavors/**"
  - "src/config/flavor.ts"
---
# Flavors

- A flavor is data: `flavor.yaml`, `rubric.yaml`, a plugin manifest and optional knowledge files. No code.
- Commands are argv arrays (`[npx, tsc, --noEmit]`), never shell strings. `{report}` is replaced with a temp file path.
- A check's `parser` must be one of the parsers in `src/gates/checks.ts`; a new parser is a core change (`/new-check-parser`).
- `permissions.allow` lists only commands the executor needs; secrets and publishing stay in `permissions.deny`.
- Rubric items have stable ids (`R-01`...) because review findings cite them.
