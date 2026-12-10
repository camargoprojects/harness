import { defineConfig } from 'vitest/config';

// Fixture repositories under evals/ have their own tests; they are not part of the harness suite.
export default defineConfig({
  test: { include: ['test/**/*.test.ts'] },
});
