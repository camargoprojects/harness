import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { parseArtifact, ProductFileSchema, type ProductFile } from './schemas.js';

// Products live in the harness repository, never in a target repository: products/<id>/product.yaml.
export const PRODUCTS_DIR = 'products';
export const PRODUCT_FILE = 'product.yaml';

// Every product of the harness checkout, by folder name. A product whose id is not its folder, or a remote
// listed by two products, is an error that names the files: a repository belongs to one product only.
export function listProducts(harnessRoot: string): ProductFile[] {
  const dir = join(harnessRoot, PRODUCTS_DIR);
  if (!existsSync(dir)) return [];
  const products = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(dir, entry.name, PRODUCT_FILE)))
    .map((entry) => entry.name)
    .sort()
    .map((folder) => {
      const file = join(PRODUCTS_DIR, folder, PRODUCT_FILE);
      const product = parseArtifact(ProductFileSchema, parse(readFileSync(join(harnessRoot, file), 'utf8')) ?? {}, file);
      if (product.id !== folder) throw new Error(`${file}: o id "${product.id}" não bate com a pasta "${folder}".`);
      return { product, file };
    });
  const owner = new Map<string, string>();
  for (const { product, file } of products) {
    for (const remote of product.repos) {
      const other = owner.get(remote.toLowerCase());
      if (other) throw new Error(`O repositório ${remote} aparece em ${other} e em ${file}: um repositório pertence a um produto só.`);
      owner.set(remote.toLowerCase(), file);
    }
  }
  return products.map(({ product }) => product);
}

// The product that lists this remote (github.com/<owner>/<name>, any case).
export function productOfRemote(products: ProductFile[], remote: string): ProductFile | undefined {
  const key = remote.toLowerCase();
  return products.find((product) => product.repos.some((r) => r.toLowerCase() === key));
}
