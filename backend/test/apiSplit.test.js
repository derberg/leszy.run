import { test } from 'node:test'
import assert from 'node:assert/strict'
import Fastify from 'fastify'
import { TIMING_ROUTES } from '../src/app/timingRoutes.js'
import { ADMIN_ROUTES } from '../src/app/adminRoutes.js'
import { registerApi } from '../src/app/registerApi.js'
import { buildAdminApp, isLoopbackHost } from '../src/app/buildAdminApp.js'

// The race timing backend (src/server.js) and the leszy.run admin backend
// (src/adminServer.js) must not share a route: a timing host serves no
// calendar, club, stats or scraper endpoint, and the admin serves no timing one.

const ADMIN_PATHS = [
  ['GET', '/api/calendar-events'],
  ['GET', '/api/clubs'],
  ['GET', '/api/admin/stats'],
  ['POST', '/api/scrapers/run'],
  ['POST', '/api/scrapers/resolve-urls'],
  ['GET', '/api/url-suggestions'],
]
const TIMING_PATHS = [
  ['GET', '/api/events'],
  ['GET', '/api/reader/config'],
]

function routeSet(app) {
  const out = new Set()
  for (const line of app.printRoutes({ commonPrefix: false }).split('\n')) {
    const m = line.match(/(\/\S*) \(([^)]+)\)/)
    if (m) for (const method of m[2].split(', ')) out.add(`${method} ${m[1]}`)
  }
  return out
}

async function timingApp() {
  const app = Fastify()
  await registerApi(app, TIMING_ROUTES, {})
  await app.ready()
  return app
}

test('the two route lists share no plugin', () => {
  for (const r of ADMIN_ROUTES) assert.ok(!TIMING_ROUTES.includes(r), r.name)
})

test('the timing API answers 404 to every admin path', async () => {
  const app = await timingApp()
  const routes = routeSet(app)
  for (const [method, url] of ADMIN_PATHS) {
    assert.ok(!routes.has(`${method} ${url}`), `${method} ${url} is on the timing API`)
  }
  assert.ok([...routes].some(r => r.includes('/api/events')), 'timing API lists /api/events')
  await app.close()
})

test('the admin API serves the admin paths and none of the timing ones', async () => {
  const app = await buildAdminApp({ logger: false })
  await app.ready()
  const routes = routeSet(app)
  for (const [method, url] of ADMIN_PATHS) assert.ok(routes.has(`${method} ${url}`), `${method} ${url} missing`)
  for (const [method, url] of TIMING_PATHS) {
    const res = await app.inject({ method, url })
    assert.equal(res.statusCode, 404, `${method} ${url} answered on the admin API`)
  }
  await app.close()
})

test('the admin API refuses a browser from another origin', async () => {
  const app = await buildAdminApp({ logger: false })
  const local = { host: '127.0.0.1:3004' }
  const ok = await app.inject({ method: 'GET', url: '/health', headers: { ...local, origin: 'http://127.0.0.1:3003' } })
  assert.equal(ok.statusCode, 200)
  assert.equal(ok.headers['access-control-allow-origin'], 'http://127.0.0.1:3003')
  const noOrigin = await app.inject({ method: 'GET', url: '/health', headers: local })
  assert.equal(noOrigin.statusCode, 200)
  // a simple POST needs no preflight, so CORS headers alone would let it run
  const bad = await app.inject({ method: 'POST', url: '/api/scrapers/run', headers: { ...local, origin: 'https://evil.example' } })
  assert.equal(bad.statusCode, 403)
  // another dev server on loopback is not the admin UI
  const otherPort = await app.inject({ method: 'GET', url: '/health', headers: { ...local, origin: 'http://localhost:5173' } })
  assert.equal(otherPort.statusCode, 403)
  const publicApp = await app.inject({ method: 'GET', url: '/health', headers: { ...local, origin: 'http://localhost:3002' } })
  assert.equal(publicApp.statusCode, 403)
  // a no-cors GET from a foreign page carries no Origin, only Sec-Fetch-Site
  const noCors = await app.inject({ method: 'GET', url: '/api/clubs', headers: { ...local, 'sec-fetch-site': 'cross-site' } })
  assert.equal(noCors.statusCode, 403)
  await app.close()
})

test('ADMIN_UI_ORIGINS replaces the allowed origins', async () => {
  const app = await buildAdminApp({ logger: false, uiOrigins: 'http://127.0.0.1:4000/' })
  const local = { host: '127.0.0.1:3004' }
  const ok = await app.inject({ method: 'GET', url: '/health', headers: { ...local, origin: 'http://127.0.0.1:4000' } })
  assert.equal(ok.statusCode, 200)
  const old = await app.inject({ method: 'GET', url: '/health', headers: { ...local, origin: 'http://127.0.0.1:3003' } })
  assert.equal(old.statusCode, 403)
  await app.close()
})

test('the admin API refuses a Host that is not loopback', async () => {
  const app = await buildAdminApp({ logger: false })
  const rebound = await app.inject({ method: 'POST', url: '/api/scrapers/run', headers: { host: 'evil.example:3004' } })
  assert.equal(rebound.statusCode, 403)
  const v6 = await app.inject({ method: 'GET', url: '/health', headers: { host: '[::1]:3004' } })
  assert.equal(v6.statusCode, 200)
  await app.close()
})

test('isLoopbackHost', () => {
  for (const h of ['127.0.0.1', 'localhost', '::1', 'LOCALHOST']) assert.ok(isLoopbackHost(h), h)
  for (const h of ['0.0.0.0', '192.168.1.5', 'evil.example', '']) assert.ok(!isLoopbackHost(h), h)
})
