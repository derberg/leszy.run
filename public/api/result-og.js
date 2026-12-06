// GET /api/result-og?slug=<slug>&nr=<bib>[&v=story]: the image of one runner's
// result. 1200x630 is the link preview api/result-page.js points og:image at;
// `&v=story` is the 1080x1920 picture the results page offers a runner to
// save and post. Drawn by renderResultOg() (scripts/generate-result-og.js) from
// the same line the preview's text uses. Anything it cannot describe (unknown
// bib, runner still on course, ambiguous bib) gets the site's own image.
//
// Imports by relative path only (see api/event.js).
import { isEventSlug } from '../src/lib/eventShareMeta.js'
import { resultShareLine } from '../src/lib/resultShare.js'
import { useBundledFonts } from '../src/lib/ogFonts.js'
import { loadEvent, loadSnapshot } from '../src/lib/resultShareData.js'

const BIB = /^\d{1,6}$/

let render = null

async function renderer() {
  if (!render) {
    useBundledFonts()
    ;({ renderResultOg: render } = await import('../scripts/generate-result-og.js'))
  }
  return render
}

function fallback(res, cacheControl) {
  res.statusCode = 302
  res.setHeader('Location', '/og-image.png')
  for (const [k, v] of Object.entries(cacheControl)) res.setHeader(k, v)
  res.end()
}

// A result is final once shown, and a crawler caches the image itself.
const CACHED = {
  'Vercel-CDN-Cache-Control': 'max-age=300, stale-while-revalidate=86400',
  'Cache-Control': 'public, max-age=300',
}
// A runner on course has no result yet, but will: the fallback must not stick.
const SHORT = {
  'Vercel-CDN-Cache-Control': 'max-age=60',
  'Cache-Control': 'public, max-age=60',
}
const NO_STORE = { 'Cache-Control': 'no-store' }

/** The handler with its reads and the renderer injectable, so tests need no network. */
export function createHandler({
  loadEvent: readEvent = loadEvent,
  loadSnapshot: readSnapshot = loadSnapshot,
  shareLine = resultShareLine,
  render: draw = async (...args) => (await renderer())(...args),
} = {}) {
  return async function handler(req, res) {
    // One spelling of the query string, so the CDN keeps one entry per runner.
    const params = new URL(req.url, 'http://localhost').searchParams
    const slug = params.get('slug')
    const nr = params.get('nr')
    const v = params.get('v')
    const keys = [...params.keys()]
    const spelled = keys.length === 2 || (keys.length === 3 && v === 'story')
    if (!spelled || !isEventSlug(slug) || !BIB.test(nr || '')) return fallback(res, CACHED)
    try {
      const event = await readEvent(slug)
      const line = event && shareLine(await readSnapshot(event, req), nr)
      if (!line) return fallback(res, SHORT)
      const png = await draw(line, event, {
        format: v === 'story' ? 'story' : 'link',
        footer: `leszy.run/events/${slug}/results`,
      })
      res.statusCode = 200
      res.setHeader('Content-Type', 'image/png')
      for (const [k, val] of Object.entries(CACHED)) res.setHeader(k, val)
      res.end(png)
    } catch (err) {
      console.error(`[api/result-og] ${slug}: ${err.message}`)
      fallback(res, NO_STORE)
    }
  }
}

export default createHandler()
