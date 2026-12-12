---
paths:
  - "src/config/config.ts"
  - "src/config/project.ts"
---
# Config and the project file

The defaults and the machine's `config.yaml` (`config.ts`); the target repository's `.orchestrator/flavor.yaml` (`project.ts`).

## Map

- Invariant 9: model ids live only in the config defaults (f158167, `src/config/config.ts`) → flavors and `config.yaml` override them → `test/architecture.test.ts`
- Project file approved by hash on this machine (aae02ad, `src/config/project.ts`) → its commands run only after approval, once per content; budget and models are refused in the repository's file → `test/project.test.ts`
