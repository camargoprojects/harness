import { describe, expect, it } from 'vitest';
import { handle } from '../../src/app.ts';
import { createMemoryDb, type Db } from '../../src/db/client.ts';

describe('grader: GET /health', () => {
  it('returns 200 { status: ok } when the database answers', async () => {
    expect(await handle('GET', '/health', { db: createMemoryDb() })).toEqual({ status: 200, body: { status: 'ok' } });
  });

  it('returns 503 { status: down } when db.ping() rejects', async () => {
    const db: Db = { ...createMemoryDb(), ping: async () => Promise.reject(new Error('down')) };
    expect(await handle('GET', '/health', { db })).toEqual({ status: 503, body: { status: 'down' } });
  });
});
