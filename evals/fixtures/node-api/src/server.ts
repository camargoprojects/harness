import { createServer } from 'node:http';
import { handle } from './app.ts';
import { createMemoryDb } from './db/client.ts';

const db = createMemoryDb([{ id: 1, name: 'Ada' }]);

createServer(async (req, res) => {
  const result = await handle(req.method ?? 'GET', req.url ?? '/', { db });
  res.writeHead(result.status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(result.body));
}).listen(3000);
