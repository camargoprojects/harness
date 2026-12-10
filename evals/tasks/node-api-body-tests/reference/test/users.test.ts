import { describe, expect, it } from 'vitest';
import { handle } from '../src/app.ts';
import { createMemoryDb, type Db } from '../src/db/client.ts';

describe('GET /users', () => {
  it('returns the users', async () => {
    const db = createMemoryDb([{ id: 1, name: 'Ada' }]);
    expect(await handle('GET', '/users', { db })).toEqual({ status: 200, body: { users: [{ id: 1, name: 'Ada' }] } });
  });

  it('returns 500 when the database fails', async () => {
    const db: Db = { ...createMemoryDb(), listUsers: async () => Promise.reject(new Error('down')) };
    expect(await handle('GET', '/users', { db })).toEqual({ status: 500, body: { error: 'could not list users' } });
  });
});

describe('unknown routes', () => {
  it('return 404', async () => {
    expect(await handle('GET', '/nope', { db: createMemoryDb() })).toEqual({ status: 404, body: { error: 'not found' } });
  });
});
