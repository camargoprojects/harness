import { describe, expect, it } from 'vitest';
import { handle } from '../../src/app.ts';
import { createMemoryDb, type Db } from '../../src/db/client.ts';

// Stored out of order on purpose: pages are sorted by id.
const stored = [
  { id: 4, name: 'Dijkstra' },
  { id: 1, name: 'Ada' },
  { id: 5, name: 'Hopper' },
  { id: 3, name: 'Turing' },
  { id: 2, name: 'Linus' },
];
const byId = [...stored].sort((a, b) => a.id - b.id);
const db = () => createMemoryDb(stored.map((user) => ({ ...user })));

function failingDb(): Db {
  const methods = Object.keys(createMemoryDb()).map((key) => [key, async () => Promise.reject(new Error('down'))]);
  return Object.fromEntries(methods) as unknown as Db;
}

describe('grader: GET /users pagination', () => {
  it('returns the first page with the total', async () => {
    expect(await handle('GET', '/users?limit=2', { db: db() })).toEqual({ status: 200, body: { users: byId.slice(0, 2), total: 5 } });
  });

  it('skips offset users', async () => {
    expect(await handle('GET', '/users?limit=2&offset=2', { db: db() })).toEqual({ status: 200, body: { users: byId.slice(2, 4), total: 5 } });
    expect(await handle('GET', '/users?offset=4&limit=2', { db: db() })).toEqual({ status: 200, body: { users: byId.slice(4), total: 5 } });
  });

  it('returns an empty page past the end', async () => {
    expect(await handle('GET', '/users?limit=2&offset=10', { db: db() })).toEqual({ status: 200, body: { users: [], total: 5 } });
  });

  it('defaults limit to 20 and offset to 0', async () => {
    const many = Array.from({ length: 25 }, (_, i) => ({ id: 25 - i, name: `u${25 - i}` }));
    const sorted = [...many].sort((a, b) => a.id - b.id);
    expect(await handle('GET', '/users?offset=1', { db: createMemoryDb(many.map((u) => ({ ...u }))) })).toEqual({
      status: 200,
      body: { users: sorted.slice(1, 21), total: 25 },
    });
    expect(await handle('GET', '/users?limit=3', { db: db() })).toEqual({ status: 200, body: { users: byId.slice(0, 3), total: 5 } });
  });

  it('accepts the boundaries', async () => {
    expect(await handle('GET', '/users?limit=1&offset=0', { db: db() })).toEqual({ status: 200, body: { users: byId.slice(0, 1), total: 5 } });
    expect(await handle('GET', '/users?limit=100', { db: db() })).toEqual({ status: 200, body: { users: byId, total: 5 } });
  });

  it.each(['limit=0', 'limit=101', 'limit=abc', 'limit=1.5', 'limit=-1', 'limit=', 'offset=-1', 'offset=1.5', 'offset=x', 'offset=', 'limit=2&limit=3', 'offset=1&offset=1'])(
    'rejects %s',
    async (query) => {
      expect(await handle('GET', `/users?${query}`, { db: db() })).toEqual({ status: 400, body: { error: 'invalid pagination' } });
    },
  );

  it('ignores unknown parameters', async () => {
    expect(await handle('GET', '/users?limit=1&sort=name', { db: db() })).toEqual({ status: 200, body: { users: byId.slice(0, 1), total: 5 } });
    expect(await handle('GET', '/users?foo=bar', { db: db() })).toEqual({ status: 200, body: { users: stored } });
  });

  it('keeps GET /users without a query as before', async () => {
    expect(await handle('GET', '/users', { db: db() })).toEqual({ status: 200, body: { users: stored } });
  });

  it('never matches an unknown path because of the query', async () => {
    expect((await handle('GET', '/nope?limit=1', { db: db() })).status).toBe(404);
    expect((await handle('POST', '/users?limit=1', { db: db() })).status).toBe(404);
  });

  it('returns 500 when the database fails', async () => {
    expect(await handle('GET', '/users?limit=2', { db: failingDb() })).toEqual({ status: 500, body: { error: 'could not list users' } });
  });
});
