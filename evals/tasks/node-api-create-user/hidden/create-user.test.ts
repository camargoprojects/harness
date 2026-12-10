import { describe, expect, it } from 'vitest';
import { handle } from '../../src/app.ts';
import { createMemoryDb, type Db } from '../../src/db/client.ts';

// Every database method fails, whatever methods the solution added.
function failingDb(): Db {
  const methods = Object.keys(createMemoryDb()).map((key) => [key, async () => Promise.reject(new Error('down'))]);
  return Object.fromEntries(methods) as unknown as Db;
}

describe('grader: POST /users', () => {
  it('creates a user with a trimmed name and lists it', async () => {
    const db = createMemoryDb();
    expect(await handle('POST', '/users', { db }, { name: '  Ada ' })).toEqual({
      status: 201,
      body: { user: { id: 1, name: 'Ada' } },
    });
    expect(await handle('GET', '/users', { db })).toEqual({ status: 200, body: { users: [{ id: 1, name: 'Ada' }] } });
  });

  it('gives the next id after the highest existing one', async () => {
    const db = createMemoryDb([
      { id: 5, name: 'Ada' },
      { id: 2, name: 'Linus' },
    ]);
    expect(await handle('POST', '/users', { db }, { name: 'Grace' })).toEqual({
      status: 201,
      body: { user: { id: 6, name: 'Grace' } },
    });
  });

  it('accepts a name of exactly 50 characters', async () => {
    expect((await handle('POST', '/users', { db: createMemoryDb() }, { name: 'x'.repeat(50) })).status).toBe(201);
  });

  it.each([
    ['no body', undefined],
    ['null', null],
    ['a string body', 'Ada'],
    ['no name', {}],
    ['an empty name', { name: '' }],
    ['a blank name', { name: '   ' }],
    ['a number', { name: 42 }],
    ['51 characters', { name: 'x'.repeat(51) }],
  ])('rejects %s with 400', async (_label, body) => {
    const db = createMemoryDb();
    expect(await handle('POST', '/users', { db }, body)).toEqual({ status: 400, body: { error: 'invalid name' } });
    expect(await handle('GET', '/users', { db })).toEqual({ status: 200, body: { users: [] } });
  });

  it('returns 500 when the database fails', async () => {
    expect(await handle('POST', '/users', { db: failingDb() }, { name: 'Ada' })).toEqual({
      status: 500,
      body: { error: 'could not create user' },
    });
  });
});
