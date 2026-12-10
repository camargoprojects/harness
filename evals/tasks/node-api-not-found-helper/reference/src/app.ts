import { notFound, type Deps, type Handler, type HttpResponse } from './http.ts';
import { listUsers } from './routes/users.ts';

export const routes: Record<string, Handler> = {
  'GET /users': listUsers,
};

export async function handle(method: string, path: string, deps: Deps): Promise<HttpResponse> {
  const handler = routes[`${method} ${path}`];
  if (!handler) return notFound();
  return handler(deps);
}
