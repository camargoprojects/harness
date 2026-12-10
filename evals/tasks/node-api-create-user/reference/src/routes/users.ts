import type { Handler } from '../http.ts';

export const listUsers: Handler = async ({ db }) => {
  try {
    const users = await db.listUsers();
    return { status: 200, body: { users } };
  } catch {
    return { status: 500, body: { error: 'could not list users' } };
  }
};

const MAX_NAME = 50;

function validName(body: unknown): string | null {
  if (typeof body !== 'object' || body === null) return null;
  const name = (body as { name?: unknown }).name;
  if (typeof name !== 'string') return null;
  const trimmed = name.trim();
  return trimmed.length >= 1 && trimmed.length <= MAX_NAME ? trimmed : null;
}

export const createUser: Handler = async ({ db }, body) => {
  const name = validName(body);
  if (name === null) return { status: 400, body: { error: 'invalid name' } };
  try {
    return { status: 201, body: { user: await db.createUser(name) } };
  } catch {
    return { status: 500, body: { error: 'could not create user' } };
  }
};
