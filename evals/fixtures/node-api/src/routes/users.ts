import type { Handler } from '../http.ts';

export const listUsers: Handler = async ({ db }) => {
  try {
    const users = await db.listUsers();
    return { status: 200, body: { users } };
  } catch {
    return { status: 500, body: { error: 'could not list users' } };
  }
};
