import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    // Honours the "@/*" paths in tsconfig.json natively.
    tsconfigPaths: true,
    alias: {
      // See tests/support/server-only.ts.
      'server-only': fileURLToPath(new URL('./tests/support/server-only.ts', import.meta.url)),
    },
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.{ts,tsx}'],
    // The in-process Postgres used by the integration tests takes a moment to boot.
    // Generous so a busy machine (the full suite on Windows) does not time out a passing test.
    testTimeout: 120_000,
    hookTimeout: 60_000,
  },
});
