import type { Deps, Handler, HttpResponse } from './http.ts';
import { health } from './routes/health.ts';
import { listUsers } from './routes/users.ts';

export const routes: Record<string, Handler> = {
  'GET /health': health,
  'GET /users': listUsers,
};

export async function handle(method: string, path: string, deps: Deps): Promise<HttpResponse> {
  const handler = routes[`${method} ${path}`];
  if (!handler) return { status: 404, body: { error: 'not found' } };
  return handler(deps);
}
