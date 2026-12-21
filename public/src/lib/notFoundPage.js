// The answer to an address that is no page: HTTP 404 with the SPA shell, marked noindex.
// The browser still boots the same app, which renders its own "not found" view (or the
// page, for a route the server cannot judge), so people see no change; a crawler sees a
// real 404 instead of a 200 that says "index, follow" with the homepage as canonical,
// which Google counts as a soft 404.
//
// No imports: the Vercel Functions in api/ use this (see api/event.js).

const NOT_FOUND_TITLE = '404 — Strona nie znaleziona'

/** The shell, marked noindex, without the homepage's canonical, og:url or title. */
export function notFoundShell(shell) {
  return String(shell)
    .replace(/<meta name="robots" content="[^"]*"\s*\/?>/, '<meta name="robots" content="noindex, follow" />')
    .replace(/<!--[^>]*?canonical[\s\S]*?-->\s*/, '')
    .replace(/<link rel="canonical" href="[^"]*"\s*\/?>\s*/, '')
    .replace(/<meta property="og:url" content="[^"]*"\s*\/?>\s*/, '')
    .replace(/<title>[^<]*<\/title>/, `<title>${NOT_FOUND_TITLE}</title>`)
}

/**
 * Send the 404. The CDN keeps it until the next deployment purges it (the same as the
 * 200 it replaces), except where the caller passes its own cache headers.
 */
export function sendNotFound(res, shell, cache = { 'Vercel-CDN-Cache-Control': 'max-age=86400' }) {
  res.statusCode = 404
  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  res.setHeader('X-Robots-Tag', 'noindex')
  res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate')
  for (const [k, v] of Object.entries(cache)) res.setHeader(k, v)
  res.end(notFoundShell(shell))
}
