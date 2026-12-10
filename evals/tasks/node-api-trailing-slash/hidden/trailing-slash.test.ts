import { describe, expect, it } from 'vitest';
import { handle } from '../../src/app.ts';
import { createMemoryDb } from '../../src/db/client.ts';

const users = [{ id: 1, name: 'Ada' }];
const db = createMemoryDb(users);

describe('grader: path normalization', () => {
  it.each(['/users', '/users/', '/users?page=1', '/users/?page=1&size=2'])('routes %s to GET /users', async (path) => {
    expect(await handle('GET', path, { db })).toEqual({ status: 200, body: { users } });
  });

  it.each(['/nope', '/nope/', '/nope?x=1', '/users/extra'])('returns 404 for %s', async (path) => {
    expect((await handle('GET', path, { db })).status).toBe(404);
  });
});
