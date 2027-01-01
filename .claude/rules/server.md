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
- Repository picked by the developer in the panel (#41, `ui/src/lib/intent.ts`) → the panel never sends a repository as is: a change card carries a registered id that the developer confirms as `chosen`, and the server resolves it again when the run starts; "Adicionar repositório" opens a folder dialog that registers a folder or a GitHub link with `POST /api/repos`; the environment page checks only the repository picked there → `test/ui-lib.test.ts`
- Run read as a conversation (direction C, 2026-12-29, `ui/src/lib/answer.ts`, `ui/src/views/RunView.tsx`) → the answer is what the run wrote (plan summary, pull request, the verdict of `review-report.md`), never recomputed and never a file path; every file of the run opens rendered beside it; the pipeline's graph shows for a run only, on its page and in the conversation it came from (`ui/src/views/StartedRun.tsx`), never for an answer or an action; Markdown never renders raw HTML nor loads images → `test/ui-lib.test.ts`
- Conversation as the only entry (#53, `src/server/conversations.ts`, `ui/src/views/ConversationView.tsx`, `ui/src/lib/cockpit.ts`) → every request of the panel starts a conversation; a run comes only from a change card, after the same confirmation as before, and the card links to it; an answer that consulted nothing says so; one answer at a time per conversation → `test/cockpit.test.ts`, `test/ui-lib.test.ts`
- Folder dialog (`src/server/folders.ts`, `ui/src/lib/folders.ts`, `ui/src/views/FolderDialog.tsx`) → `GET /api/folders` lists the names of the folders inside one folder, starting at `projects_dir`; never files, contents or hidden folders; asynchronous, so a macOS permission question does not freeze the panel; only `POST /api/repos` registers → `test/folders.test.ts`, `test/ui-lib.test.ts`
