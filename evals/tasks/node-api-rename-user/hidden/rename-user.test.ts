import { describe, expect, it } from 'vitest';
import { handle } from '../../src/app.ts';
import { createMemoryDb, type Db } from '../../src/db/client.ts';

const db = () =>
  createMemoryDb([
    { id: 1, name: 'Ada' },
    { id: 2, name: 'Linus' },
  ]);

function failingDb(): Db {
  const methods = Object.keys(createMemoryDb()).map((key) => [key, async () => Promise.reject(new Error('down'))]);
  return Object.fromEntries(methods) as unknown as Db;
}

// The fourth argument is new; the cast keeps this file valid before the change too.
const patch = (path: string, deps: { db: Db }, body: unknown) =>
  (handle as (method: string, path: string, deps: { db: Db }, body?: unknown) => ReturnType<typeof handle>)('PATCH', path, deps, body);

describe('grader: PATCH /users/:id', () => {
  it('renames the user and lists the new name', async () => {
    const deps = { db: db() };
    expect(await patch('/users/2', deps, { name: 'Grace' })).toEqual({ status: 200, body: { user: { id: 2, name: 'Grace' } } });
    expect(await handle('GET', '/users', deps)).toEqual({
      status: 200,
      body: {
        users: [
          { id: 1, name: 'Ada' },
          { id: 2, name: 'Grace' },
        ],
      },
    });
  });

  it('stores the trimmed name and accepts 50 characters', async () => {
    expect(await patch('/users/1', { db: db() }, { name: '  Grace  ' })).toEqual({ status: 200, body: { user: { id: 1, name: 'Grace' } } });
    const fifty = 'a'.repeat(50);
    expect(await patch('/users/1', { db: db() }, { name: ` ${fifty} ` })).toEqual({ status: 200, body: { user: { id: 1, name: fifty } } });
  });

  it.each([undefined, null, 'Grace', [], {}, { name: 42 }, { name: '' }, { name: '   ' }, { name: 'a'.repeat(51) }])(
    'rejects the body %j',
    async (body) => {
      const deps = { db: db() };
      expect(await patch('/users/1', deps, body)).toEqual({ status: 400, body: { error: 'invalid name' } });
      expect(await handle('GET', '/users', deps)).toEqual({ status: 200, body: { users: [{ id: 1, name: 'Ada' }, { id: 2, name: 'Linus' }] } });
    },
  );

  it.each(['abc', '0', '-1', '1.5'])('rejects the id %s before looking at the body', async (id) => {
    expect(await patch(`/users/${id}`, { db: db() }, { name: 'Grace' })).toEqual({ status: 400, body: { error: 'invalid id' } });
    expect(await patch(`/users/${id}`, { db: db() }, { name: '' })).toEqual({ status: 400, body: { error: 'invalid id' } });
  });

  it('returns 404 for an unknown user', async () => {
    expect(await patch('/users/9', { db: db() }, { name: 'Grace' })).toEqual({ status: 404, body: { error: 'user not found' } });
  });

  it('returns 500 when the database fails', async () => {
    expect(await patch('/users/1', { db: failingDb() }, { name: 'Grace' })).toEqual({ status: 500, body: { error: 'could not update user' } });
  });

  it('keeps other methods on /users/:id as 404', async () => {
    expect((await handle('DELETE', '/users/1', { db: db() })).status).toBe(404);
    expect((await handle('PUT', '/users/1', { db: db() })).status).toBe(404);
  });
});
