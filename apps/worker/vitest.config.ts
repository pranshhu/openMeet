import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [
    // Bindings, flags and both rate limits come from wrangler.toml.
    cloudflareTest(async () => ({
      wrangler: { configPath: './wrangler.toml' },
      miniflare: {
        bindings: {
          TEST_MIGRATIONS: await readD1Migrations(path.resolve(import.meta.dirname, '../../migrations')),
        },
      },
    })),
  ],
  test: {
    setupFiles: ['./tests/setup.ts'],
  },
});
