import type { Deps, Handler, HttpResponse } from './http.ts';
import { createUser, listUsers } from './routes/users.ts';

export const routes: Record<string, Handler> = {
  'GET /users': listUsers,
  'POST /users': createUser,
};

export async function handle(method: string, path: string, deps: Deps, body?: unknown): Promise<HttpResponse> {
  const handler = routes[`${method} ${path}`];
  if (!handler) return { status: 404, body: { error: 'not found' } };
  return handler(deps, body);
}
