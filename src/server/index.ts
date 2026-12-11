import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import type { Env } from '../cli/commands.js';
import { runChecks, runCommand } from '../cli/doctor.js';
import { createApp } from './app.js';

export const DEFAULT_PORT = 4317;

// Binds to 127.0.0.1 only: the panel can start runs that spend quota and edit repositories.
export function startServer(env: Env, port: number, open: boolean, repo?: string): Promise<string> {
  const token = randomBytes(24).toString('hex');
  const app = createApp({
    env,
    port,
    token,
    uiDir: join(env.harnessRoot, 'dist', 'ui'),
    checks: (target) => runChecks(runCommand, process.versions.node, target),
    shutdown: () => process.exit(0),
    ...(repo ? { defaultRepo: repo } : {}),
  });
  return new Promise((resolve) => {
    serve({ fetch: app.fetch, port, hostname: '127.0.0.1' }, () => {
      const url = `http://127.0.0.1:${port}/`;
      if (open && process.platform === 'darwin') execFile('open', [url], () => {});
      resolve(url);
    });
  });
}
