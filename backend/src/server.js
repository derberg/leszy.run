import Fastify from 'fastify'
import cors from '@fastify/cors'
import multipart from '@fastify/multipart'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import { fileURLToPath } from 'url'
import { dirname, join } from 'path'
import { createServer } from 'http'

import { db } from './db/index.js'
import { initWebSocket } from './ws/broadcaster.js'
import { initMqtt } from './mqtt/client.js'
import { initSupabaseSync } from './sync/supabase.js'
import { initCheckinSync } from './sync/checkinSync.js'
import { initConfigSync } from './sync/configSync.js'
import { resumeIngest } from './vision/ingest.js'
import { initMqttHostHeal } from './reader/mqttHostHeal.js'
import { reloadActiveRaces as reloadActiveRacesInto } from './lib/reloadActiveRaces.js'

import { TIMING_ROUTES } from './app/timingRoutes.js'
import { registerApi } from './app/registerApi.js'

const __dirname = dirname(fileURLToPath(import.meta.url))

const fastify = Fastify({ logger: { level: 'warn' } })

// Expose db on fastify instance for routes
fastify.decorate('db', db)

await fastify.register(cors, { origin: true })
await fastify.register(multipart, { limits: { fileSize: 10 * 1024 * 1024 } })

// The timing API only. The leszy.run admin routes (calendar, clubs, stats,
// scrapers) live in src/adminServer.js, a separate process.
await registerApi(fastify, TIMING_ROUTES, db)

// Health check
fastify.get('/health', async () => ({ status: 'ok', ts: new Date().toISOString() }))

const start = async () => {
  try {
    // Run DB migrations
    console.log('[DB] Running migrations...')
    await migrate(db, { migrationsFolder: join(__dirname, 'db/migrations') })
    console.log('[DB] Migrations complete')

    // Build underlying HTTP server so we can attach WebSocket
    const address = await fastify.listen({
      port: parseInt(process.env.PORT || '3001'),
      host: '0.0.0.0',
    })

    // Attach WebSocket to same HTTP server
    initWebSocket(fastify.server)

    // Connect MQTT (creates the CrossingDetector instance)
    initMqtt(db)

    // On startup, reload any active races into the crossing detector
    // MUST happen after initMqtt so detector instance exists
    await reloadActiveRaces()

    // Start Supabase sync
    initSupabaseSync(db)
    initCheckinSync(db)
    initConfigSync(db)

    // Auto-heal the reader's MQTT broker address when the Mac's IP drifts
    initMqttHostHeal(db)

    // Resume tailing any camera session that was still running. The sighting
    // log is append-only and each session keeps a byte cursor, so a restart
    // mid-race picks up exactly where it left off.
    await resumeIngest(db)

    console.log(`[Server] LeszyRun backend running at ${address}`)
  } catch (err) {
    console.error('[Server] Startup error:', err)
    process.exit(1)
  }
}

async function reloadActiveRaces() {
  const { getDetector } = await import('./mqtt/client.js')
  const reloaded = await reloadActiveRacesInto(db, getDetector())
  if (reloaded) console.log(`[Server] Reloaded ${reloaded} active race(s) into detector`)
}

start()
