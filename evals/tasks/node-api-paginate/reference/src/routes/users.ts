import type { Handler } from '../http.ts';

function param(query: URLSearchParams, name: string, fallback: number, min: number, max: number): number | null {
  const values = query.getAll(name);
  if (values.length === 0) return fallback;
  if (values.length > 1 || !/^\d+$/.test(values[0]!)) return null;
  const value = Number(values[0]);
  return value >= min && value <= max ? value : null;
}

export const listUsers: Handler = async ({ db }, query) => {
  const paged = query.has('limit') || query.has('offset');
  const limit = param(query, 'limit', 20, 1, 100);
  const offset = param(query, 'offset', 0, 0, Number.MAX_SAFE_INTEGER);
  if (paged && (limit === null || offset === null)) return { status: 400, body: { error: 'invalid pagination' } };
  try {
    const users = await db.listUsers();
    if (!paged) return { status: 200, body: { users } };
    const sorted = [...users].sort((a, b) => a.id - b.id);
    return { status: 200, body: { users: sorted.slice(offset!, offset! + limit!), total: users.length } };
  } catch {
    return { status: 500, body: { error: 'could not list users' } };
  }
};
