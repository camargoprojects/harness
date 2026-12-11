import type { Deps, HttpResponse } from '../http.ts';

function validName(body: unknown): string | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null;
  const name = (body as { name?: unknown }).name;
  if (typeof name !== 'string') return null;
  const trimmed = name.trim();
  return trimmed.length >= 1 && trimmed.length <= 50 ? trimmed : null;
}

export async function renameUser(rawId: string, body: unknown, { db }: Deps): Promise<HttpResponse> {
  if (!/^[1-9]\d*$/.test(rawId)) return { status: 400, body: { error: 'invalid id' } };
  const name = validName(body);
  if (name === null) return { status: 400, body: { error: 'invalid name' } };
  try {
    const user = await db.updateUserName(Number(rawId), name);
    return user ? { status: 200, body: { user } } : { status: 404, body: { error: 'user not found' } };
  } catch {
    return { status: 500, body: { error: 'could not update user' } };
  }
}
