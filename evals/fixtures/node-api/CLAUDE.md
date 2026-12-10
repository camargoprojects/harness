# node-api-fixture
Tiny HTTP API used to test the Orchestrator. Node 24, TypeScript (type stripping), Vitest. No framework.

## Commands
- Lint: `npm run lint` | Types: `npm run typecheck`
- Tests: `npm test` | One file: `npx vitest run <file>`

## Architecture
- `src/app.ts`: route table and dispatcher (`handle`)
- `src/routes/`: one handler per route, signature `Handler` from `src/http.ts`
- `src/db/client.ts`: database interface and in-memory implementation
- `test/`: tests call `handle()` directly; no real server

## Conventions
- Imports use the `.ts` extension.
- Handlers never throw: they return `{ status, body }`, including on database errors.
