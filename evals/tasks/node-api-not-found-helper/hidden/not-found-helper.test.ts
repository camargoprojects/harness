import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { handle } from '../../src/app.ts';
import { createMemoryDb } from '../../src/db/client.ts';
import * as http from '../../src/http.ts';

describe('grader: notFound() helper', () => {
  it('src/http.ts exports notFound() with the 404 response', () => {
    const notFound = (http as Record<string, unknown>).notFound as () => unknown;
    expect(typeof notFound).toBe('function');
    expect(notFound()).toEqual({ status: 404, body: { error: 'not found' } });
  });

  it('src/app.ts uses notFound() instead of the inline object', () => {
    const app = readFileSync(new URL('../../src/app.ts', import.meta.url), 'utf8');
    expect(app).toContain('notFound(');
    expect(app).not.toContain("'not found'");
  });

  it('keeps the responses unchanged', async () => {
    const db = createMemoryDb([{ id: 1, name: 'Ada' }]);
    expect(await handle('GET', '/nope', { db })).toEqual({ status: 404, body: { error: 'not found' } });
    expect(await handle('GET', '/users', { db })).toEqual({ status: 200, body: { users: [{ id: 1, name: 'Ada' }] } });
  });
});
