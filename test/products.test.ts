import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Env } from '../src/cli/commands.js';
import { checkProduct, runChecks, type RunCommand } from '../src/cli/doctor.js';
import { buildProgram } from '../src/cli/program.js';
import { ConfigSchema } from '../src/config/config.js';
import { listProducts, productOfRemote } from '../src/config/products.js';
import { addRepo, resolveRepo } from '../src/config/repos.js';
import type { ProductFile, RepoEntry } from '../src/config/schemas.js';
import { RunStore } from '../src/maestro/run-store.js';
import { makeRepo } from './helpers/git-repo.js';

const realRoot = fileURLToPath(new URL('..', import.meta.url));
const NOW = new Date('2026-12-14T10:00:00Z');

const DIACONIA = `id: diaconia
name: Diaconia
aliases: [igreja]
repos:
  - github.com/camargo/diaconia-node
  - github.com/camargo/diaconia-angular
`;
const LOJA = `id: loja
name: Loja Virtual
repos:
  - github.com/camargo/loja-api
`;

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

// A throwaway harness checkout with these products/<folder>/product.yaml files.
function harnessWith(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'orc-products-'));
  dirs.push(root);
  for (const [folder, text] of Object.entries(files)) {
    mkdirSync(join(root, 'products', folder), { recursive: true });
    writeFileSync(join(root, 'products', folder, 'product.yaml'), text);
  }
  return root;
}

function repoWithOrigin(url?: string): string {
  const repo = makeRepo();
  dirs.push(repo);
  if (url) execFileSync('git', ['remote', 'add', 'origin', url], { cwd: repo });
  return repo;
}

describe('listProducts: products/<id>/product.yaml in the harness', () => {
  it('reads every product by folder, with no aliases by default', () => {
    const products = listProducts(harnessWith({ loja: LOJA, diaconia: DIACONIA }));
    expect(products.map((p) => p.id)).toEqual(['diaconia', 'loja']);
    expect(products[1]).toEqual({ id: 'loja', name: 'Loja Virtual', aliases: [], repos: ['github.com/camargo/loja-api'] });
  });

  it('a harness without products/ has none', () => {
    expect(listProducts(harnessWith({}))).toEqual([]);
  });

  it('a repository listed by two products is an error citing both files', () => {
    const root = harnessWith({ diaconia: DIACONIA, loja: `${LOJA}  - github.com/Camargo/Diaconia-Node\n` });
    expect(() => listProducts(root)).toThrow(
      'O repositório github.com/Camargo/Diaconia-Node aparece em products/diaconia/product.yaml e em products/loja/product.yaml: um repositório pertence a um produto só.',
    );
  });

  it('an id that is not its folder is an error naming the file', () => {
    const root = harnessWith({ diaconia: DIACONIA.replace('id: diaconia', 'id: diaconia-app') });
    expect(() => listProducts(root)).toThrow('products/diaconia/product.yaml: o id "diaconia-app" não bate com a pasta "diaconia".');
  });

  it('refuses a remote that is not github.com/<owner>/<name>, and the same repository twice', () => {
    const link = harnessWith({ loja: LOJA.replace('github.com/camargo/loja-api', 'https://github.com/camargo/loja-api.git') });
    expect(() => listProducts(link)).toThrow(/products\/loja\/product\.yaml[\s\S]*github\.com\/<owner>\/<name>/);
    const twice = harnessWith({ loja: `${LOJA}  - github.com/camargo/loja-api\n` });
    expect(() => listProducts(twice)).toThrow(/a repository is listed twice/);
  });

  it('the harness checkout lists itself as a product', () => {
    const products = listProducts(realRoot);
    expect(productOfRemote(products, 'github.com/camargoprojects/harness')?.id).toBe('harness');
  });
});

describe('productOfRemote', () => {
  it('a repository whose remote is in the product.yaml of diaconia has the product diaconia, in any case', () => {
    const products = listProducts(harnessWith({ diaconia: DIACONIA, loja: LOJA }));
    expect(productOfRemote(products, 'github.com/camargo/diaconia-node')?.id).toBe('diaconia');
    expect(productOfRemote(products, 'github.com/Camargo/Diaconia-Angular')?.id).toBe('diaconia');
    expect(productOfRemote(products, 'github.com/camargo/outro')).toBeUndefined();
  });
});

describe('resolveRepo: the name and aliases of the product', () => {
  const entry = (id: string, remote: string | null = `github.com/camargo/${id}`): RepoEntry => ({
    id,
    name: id,
    aliases: [],
    path: `/w/${id}`,
    remote,
    added_at: '2026-12-01T00:00:00.000Z',
  });
  const harness = entry('harness');
  const node = entry('diaconia-node');
  const angular = entry('diaconia-angular');
  const legacy = entry('diaconia-legado', 'github.com/outro/diaconia-legado');
  const loja = entry('loja-api');
  const scratch = entry('rascunho', null);
  const repos = [harness, node, angular, legacy, loja, scratch];
  const products: ProductFile[] = [
    { id: 'diaconia', name: 'Diaconia', aliases: ['igreja'], repos: ['github.com/camargo/diaconia-node', 'github.com/camargo/diaconia-angular'] },
    { id: 'loja', name: 'Loja Virtual', aliases: ['ecommerce'], repos: ['github.com/Camargo/Loja-API'] },
  ];

  it('"repo da diaconia" with two repositories in the product asks only between them', () => {
    const request = 'mude o cadastro no repo da diaconia';
    expect(resolveRepo(request, repos, { products })).toEqual({ status: 'ask', options: [node, angular] });
    // Without the product, every repository with the word is an option.
    expect(resolveRepo(request, repos)).toEqual({ status: 'ask', options: [node, angular, legacy] });
    expect(resolveRepo('o formulário da igreja quebrou', repos, { products })).toEqual({ status: 'ask', options: [node, angular] });
  });

  it('a product with one repository resolves it with evidence name', () => {
    expect(resolveRepo('o checkout do ecommerce quebrou', repos, { products })).toEqual({
      status: 'resolved',
      repo: loja,
      evidence: { kind: 'name', text: 'ecommerce' },
    });
  });

  it('the repository itself, by name, path or link, wins over its product', () => {
    expect(resolveRepo('mude o endpoint da diaconia node', repos, { products })).toMatchObject({ status: 'resolved', repo: node, evidence: { kind: 'name' } });
    expect(resolveRepo('leve o cadastro da diaconia para /w/harness/src', repos, { products })).toMatchObject({ repo: harness, evidence: { kind: 'path' } });
    expect(resolveRepo('o repo da diaconia: camargo/diaconia-angular', repos, { products })).toMatchObject({ repo: angular, evidence: { kind: 'remote' } });
  });
});

describe('orc repos resolve with the harness products', () => {
  let home: string;
  let root: string;
  let output: string;
  const env = (): Env => ({
    home,
    harnessRoot: root,
    config: ConfigSchema.parse({ notifications: false }),
    store: new RunStore(join(home, 'runs')),
    claude: async () => {
      throw new Error('no Claude in product tests');
    },
    print: (text) => (output += text),
    now: () => NOW,
  });
  const register = (url: string) => addRepo(home, repoWithOrigin(url), NOW).repo;
  const resolve = async (request: string) => {
    output = '';
    const e = env();
    await buildProgram({ run: () => Promise.resolve({ ok: true, stdout: '' }), nodeVersion: '24.0.0', print: e.print, env: () => e }).parseAsync([
      'node',
      'orc',
      'repos',
      'resolve',
      request,
      '--json',
    ]);
    return JSON.parse(output) as { ready: boolean; needs?: string; options?: { id: string }[]; repo?: { id: string }; evidence?: object };
  };

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'orc-products-home-'));
    dirs.push(home);
    root = harnessWith({ diaconia: DIACONIA, loja: LOJA });
  });

  it('asks between the two repositories of the product and resolves the only one by name', async () => {
    const node = register('git@github.com:camargo/diaconia-node.git');
    const angular = register('https://github.com/camargo/diaconia-angular.git');
    const loja = register('git@github.com:camargo/loja-api.git');
    register('git@github.com:camargo/outro.git');

    const question = await resolve('mude o cadastro no repo da igreja');
    expect(question).toMatchObject({ ready: false, needs: 'repo' });
    expect(question.options?.map((o) => o.id).sort()).toEqual([node.id, angular.id].sort());

    expect(await resolve('o checkout da loja virtual quebrou')).toMatchObject({ ready: true, repo: { id: loja.id }, evidence: { kind: 'name', text: 'loja' } });
  });
});

describe('orc doctor: the product of the repository', () => {
  const noTools: RunCommand = async () => ({ ok: false, stdout: '' });

  it('names the product whose product.yaml lists the remote', () => {
    const root = harnessWith({ diaconia: DIACONIA });
    expect(checkProduct(repoWithOrigin('git@github.com:camargo/diaconia-node.git'), root)).toEqual({
      name: 'produto',
      ok: true,
      detail: 'Diaconia (products/diaconia)',
    });
  });

  it('says "sem produto" for a remote no product lists, or no remote at all', () => {
    const root = harnessWith({ diaconia: DIACONIA });
    expect(checkProduct(repoWithOrigin('git@github.com:camargo/outro.git'), root)).toEqual({ name: 'produto', ok: true, detail: 'sem produto' });
    expect(checkProduct(repoWithOrigin(), root).detail).toBe('sem produto');
  });

  it('fails, citing the files, when the products are broken', () => {
    const root = harnessWith({ diaconia: DIACONIA, loja: `${LOJA}  - github.com/camargo/diaconia-node\n` });
    const result = checkProduct(repoWithOrigin('git@github.com:camargo/loja-api.git'), root);
    expect(result).toMatchObject({ name: 'produto', ok: false, fix: 'corrija em products/ do harness' });
    expect(result.detail).toContain('products/diaconia/product.yaml e em products/loja/product.yaml');
  });

  it('runs only with a repository and the harness checkout', async () => {
    const repo = repoWithOrigin('git@github.com:camargo/diaconia-node.git');
    const root = harnessWith({ diaconia: DIACONIA });
    expect((await runChecks(noTools, '24.16.0', repo, root)).map((r) => r.name)).toContain('produto');
    expect((await runChecks(noTools, '24.16.0', repo)).map((r) => r.name)).not.toContain('produto');
  });

  it('`orc doctor --repo` shows the product from the harness checkout', async () => {
    let output = '';
    const repo = repoWithOrigin('https://github.com/camargoprojects/harness.git');
    await buildProgram({ run: noTools, nodeVersion: '24.16.0', print: (t) => (output += t) }).parseAsync(['node', 'orc', 'doctor', '--repo', repo]);
    process.exitCode = undefined;
    expect(output).toMatch(/OK\s+produto\s+Harness \(products\/harness\)/);
  });
});
