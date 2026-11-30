import { defineConfig, devices } from '@playwright/test';

const reuseExistingServer = !process.env.CI;

export default defineConfig({
  testDir: 'e2e',
  globalSetup: './e2e/global-setup.ts',
  use: { ...devices['Desktop Chrome'], baseURL: 'http://localhost:4173' },
  // The API always runs against the mock model and the memory store here, never real ones.
  webServer: [
    { command: 'node scripts/mock-llm.mjs', url: 'http://localhost:4174/v1', reuseExistingServer },
    {
      command: 'node apps/server/src/main.ts',
      url: 'http://localhost:8787/health',
      reuseExistingServer,
      env: { LLM_BASE_URL: 'http://localhost:4174/v1', LLM_API_KEY: '', LLM_MODEL: 'mock', EMBEDDING_MODEL: 'mock-embed', DATABASE_URL: '', ADMIN_TOKEN: 'e2e-admin-token-0123456789abcdef0123', SANDBOX_ALLOW_LOCAL: '1',
        BETTER_AUTH_SECRET: 'e2e-auth-secret-only-for-tests-0123456789', BETTER_AUTH_URL: 'http://localhost:8787', TRUST_PROXY: '1' }, // memory store, never a real database
    },
    { command: 'node scripts/serve.mjs', url: 'http://localhost:4173', reuseExistingServer },
  ],
});
