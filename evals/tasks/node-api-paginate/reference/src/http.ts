import type { Db } from './db/client.ts';

export interface HttpResponse {
  status: number;
  body: unknown;
}

export interface Deps {
  db: Db;
}

export type Handler = (deps: Deps, query: URLSearchParams) => Promise<HttpResponse>;
