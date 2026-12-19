import Fastify from 'fastify'
import cors from '@fastify/cors'
import { ADMIN_ROUTES } from './adminRoutes.js'
import { registerApi } from './registerApi.js'

// Only the leszy-admin UI, which runs on this machine, may call the admin API
// from a browser. A request with no Origin (curl, resolve-urls-loop.sh) is not
// a browser and passes.
const LOCAL_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/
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
 * @param {{ logger?: object | boolean }} [opts]
 */
export async function buildAdminApp(opts = {}) {
  const fastify = Fastify({ logger: opts.logger ?? { level: 'warn' } })

  // CORS alone only withholds the response: a simple POST (the scraper
  // triggers have no body, so no preflight) from any page open in the browser
  // would still run. Refuse it outright, and refuse a Host that is not
  // loopback, which is what a DNS-rebinding page sends.
  fastify.addHook('onRequest', async (request, reply) => {
    const origin = request.headers.origin
    if (origin && !LOCAL_ORIGIN.test(origin)) {
      return reply.code(403).send({ error: 'Origin not allowed' })
    }
    if (!isLoopbackHost(hostName(request.headers.host))) {
      return reply.code(403).send({ error: 'Host not allowed' })
    }
  })

  await fastify.register(cors, { origin: (origin, cb) => cb(null, !origin || LOCAL_ORIGIN.test(origin)) })
  await registerApi(fastify, ADMIN_ROUTES)
  fastify.get('/health', async () => ({ status: 'ok', app: 'leszy-admin', ts: new Date().toISOString() }))
  return fastify
}
