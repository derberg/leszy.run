// Read a page the way a browser shows it. A JavaScript single-page app
// (portal.zmierzymyczas.pl/events/<slug>) answers every address, a made-up one
// too, with the same empty shell, so curl and a plain fetch prove nothing about
// it. A headless Chromium runs the app, and what it renders (title, h1, text)
// can be judged like any page. Measured 2026-12-14: six 2027 portal slugs
// rendered their race's name in the title and h1, a made-up slug rendered
// "Wydarzenie nie zostało znalezione".
//
// One browser is launched lazily and shared; call closeBrowser() when done.
// renderPage never throws: a failure is { error }.

let browserPromise = null

async function browser() {
  if (!browserPromise) {
    const p = (async () => {
      const { chromium } = await import('playwright')
      const b = await chromium.launch({ headless: true })
      // A crashed browser must not stay cached as the shared one.
      b.on('disconnected', () => { if (browserPromise === p) browserPromise = null })
      return b
    })()
    browserPromise = p
    // A failed launch must not stay cached either.
    p.catch(() => { if (browserPromise === p) browserPromise = null })
  }
  return browserPromise
}

/** Close the shared browser, if one was launched. */
export async function closeBrowser() {
  const p = browserPromise
  browserPromise = null
  if (!p) return
  try { await (await p).close() } catch {}
}

/**
 * @param {string} url
 * @param {{ waitMs?: number, timeoutMs?: number }} [opts]
 * @returns {Promise<{ finalUrl?: string, status?: number|null, title?: string,
 *   h1?: string[], text?: string, html?: string, error?: string }>}
 */
export async function renderPage(url, { waitMs = 3000, timeoutMs = 45000 } = {}) {
  let context
  try {
    const b = await browser()
    context = await b.newContext({ locale: 'pl-PL' })
    const page = await context.newPage()
    page.setDefaultTimeout(timeoutMs)
    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs })
    // networkidle never comes on a page that polls; the fixed wait still runs.
    await page.waitForLoadState('networkidle', { timeout: Math.min(timeoutMs, 15000) }).catch(() => {})
    if (waitMs > 0) await page.waitForTimeout(waitMs)
    const title = (await page.title()) || ''
    const h1 = (await page.$$eval('h1', els => els.map(e => (e.innerText || e.textContent || '').trim()).filter(Boolean))) || []
    const text = (await page.evaluate(() => (document.body ? document.body.innerText : '') || '')).replace(/[ \t]+/g, ' ').trim()
    const html = await page.content()
    return { finalUrl: page.url(), status: response ? response.status() : null, title: title.trim(), h1, text, html }
  } catch (err) {
    return { error: String(err?.message || err).split('\n')[0].slice(0, 200) }
  } finally {
    if (context) { try { await context.close() } catch {} }
  }
}

// Text a single-page app shows for an address it has no record of.
const NOT_FOUND = /nie\s+zosta[łl][aoy]?\s+znalezion|nie\s+znaleziono|nie\s+istnieje|page\s+not\s+found|not\s+found|\b404\b/i

/** Whether a rendered page says the address is unknown. */
export function looksNotFound(rendered) {
  if (!rendered || rendered.error) return false
  return NOT_FOUND.test([rendered.title, ...(rendered.h1 || [])].join(' ')) ||
    (String(rendered.text || '').length < 600 && NOT_FOUND.test(rendered.text || ''))
}

/** The same address with its last path segment replaced by a random slug. */
export function controlUrl(url) {
  const u = new URL(url)
  const parts = u.pathname.split('/')
  let i = parts.length - 1
  while (i > 0 && parts[i] === '') i--
  const slug = `nieistniejace-wydarzenie-${Math.random().toString(36).slice(2, 10)}`
  if (i <= 0) parts.push(slug)
  else parts[i] = slug
  u.pathname = parts.join('/')
  u.search = ''
  u.hash = ''
  return u.toString()
}

/** Whether the real page tells itself apart from the made-up control address. */
export function differsFromControl(real, control) {
  if (!real || real.error) return false
  if (!control || control.error) return false
  if (looksNotFound(control) && !looksNotFound(real)) return true
  const head = r => [r.title || '', ...(r.h1 || [])].join(' | ').trim()
  return head(real) !== head(control) && !looksNotFound(real)
}
