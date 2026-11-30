import { defineConfig } from '@playwright/test'

// Admin panel e2e tests. They run against the isolated stack of
// frontend/e2e/stack.sh, which must be up first (see frontend/e2e/README.md).
export default defineConfig({
  testDir: 'e2e',
  testMatch: '*.spec.js',
  workers: 1,
  fullyParallel: false,
  timeout: 60_000,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: process.env.ADMIN_E2E_URL ?? 'http://localhost:3072',
    viewport: { width: 1440, height: 900 },
    trace: 'retain-on-failure',
    video: 'retain-on-failure',
  },
})
