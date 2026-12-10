---
paths:
  - "src/server/**"
  - "ui/**"
---

# Panel server and UI

- The server binds to 127.0.0.1 only. Every request passes the Host/Origin check; every `/api` route needs the session token. Never add a route outside that middleware or loosen it.
- Validate every request body with Zod and every path parameter with a strict regex before touching the filesystem (run ids are digits, artifact names are plain file names).
- Actions reuse `src/cli/commands.ts` (approve, guide, draft, resume, abort, createRun); the server never changes run state by itself.
- The UI imports only types from `src/` (`import type`); pure logic lives in `ui/src/lib/` and is tested in `test/ui-lib.test.ts`. (test/architecture.test.ts)
- User-facing text in the panel is pt-BR.
