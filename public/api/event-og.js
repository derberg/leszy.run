// GET /api/event-og?slug=<slug>: the 1200x630 link preview image of one
// leszy.run event. `&v=z` is the „JESTEM NA LIŚCIE STARTOWEJ” variant a runner
// shares from the registration page, `&v=story` the same as a 1080x1920
// Instagram story. Each is drawn by renderLeszyrunEventOg() (scripts/generate-event-og.js)
// and cached by Vercel's CDN. `&v=voucher` is the gift voucher page's image (/events/<slug>/voucher),
// drawn by renderGiftVoucherOg() (scripts/generate-voucher-og.js) in the occasion of the season. api/event-page.js and the pre-rendered past event
// pages point og:image here. An unknown slug gets the site's own image.
//
// Imports by relative path only (see api/event.js).
import { createClient } from '@supabase/supabase-js'
import { useBundledFonts } from '../src/lib/ogFonts.js'
import { isEventSlug, readEventShareFields, shortBlurb } from '../src/lib/eventShareMeta.js'

let render = null
let renderVoucher = null

async function renderer() {
  if (!render) {
    useBundledFonts()
    ;({ renderLeszyrunEventOg: render } = await import('../scripts/generate-event-og.js'))
  }
  return render
}

async function voucherRenderer() {
  if (!renderVoucher) {
    useBundledFonts()
    renderVoucher = await import('../scripts/generate-voucher-og.js')
  }
  return renderVoucher
}

let supabase = null

function client() {
  supabase ??= createClient(
    process.env.VITE_SUPABASE_URL?.trim(),
    process.env.VITE_SUPABASE_ANON_KEY?.trim(),
    {
      auth: { persistSession: false },
      global: { fetch: (url, opts) => fetch(url, { ...opts, signal: AbortSignal.timeout(8000) }) },
    },
  )
  return supabase
}

function fallback(res, cacheControl) {
  res.statusCode = 302
  res.setHeader('Location', '/og-image.png')
  for (const [k, v] of Object.entries(cacheControl)) res.setHeader(k, v)
  res.end()
}

// A preview image is fetched once per share, by a crawler that caches it
// itself, so an hour is fresh enough for a renamed event.
const CACHED = {
  'Vercel-CDN-Cache-Control': 'max-age=3600, stale-while-revalidate=86400, stale-if-error=86400',
  'Cache-Control': 'public, max-age=3600',
}
const NO_STORE = { 'Cache-Control': 'no-store' }

const VARIANTS = {
  z: { signedUp: true },
  story: { signedUp: true, format: 'story' },
  voucher: { voucher: true },
}
const VOUCHER_OCCASIONS = new Set(['swieta', 'prezent', 'walentynki', 'urodziny'])

export default async function handler(req, res) {
  // One spelling of the query string, so the CDN keeps one entry per event.
  const params = new URL(req.url, 'http://localhost').searchParams
  const slug = params.get('slug')
  const v = params.get('v')
  const keys = [...params.keys()]
  const o = params.get('o')
  // &v=voucher carries the occasion (&o=…), so each season is its own address; anything else is
  // slug alone or slug and v.
  const spelled = keys.length === 1
    || (keys.length === 2 && VARIANTS[v] && v !== 'voucher')
    || (keys.length === 3 && v === 'voucher' && VOUCHER_OCCASIONS.has(o))
  if (!spelled || !isEventSlug(slug)) return fallback(res, CACHED)
  try {
    const fields = await readEventShareFields(client(), slug)
    if (!fields) return fallback(res, CACHED)
    if (v === 'voucher') {
      const { renderGiftVoucherOg } = await voucherRenderer()
      const png = await renderGiftVoucherOg(
        { name: fields.name, date: fields.date, location: fields.location },
        { occasion: o, footer: `leszy.run/events/${slug}/voucher` },
      )
      res.statusCode = 200
      res.setHeader('Content-Type', 'image/png')
      for (const [k, val] of Object.entries(CACHED)) res.setHeader(k, val)
      return res.end(png)
    }
    const png = await (await renderer())({
      name: fields.name,
      date: fields.date,
      location: fields.location,
      charity: fields.charity,
      blurb: shortBlurb(fields.description, 160),
      tags: fields.tags,
    }, { footer: `leszy.run/events/${slug}`, ...(VARIANTS[v] || {}) })
    res.statusCode = 200
    res.setHeader('Content-Type', 'image/png')
    for (const [k, v] of Object.entries(CACHED)) res.setHeader(k, v)
    res.end(png)
  } catch (err) {
    console.error(`[api/event-og] ${slug}: ${err.message}`)
    fallback(res, NO_STORE)
  }
}
