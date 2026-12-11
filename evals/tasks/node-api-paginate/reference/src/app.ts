import type { Deps, Handler, HttpResponse } from './http.ts';
import { listUsers } from './routes/users.ts';

export const routes: Record<string, Handler> = {
  'GET /users': listUsers,
};

export async function handle(method: string, path: string, deps: Deps): Promise<HttpResponse> {
  const [pathname = '', search = ''] = path.split('?', 2);
  const handler = routes[`${method} ${pathname}`];
  if (!handler) return { status: 404, body: { error: 'not found' } };
  return handler(deps, new URLSearchParams(search));
}
