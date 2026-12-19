import Fastify from 'fastify'
import cors from '@fastify/cors'
import { ADMIN_ROUTES } from './adminRoutes.js'
import { registerApi } from './registerApi.js'

// Only the leszy-admin UI, which runs on this machine, may call the admin API
// from a browser. A request with no Origin (curl, resolve-urls-loop.sh) is not
// a browser and passes; the server listens on 127.0.0.1 anyway.
const LOCAL_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/

/**
 * The leszy.run admin API (calendar, clubs, stats, scrapers). No local
 * database, no MQTT, no WebSocket, no sync workers: it reads Supabase only.
 * @param {{ logger?: object | boolean }} [opts]
 */
export async function buildAdminApp(opts = {}) {
  const fastify = Fastify({ logger: opts.logger ?? { level: 'warn' } })
  await fastify.register(cors, {
    origin: (origin, cb) => cb(null, !origin || LOCAL_ORIGIN.test(origin)),
  })
  await registerApi(fastify, ADMIN_ROUTES)
  fastify.get('/health', async () => ({ status: 'ok', app: 'leszy-admin', ts: new Date().toISOString() }))
  return fastify
}
