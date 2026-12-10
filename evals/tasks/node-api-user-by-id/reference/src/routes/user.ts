import type { Deps, HttpResponse } from '../http.ts';

export async function getUser(rawId: string, { db }: Deps): Promise<HttpResponse> {
  if (!/^[1-9]\d*$/.test(rawId)) return { status: 400, body: { error: 'invalid id' } };
  const id = Number(rawId);
  try {
    const user = (await db.listUsers()).find((candidate) => candidate.id === id);
    return user ? { status: 200, body: { user } } : { status: 404, body: { error: 'user not found' } };
  } catch {
    return { status: 500, body: { error: 'could not load user' } };
  }
}
