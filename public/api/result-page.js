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
import { createClient } from '@supabase/supabase-js'
import { injectShareMeta, isEventSlug, readEventShareFields } from '../src/lib/eventShareMeta.js'
import { injectResultMeta, resultShareLine } from '../src/lib/resultShare.js'
import { buildResultsSnapshot } from '../src/lib/resultsSnapshot.js'

// Copied into the function by `includeFiles` in vercel.json.
const SHELL_URL = new URL('../dist/index.html', import.meta.url)

const BIB = /^\d{1,6}$/

let shell = null
let supabase = null

function client() {
  supabase ??= createClient(
    process.env.VITE_SUPABASE_URL?.trim(),
    process.env.VITE_SUPABASE_ANON_KEY?.trim(),
    {
      auth: { persistSession: false },
      // The page waits for this read; the plain shell goes out after 8 s at most.
      global: { fetch: (url, opts) => fetch(url, { ...opts, signal: AbortSignal.timeout(8000) }) },
    },
  )
  return supabase
}

/** The event by slug, public or unlisted only; null otherwise. */
async function loadEvent(slug) {
  const { data, error } = await client()
    .from('events')
    .select('id, name, date, visibility')
    .eq('slug', slug)
    .limit(1)
  if (error) throw new Error(error.message)
  const row = data?.[0]
  if (!row?.name || (row.visibility !== 'public' && row.visibility !== 'unlisted')) return null
  return { id: row.id, name: row.name, date: (row.date || '').slice(0, 10) }
}

/**
 * In production the snapshot comes from our own /api/results, which the CDN
 * caches (3 s while a race runs, else 60 s), so a shared link going round a
 * crowd adds no Supabase load. A preview deployment sits behind Vercel
 * authentication, where a request to its own address would get a 401, so
 * there the snapshot is built directly.
 */
async function loadSnapshot(event, req) {
  if (process.env.VERCEL_ENV !== 'production') return buildResultsSnapshot(client(), event.id)
  const res = await fetch(`https://${req.headers.host}/api/results?event=${event.id}`, {
    signal: AbortSignal.timeout(8000),
  })
  if (!res.ok) throw new Error(`/api/results answered ${res.status}`)
  return res.json()
}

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
      send(res, fields ? injectShareMeta(html, fields, slug) : html, CACHED)
    } catch (err) {
      console.error(`[api/result-page] ${slug}: ${err.message}`)
      send(res, html, NO_STORE)
    }
  }
}

export default createHandler()
