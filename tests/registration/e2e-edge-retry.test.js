import { test, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { gzipSync } from 'node:zlib'
import { createServer } from 'vite'
import { fetchEdge, withRetiredWorkerRetry } from './helpers/retiredWorkerRetry.js'

// What `supabase functions serve` answers when the request reaches a worker that is shutting down
// (measured on edge-runtime 1.73.13).
const RETIRED = JSON.stringify({
  code: 'Internal Server Error',
  message: 'Request failed due to an internal server error',
  trace: '"WorkerAlreadyRetired: request cannot be handled because the worker has already retired\\n    at async UserWorker.fetch"',
})
const OWN_500 = JSON.stringify({ error: 'boom' })

let upstream, vite, base
let answers = []
let seen = []

before(async () => {
  upstream = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, body: Buffer.concat(chunks).toString(), marker: req.headers['x-marker'], cookie: req.headers.cookie })
      const { status, body, headers = {}, gzip } = answers.shift() ?? { status: 599, body: 'a request too many' }
      res.writeHead(status, { 'content-type': 'application/json', ...(gzip ? { 'content-encoding': 'gzip' } : {}), ...headers })
      res.end(gzip ? gzipSync(body) : body)
    })
  })
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve))
  vite = await createServer({
    configFile: false,
    logLevel: 'silent',
    optimizeDeps: { noDiscovery: true },
    server: {
      port: 0,
      host: '127.0.0.1',
      ws: false,
      proxy: {
        '/edge': withRetiredWorkerRetry({
          target: `http://127.0.0.1:${upstream.address().port}`,
          rewrite: (p) => p.replace(/^\/edge/, '/functions/v1'),
          configure: (proxy) => proxy.on('proxyReq', (r) => r.setHeader('x-marker', 'kept')),
        }, { log: () => {} }),
      },
    },
  })
  await vite.listen()
  base = `http://127.0.0.1:${vite.httpServer.address().port}`
})
after(async () => {
  await vite?.close()
  upstream?.close()
})
beforeEach(() => { answers = []; seen = [] })

const post = (body = '{"code":"ABC"}') => fetch(`${base}/edge/check-voucher`, { method: 'POST', headers: { cookie: 'a=1' }, body })

test('a request that met a retiring worker is sent again, whole, and the page sees only the real answer', { timeout: 10_000 }, async () => {
  answers = [{ status: 500, body: RETIRED, gzip: true }, { status: 200, body: '{"ok":true}', headers: { 'set-cookie': ['x=1; Path=/', 'y=2; Path=/'] } }]
  const body = JSON.stringify({ code: 'ABC', pad: 'ż'.repeat(200_000) })
  const res = await post(body)
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { ok: true })
  assert.deepEqual(res.headers.getSetCookie(), ['x=1; Path=/', 'y=2; Path=/'])
  assert.equal(seen.length, 2)
  assert.deepEqual(seen[1], seen[0])
  assert.deepEqual(seen[0], { method: 'POST', url: '/functions/v1/check-voucher', body, marker: 'kept', cookie: 'a=1' })
})

test("a function's own 500 reaches the page at once, unchanged", { timeout: 10_000 }, async () => {
  for (const gzip of [false, true]) {
    answers = [{ status: 500, body: OWN_500, gzip }]
    seen = []
    const res = await post()
    assert.equal(res.status, 500)
    assert.equal(await res.text(), OWN_500)
    assert.equal(seen.length, 1)
  }
})

test('a worker that keeps failing is not hidden', { timeout: 10_000 }, async () => {
  answers = Array.from({ length: 9 }, () => ({ status: 500, body: RETIRED }))
  const res = await post()
  assert.equal(res.status, 500)
  assert.match(await res.text(), /WorkerAlreadyRetired/)
  assert.equal(seen.length, 4)
})

test('other answers pass through: a redirect, an empty body, a 429', { timeout: 10_000 }, async () => {
  answers = [{ status: 302, body: '', headers: { location: '/x' } }, { status: 429, body: '{"error":"rate"}' }]
  const redirect = await fetch(`${base}/edge/auth-verify?t=1`, { redirect: 'manual' })
  assert.equal(redirect.status, 302)
  assert.equal(redirect.headers.get('location'), '/x')
  assert.equal((await post()).status, 429)
  assert.equal(seen.length, 2)
})

test('a direct call from node is repeated by the same rule', { timeout: 10_000 }, async () => {
  const url = `http://127.0.0.1:${upstream.address().port}/functions/v1/check-voucher`
  const call = () => fetchEdge(url, { method: 'POST', headers: { cookie: 'a=1' }, body: '{"code":"ABC"}' }, { log: () => {} })

  answers = [{ status: 500, body: RETIRED, gzip: true }, { status: 200, body: '{"ok":true}' }]
  assert.deepEqual(await (await call()).json(), { ok: true })
  assert.equal(seen.length, 2)
  assert.deepEqual(seen[1], seen[0])

  seen = []
  answers = [{ status: 500, body: OWN_500 }]
  const own = await call()
  assert.equal(own.status, 500)
  assert.equal(await own.text(), OWN_500)
  assert.equal(seen.length, 1)

  seen = []
  answers = Array.from({ length: 9 }, () => ({ status: 500, body: RETIRED }))
  const last = await call()
  assert.equal(last.status, 500)
  assert.match(await last.text(), /WorkerAlreadyRetired/)
  assert.equal(seen.length, 4)
})
