import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Env } from '../src/cli/commands.js';
import { ConfigSchema } from '../src/config/config.js';
import { RunStore } from '../src/maestro/run-store.js';
import { createApp } from '../src/server/app.js';
import type { FolderList } from '../src/server/folders.js';

const HOST = '127.0.0.1:4317';
const TOKEN = 'c'.repeat(32);

describe('GET /api/folders', () => {
  let home: string;
  let projects: string;
  let app: ReturnType<typeof createApp>;
  const get = (path?: string, headers: Record<string, string> = { 'x-orc-token': TOKEN }) =>
    app.request(`http://${HOST}/api/folders${path === undefined ? '' : `?${new URLSearchParams({ path }).toString()}`}`, { headers: { host: HOST, ...headers } });
  const list = async (path?: string) => (await (await get(path)).json()) as FolderList;
  const refused = async (path: string) => {
    const response = await get(path);
    return [response.status, ((await response.json()) as { error: string }).error];
  };

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'orc-folders-home-'));
    projects = realpathSync(mkdtempSync(join(tmpdir(), 'orc-folders-')));
    for (const dir of ['loja/.git', 'loja/src', 'App 10', 'app 2', '.oculta']) mkdirSync(join(projects, dir), { recursive: true });
    writeFileSync(join(projects, 'notas.txt'), 'x');
    symlinkSync(join(projects, 'loja'), join(projects, 'atalho'));
    symlinkSync(join(projects, 'notas.txt'), join(projects, 'atalho-arquivo'));
    const env: Env = {
      home,
      harnessRoot: fileURLToPath(new URL('..', import.meta.url)),
      config: ConfigSchema.parse({ projects_dir: projects }),
      store: new RunStore(join(home, 'runs')),
      claude: () => Promise.reject(new Error('not used')),
      print: () => {},
      now: () => new Date('2026-12-29T12:00:00Z'),
    };
    app = createApp({ env, port: 4317, token: TOKEN });
  });
  afterEach(() => {
    for (const dir of [home, projects]) rmSync(dir, { recursive: true, force: true });
  });

  it('starts where the projects are and lists only folders, saying which are repositories', async () => {
    const shown = await list();
    expect(shown).toMatchObject({ path: projects, git: false, registered: false });
    expect(shown.folders.map((f) => [f.name, f.git, f.registered])).toEqual([
      ['app 2', false, false],
      ['App 10', false, false],
      ['atalho', true, false],
      ['loja', true, false],
    ]);
  });

  it('goes in and up, and marks what is already registered', async () => {
    const added = await app.request(`http://${HOST}/api/repos`, {
      method: 'POST',
      body: JSON.stringify({ path: projects }),
      headers: { host: HOST, 'x-orc-token': TOKEN, 'content-type': 'application/json' },
    });
    expect(added.status).toBe(400);
    const inside = await list(join(projects, 'loja'));
    expect(inside).toMatchObject({ parent: projects, git: true, folders: [{ name: 'src', git: false }] });
    expect((await list('/')).parent).toBeNull();
    writeFileSync(join(home, 'repos.yaml'), `- id: loja\n  name: loja\n  path: ${join(projects, 'loja')}\n  remote: null\n  added_at: 2026-12-01T00:00:00.000Z\n`);
    expect((await list()).folders.find((f) => f.name === 'loja')).toMatchObject({ registered: true });
    expect(await list(join(projects, 'loja'))).toMatchObject({ registered: true });
  });

  it('needs the session token and an absolute path, and says why a folder does not open', async () => {
    expect((await get(projects, {})).status).toBe(401);
    expect((await refused('loja'))[0]).toBe(400);
    expect((await refused(`${projects}\0`))[0]).toBe(400);
    expect(await refused(join(projects, 'sumiu'))).toEqual([400, `A pasta ${join(projects, 'sumiu')} não existe.`]);
    expect(await refused(join(projects, 'notas.txt'))).toEqual([400, `${join(projects, 'notas.txt')} não é uma pasta.`]);
    chmodSync(join(projects, 'app 2'), 0o000);
    expect((await refused(join(projects, 'app 2')))[1]).toContain('não tem permissão');
    chmodSync(join(projects, 'app 2'), 0o755);
  });
});
