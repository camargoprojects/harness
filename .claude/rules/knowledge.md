---
paths:
  - "src/knowledge/**"
---
# Knowledge

Product knowledge bases: which ones a run consults (`knowledge.json`) and what each gate is given.

## Map

- Only declared bases, capped per gate (aae02ad, `src/knowledge/knowledge.ts`) → an undeclared base is refused before any run exists; selection stays within the entry and token caps → `test/knowledge.test.ts`
