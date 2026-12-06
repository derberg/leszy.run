// GET /events/<slug>/results?nr=<bib> (rewritten here by vercel.json): the SPA
// shell with that runner's result in its link-preview tags. A runner shares
// this link on Facebook or Messenger, whose crawler runs no JavaScript, so
// without this the preview is the generic event page. The page itself is
// unchanged: the same index.html and bundle. Anything this cannot describe
// (unknown bib, runner still on course, ambiguous bib) falls back to the
// event's own preview, then to the plain shell.
//
// Imports by relative path only (see api/event.js).
import { readFileSync } from 'node:fs'
import { injectShareMeta, isEventSlug, readEventShareFields } from '../src/lib/eventShareMeta.js'
import { injectResultMeta, resultShareLine } from '../src/lib/resultShare.js'
import { client, loadEvent, loadSnapshot } from '../src/lib/resultShareData.js'

// Copied into the function by `includeFiles` in vercel.json.
const SHELL_URL = new URL('../dist/index.html', import.meta.url)

const BIB = /^\d{1,6}$/

let shell = null

function send(res, html, cacheControl) {
  res.statusCode = 200
  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  for (const [k, v] of Object.entries(cacheControl)) res.setHeader(k, v)
  res.end(html)
}

const CACHED = {
  'Vercel-CDN-Cache-Control': 'max-age=60, stale-while-revalidate=600, stale-if-error=600',
  'Cache-Control': 'public, max-age=0, must-revalidate',
}

// No line yet is not final: right after a finish the CDN's copy of /api/results can be one
// poll older than the runner's browser, and the crawler must not keep the fallback.
const SHORT = {
  'Vercel-CDN-Cache-Control': 'max-age=5',
  'Cache-Control': 'no-store',
}

// The plain shell after an error or a bad request is never cached.
const NO_STORE = { 'Cache-Control': 'no-store' }

/** The handler with its reads injectable, so tests need no network. */
export function createHandler({
  loadShell = () => (shell ??= readFileSync(SHELL_URL, 'utf8')),
  loadEvent: readEvent = loadEvent,
  loadSnapshot: readSnapshot = loadSnapshot,
  readEventFields = slug => readEventShareFields(client(), slug),
} = {}) {
  return async function handler(req, res) {
    const html = loadShell()
    const params = new URL(req.url, 'http://localhost').searchParams
    const slug = params.get('slug')
    const nr = params.get('nr')
    if (!isEventSlug(slug) || !BIB.test(nr || '')) return send(res, html, NO_STORE)
    try {
      const event = await readEvent(slug)
      if (event) {
        const line = resultShareLine(await readSnapshot(event, req), nr)
        if (line) return send(res, injectResultMeta(html, line, event, slug), CACHED)
      }
      const fields = await readEventFields(slug)
      send(res, fields ? injectShareMeta(html, fields, slug) : html, SHORT)
    } catch (err) {
      console.error(`[api/result-page] ${slug}: ${err.message}`)
      send(res, html, NO_STORE)
    }
  }
}

export default createHandler()
