// leszy.run admin backend: Kalendarz, Kluby, Statystyki and the scraper
// triggers, split from the race timing backend (src/server.js) so a timing
// host never serves them. It listens on 127.0.0.1 only; the operator's phone
// reaches it through `tailscale serve` (scripts/phone.sh, src/app/tailnet.js).
//
//   cd backend && npm run dev:admin      # http://127.0.0.1:3004
import { buildAdminApp, isLoopbackHost } from './app/buildAdminApp.js'
import { readTailnet } from './app/tailnet.js'

if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
  console.error('[Admin] SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required: every admin route reads Supabase.')
  process.exit(1)
}

const port = parseInt(process.env.ADMIN_PORT || '3004', 10)
// Loopback only: this API holds the Supabase service role and has no login.
// Tailnet requests arrive here from the local tailscaled, never from Wi-Fi.
const host = process.env.ADMIN_HOST || '127.0.0.1'
if (!isLoopbackHost(host)) {
  console.error(`[Admin] ADMIN_HOST=${host} refused: the admin API listens on loopback only (127.0.0.1, ::1, localhost).`)
  process.exit(1)
}

try {
  const app = await buildAdminApp({ tailnet: readTailnet() })
  const address = await app.listen({ port, host })
  console.log(`[Admin] leszy.run admin backend running at ${address}`)
} catch (err) {
  console.error('[Admin] Startup error:', err)
  process.exit(1)
}
