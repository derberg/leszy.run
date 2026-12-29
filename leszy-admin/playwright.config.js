import { defineConfig } from '@playwright/test'

// The leszy.run admin UI against mocked /api answers (e2e/fixtures.js): no
// backend, no Supabase. Its own port, and VITE_ADMIN_API_URL points the app at
// that same port, so nothing reaches the real admin on :3003 and :3004.
const PORT = 3013
const ORIGIN = `http://127.0.0.1:${PORT}`

export default defineConfig({
  testDir: 'e2e',
  testMatch: '*.spec.js',
  timeout: 30_000,
  retries: process.env.CI ? 1 : 0,
  reporter: 'list',
  use: { baseURL: ORIGIN, locale: 'pl-PL', timezoneId: 'Europe/Warsaw', trace: 'retain-on-failure' },
  webServer: {
    command: `npx vite --port ${PORT}`,
    url: ORIGIN,
    env: { VITE_ADMIN_API_URL: ORIGIN },
    reuseExistingServer: false,
  },
})
