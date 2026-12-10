import { mkdirSync, writeFileSync } from 'node:fs';
import { exportedSchemas, toJsonSchema } from './schemas.js';

export function renderSchemaFile(schema: Parameters<typeof toJsonSchema>[0]): string {
  return `${JSON.stringify(toJsonSchema(schema), null, 2)}\n`;
}

// Run from the repo root: npm run schemas
if (import.meta.url === `file://${process.argv[1]}`) {
  mkdirSync('schemas', { recursive: true });
  for (const [name, schema] of Object.entries(exportedSchemas)) {
    writeFileSync(`schemas/${name}.schema.json`, renderSchemaFile(schema));
    console.log(`schemas/${name}.schema.json`);
  }
}
