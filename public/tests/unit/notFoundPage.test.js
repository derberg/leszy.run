import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { notFoundShell, sendNotFound } from '../../src/lib/notFoundPage.js'

const INDEX = readFileSync(new URL('../../index.html', import.meta.url), 'utf8')
const vercel = JSON.parse(readFileSync(new URL('../../vercel.json', import.meta.url), 'utf8'))

test('the 404 shell is noindex, has no canonical or og:url, and keeps the app', () => {
  const html = notFoundShell(INDEX)
  assert.match(html, /<meta name="robots" content="noindex, follow" \/>/)
  assert.doesNotMatch(html, /rel="canonical"/)
  assert.doesNotMatch(html, /og:url/)
  assert.match(html, /<title>404 — Strona nie znaleziona<\/title>/)
  assert.match(html, /<div id="root">/)
  assert.match(html, /<script type="module"/)
})

test('sendNotFound answers 404 with X-Robots-Tag', () => {
  const res = { headers: {}, setHeader(k, v) { this.headers[k] = v }, end(b) { this.body = b } }
  sendNotFound(res, INDEX)
  assert.equal(res.statusCode, 404)
  assert.equal(res.headers['X-Robots-Tag'], 'noindex')
  assert.match(res.body, /noindex, follow/)
})

// Vercel's rewrite source → RegExp, for the forms vercel.json uses: literal paths, a
// leading (a|b|…) group, :name and :path*. Strict like Vercel (path-to-regexp, strict):
// `:path*` is zero or more whole segments and never takes a trailing slash, so an address
// ending in `/` needs its own rule.
function sourceRegExp(source) {
  const re = source
    .replace(/\/:path\*/g, '\u0000')
    .replace(/:[a-z]+/g, '[^/]+')
    .replace(/\u0000/g, '(?:/[^/]+(?:/[^/]+)*)?')
  return new RegExp(`^${re}$`)
}

/** Where a path with no static file goes: the first rewrite whose source matches. */
function destinationOf(path) {
  const r = vercel.rewrites.find(x => !x.has && sourceRegExp(x.source).test(path))
  return r?.destination ?? null
}

test('every SPA route of App.jsx reaches the shell, a made-up address the 404', () => {
  const app = readFileSync(new URL('../../src/App.jsx', import.meta.url), 'utf8')
  // Any <Route …> with a top-level path, whatever its attribute order or quotes.
  const top = [...app.matchAll(/<Route\b[^>]*?\bpath=\{?["'`](\/[^"'`]*)["'`]/g)].map(m => m[1])
  assert.ok(top.length > 30)
  for (const route of top) {
    // Static pages, or a function of their own; /listy/* are all static files, so an
    // unknown one is a 404.
    if (route === '/' || route === '/kalendarz' || route.startsWith('/kalendarz/') || route === '/listy/*') continue
    const path = route.replace('/*', '/x').replace(/:[A-Za-z]+/g, 'x-1')
    const dest = destinationOf(path)
    assert.ok(dest === '/index.html' || dest?.startsWith('/api/event-page'), `${route} → ${dest}`)
    assert.equal(destinationOf(`${path}/`), '/index.html', `${route}/`)
  }
  for (const path of ['/profil/wyniki', '/klub/x/wydarzenia/1/podglad', '/events/x/results/live'])
    assert.equal(destinationOf(path), '/index.html', path)
  for (const path of ['/zz-nope', '/zapisy/zz', '/listy/zz-nope', '/loginx', '/regulamin/zz'])
    assert.equal(destinationOf(path), '/api/not-found', path)
  assert.match(destinationOf('/kalendarz/zz-nope'), /^\/api\/kalendarz-redirect/)
  assert.match(destinationOf('/kalendarz/zz-nope/'), /^\/api\/kalendarz-redirect/)
  assert.match(vercel.functions['api/not-found.js'].includeFiles, /dist\/index\.html/)
})

test('the SPA kalendarz routes are in SPA_PATHS, so they never answer 404', async () => {
  const { SPA_PATHS } = await import('../../api/kalendarz-redirect.js')
  const app = readFileSync(new URL('../../src/App.jsx', import.meta.url), 'utf8')
  const literal = [...app.matchAll(/<Route\b[^>]*?\bpath=\{?["'`](\/kalendarz\/[^"'`:]+)["'`]/g)].map(m => m[1])
  assert.ok(literal.length >= 1)
  for (const route of literal) assert.ok(SPA_PATHS.has(route), route)
})
