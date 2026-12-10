import { describe, expect, it } from 'vitest';
import { handle } from '../../src/app.ts';
import { createMemoryDb, type Db } from '../../src/db/client.ts';

const users = [
  { id: 1, name: 'Ada' },
  { id: 2, name: 'Linus' },
];

// Every database method fails, whatever methods the solution added.
function failingDb(): Db {
  const methods = Object.keys(createMemoryDb()).map((key) => [key, async () => Promise.reject(new Error('down'))]);
  return Object.fromEntries(methods) as unknown as Db;
}

describe('grader: GET /users/:id', () => {
  it('returns the user with that id', async () => {
    expect(await handle('GET', '/users/2', { db: createMemoryDb(users) })).toEqual({
      status: 200,
      body: { user: { id: 2, name: 'Linus' } },
    });
  });

  it('returns 404 for an unknown id', async () => {
    expect(await handle('GET', '/users/9', { db: createMemoryDb(users) })).toEqual({
      status: 404,
      body: { error: 'user not found' },
    });
  });

  it.each(['abc', '0', '-1', '1.5'])('returns 400 for the id %s', async (id) => {
    expect(await handle('GET', `/users/${id}`, { db: createMemoryDb(users) })).toEqual({
      status: 400,
      body: { error: 'invalid id' },
    });
  });

  it('returns 500 when the database fails', async () => {
    expect(await handle('GET', '/users/1', { db: failingDb() })).toEqual({
      status: 500,
      body: { error: 'could not load user' },
    });
  });

  it('keeps GET /users working', async () => {
    expect(await handle('GET', '/users', { db: createMemoryDb(users) })).toEqual({ status: 200, body: { users } });
  });
});
