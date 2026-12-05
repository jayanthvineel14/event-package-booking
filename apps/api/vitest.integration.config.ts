import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    setupFiles: ['test/support/quiet-logs.ts'],
    include: ['test/integration/**/*.int-spec.ts'],
    globalSetup: ['test/support/global-setup.ts'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    // Each file provisions its own database, so files can run in parallel.
    maxWorkers: 2,
  },
});
