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

## Map

- Panel API only for this machine (f158167, `src/server/app.ts`) → binds to 127.0.0.1; host and origin checked; every `/api` route needs the session token → `test/server.test.ts`
- The UI takes only types from `src/` (f158167, `ui/`) → no server, Maestro or runner code ships to the browser → `test/architecture.test.ts`
- Knowledge map as pure logic (PR #1, `ui/src/lib/knowledge-map.ts`) → no React; tested without a browser → `test/ui-lib.test.ts`
- Repository picked by the developer in the panel (#41, `ui/src/lib/intent.ts`) → nothing preselected; the question shows up to 3 options and "Outro" (a folder registered with `POST /api/repos`); the run starts with the same choice and the server resolves it again; the environment page checks only the repository picked there → `test/ui-lib.test.ts`
