// GET /events/<slug> (rewritten here by vercel.json when no static page
// exists): the SPA shell with the event's own title, description and Open
// Graph tags. A link preview (Facebook, Messenger, Slack) runs no JavaScript,
// so without this every upcoming event shared as the homepage. The page itself
// is unchanged: the same index.html and bundle, and useSeo() still sets the
// tags in the browser. A past event keeps its pre-rendered page, which Vercel
// serves before any rewrite. A slug that names no public or unlisted event gets a real
// 404 with the noindex shell (the app still boots and shows its own "not found"); before,
// it was the shell at HTTP 200, a soft 404 for Google. A failed read still sends the
// plain shell at 200, uncached.
//
// Imports by relative path only (see api/event.js).
import { readFileSync } from 'node:fs'
import { createClient } from '@supabase/supabase-js'
import { injectShareMeta, isEventSlug, readEventShareFields } from '../src/lib/eventShareMeta.js'
import { publicEvent } from '../src/lib/shopFeatures.js'
import { sendNotFound } from '../src/lib/notFoundPage.js'

// Copied into the function by `includeFiles` in vercel.json.
const SHELL_URL = new URL('../dist/index.html', import.meta.url)

let supabase = null

function publicClient() {
  supabase ??= createClient(
    process.env.VITE_SUPABASE_URL?.trim(),
    process.env.VITE_SUPABASE_ANON_KEY?.trim(),
    {
      auth: { persistSession: false },
      // The page waits for this read, so a slow Supabase costs 3 s at most
      // before the plain shell goes out.
      global: { fetch: (url, opts) => fetch(url, { ...opts, signal: AbortSignal.timeout(3000) }) },
    },
  )
  return supabase
}

function send(res, html, cacheControl) {
  res.statusCode = 200
  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  for (const [k, v] of Object.entries(cacheControl)) res.setHeader(k, v)
  res.end(html)
}

// A 404 short and with no stale copy: an event published minutes after someone hit its
// address must not keep a "404" link preview for long.
const NOT_FOUND_CACHE = { 'Vercel-CDN-Cache-Control': 'max-age=60' }

const CACHED = {
  'Vercel-CDN-Cache-Control': 'max-age=300, stale-while-revalidate=86400, stale-if-error=86400',
  'Cache-Control': 'public, max-age=0, must-revalidate',
}

// The plain shell after an error is never cached: the next request tries again.
const NO_STORE = { 'Cache-Control': 'no-store' }

let shell = null
const shellOnce = () => (shell ??= readFileSync(SHELL_URL, 'utf8'))

/** The handler with its reads injectable, so tests need no build and no network. */
export function createHandler({ readShell = shellOnce, client = publicClient, env = process.env } = {}) {
  return async function handler(req, res) {
    const shell = readShell()
    const params = new URL(req.url, 'http://localhost').searchParams
    const slug = params.get('slug')
    // ?z=1: the link a runner shares from the registration page.
    const signedUp = params.get('z') === '1'
    // /events/<slug>/voucher (vercel.json): the gift voucher page, with its own title and image.
    const voucher = params.get('voucher') === '1'
    // /events/<slug>/sklep (vercel.json): the extras shop. Titled „Sklepik” only while /api/event
    // says it sells something (shopPickup); else the event's own preview, noindex.
    const shop = params.get('shop') === '1'
    // An address that names no event gets the app too, which shows its own "not found",
    // but at HTTP 404: the page must never break because the preview could not be made.
    if (!isEventSlug(slug)) return sendNotFound(res, shell, NOT_FOUND_CACHE)
    try {
      const fields = await readEventShareFields(client(), slug, {
        shopOpen: (registration) => Boolean(publicEvent(registration, env, req.headers?.['x-registration-money'] ?? null).shopPickup),
      })
      if (!fields) return sendNotFound(res, shell, NOT_FOUND_CACHE)
      send(res, injectShareMeta(shell, fields, slug, { signedUp, voucher, shop }), CACHED)
    } catch (err) {
      console.error(`[api/event-page] ${slug}: ${err.message}`)
      send(res, shell, NO_STORE)
    }
  }
}

export default createHandler()
