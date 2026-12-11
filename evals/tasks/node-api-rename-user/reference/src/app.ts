import type { Deps, Handler, HttpResponse } from './http.ts';
import { renameUser } from './routes/rename-user.ts';
import { listUsers } from './routes/users.ts';

export const routes: Record<string, Handler> = {
  'GET /users': listUsers,
};

export async function handle(method: string, path: string, deps: Deps, body?: unknown): Promise<HttpResponse> {
  const handler = routes[`${method} ${path}`];
  if (handler) return handler(deps);
  const userPath = /^\/users\/([^/]+)$/.exec(path);
  if (method === 'PATCH' && userPath) return renameUser(userPath[1]!, body, deps);
  return { status: 404, body: { error: 'not found' } };
}
