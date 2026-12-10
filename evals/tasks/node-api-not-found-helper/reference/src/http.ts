import type { Db } from './db/client.ts';

export interface HttpResponse {
  status: number;
  body: unknown;
}

export interface Deps {
  db: Db;
}

export type Handler = (deps: Deps) => Promise<HttpResponse>;

export function notFound(): HttpResponse {
  return { status: 404, body: { error: 'not found' } };
}
