import type { Handler } from '../http.ts';

export const health: Handler = async ({ db }) => {
  try {
    await db.ping();
    return { status: 200, body: { status: 'ok' } };
  } catch {
    return { status: 503, body: { status: 'down' } };
  }
};
