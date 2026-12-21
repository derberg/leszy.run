import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { oldAddress, redirectMap } from '../../api/kalendarz-redirect.js'

test('an old address is found with or without a trailing slash or index.html', () => {
  assert.equal(oldAddress('bieg-2026-11-11'), '/kalendarz/bieg-2026-11-11')
  assert.equal(oldAddress('bieg-2026-11-11/'), '/kalendarz/bieg-2026-11-11')
  assert.equal(oldAddress('bieg-2026-11-11/index.html'), '/kalendarz/bieg-2026-11-11')
  assert.equal(oldAddress('bieg/2026-11-11'), '/kalendarz/bieg/2026-11-11')
  const map = redirectMap([{ source: '/kalendarz/a', destination: '/kalendarz/b', statusCode: 308 }])
  assert.equal(map.get(oldAddress('a/')), '/kalendarz/b')
  assert.equal(map.get(oldAddress('c')), undefined)
})

test('vercel.json sends /kalendarz/* with no file to the redirect function before the SPA catch-all', () => {
  const v = JSON.parse(readFileSync(new URL('../../vercel.json', import.meta.url), 'utf8'))
  const i = v.rewrites.findIndex(r => r.destination.startsWith('/api/kalendarz-redirect'))
  const spa = v.rewrites.findIndex(r => r.destination === '/index.html')
  assert.ok(i >= 0 && i < spa)
  assert.match(v.functions['api/kalendarz-redirect.js'].includeFiles, /generated\/kalendarz-redirects\.json/)
  assert.equal(v.bulkRedirectsPath, undefined)
})

// The source index.html stands in for the built shell, so CI runs this without a build.
const SHELL = readFileSync(new URL('../../index.html', import.meta.url), 'utf8')

test('the function answers 308 with the query kept, the shell for an SPA route, else a 404', async () => {
  const { default: handler } = await import('../../api/kalendarz-redirect.js')
  const run = (url) => {
    const res = { headers: {}, setHeader(k, v) { this.headers[k] = v }, end(body) { this.body = body } }
    handler({ url }, res, redirectMap([{ source: '/kalendarz/stary', destination: '/kalendarz/nowy', statusCode: 308 }]), SHELL)
    return res
  }
  const hit = run('/api/kalendarz-redirect?path=stary%2Findex.html&utm_source=fb')
  assert.equal(hit.statusCode, 308)
  assert.equal(hit.headers.Location, '/kalendarz/nowy?utm_source=fb')
  const miss = run('/api/kalendarz-redirect?path=nie-ma')
  assert.equal(miss.statusCode, 404)
  assert.equal(miss.headers['Content-Type'], 'text/html; charset=utf-8')
  assert.match(miss.body, /<meta name="robots" content="noindex, follow"/)
  assert.doesNotMatch(miss.body, /rel="canonical"/)
  const inApp = run('/api/kalendarz-redirect?path=nie-ma%2F2026-01-01%2Findex.html')
  assert.equal(inApp.statusCode, 404)
  const spa = run('/api/kalendarz-redirect?path=dodaj')
  assert.equal(spa.statusCode, 200)
  assert.doesNotMatch(spa.body, /noindex/)
})
