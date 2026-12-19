import Fastify from 'fastify'
import cors from '@fastify/cors'
import { ADMIN_ROUTES } from './adminRoutes.js'
import { registerApi } from './registerApi.js'

// Only the leszy-admin UI may call the admin API from a browser: exactly its
// own origins, not every page on loopback (another dev server on localhost:5173
// or the public app on :3002 must not reach the service-role API).
// ADMIN_UI_ORIGINS (comma-separated) replaces the list. A request with no
// Origin (curl, resolve-urls-loop.sh) is not a browser and passes, unless the
// browser marks it cross-site (Sec-Fetch-Site), e.g. a no-cors GET from a
// foreign page.
const DEFAULT_UI_ORIGINS = ['http://127.0.0.1:3003', 'http://localhost:3003']

/** @param {string | undefined} env */
export function uiOrigins(env) {
  const list = (env || '').split(',').map(s => s.trim().replace(/\/$/, '')).filter(Boolean)
  return new Set(list.length ? list : DEFAULT_UI_ORIGINS)
}
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])

/** @param {string} host a bind address or a Host header's name part */
export function isLoopbackHost(host) {
  return LOOPBACK_HOSTS.has(String(host).toLowerCase())
}

/** The name part of a Host header ("127.0.0.1:3004" → "127.0.0.1", "[::1]:3004" → "[::1]"). */
function hostName(header) {
  const h = String(header || '')
  if (h.startsWith('[')) return h.slice(0, h.indexOf(']') + 1)
  return h.split(':')[0]
}

/**
 * The leszy.run admin API (calendar, clubs, stats, scrapers). No local
 * database, no MQTT, no WebSocket, no sync workers: it reads Supabase only.
 * @param {{ logger?: object | boolean, uiOrigins?: string }} [opts]
 */
export async function buildAdminApp(opts = {}) {
  const allowed = uiOrigins(opts.uiOrigins ?? process.env.ADMIN_UI_ORIGINS)
  const originOk = (origin) => allowed.has(origin)
  const fastify = Fastify({ logger: opts.logger ?? { level: 'warn' } })

  // CORS alone only withholds the response: a simple POST (the scraper
  // triggers have no body, so no preflight) from any page open in the browser
  // would still run. Refuse it outright, and refuse a Host that is not
  // loopback, which is what a DNS-rebinding page sends.
  fastify.addHook('onRequest', async (request, reply) => {
    const origin = request.headers.origin
    if (origin && !originOk(origin)) {
      return reply.code(403).send({ error: 'Origin not allowed' })
    }
    if (!origin && request.headers['sec-fetch-site'] === 'cross-site') {
      return reply.code(403).send({ error: 'Cross-site request not allowed' })
    }
    if (!isLoopbackHost(hostName(request.headers.host))) {
      return reply.code(403).send({ error: 'Host not allowed' })
    }
  })

  await fastify.register(cors, { origin: (origin, cb) => cb(null, !origin || originOk(origin)) })
  await registerApi(fastify, ADMIN_ROUTES)
  fastify.get('/health', async () => ({ status: 'ok', app: 'leszy-admin', ts: new Date().toISOString() }))
  return fastify
}
