import type { Deps, Handler, HttpResponse } from './http.ts';
import { listUsers } from './routes/users.ts';

export const routes: Record<string, Handler> = {
  'GET /users': listUsers,
};

// Drops the query string and trailing slashes, so /users/ and /users?page=1 match /users.
function routePath(path: string): string {
  const withoutQuery = path.split('?')[0] ?? '';
  return withoutQuery.replace(/(.)\/+$/, '$1');
}

export async function handle(method: string, path: string, deps: Deps): Promise<HttpResponse> {
  const handler = routes[`${method} ${routePath(path)}`];
  if (!handler) return { status: 404, body: { error: 'not found' } };
  return handler(deps);
}
