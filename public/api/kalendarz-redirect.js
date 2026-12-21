// GET /kalendarz/<path> with no pre-rendered page (rewritten here by vercel.json; Vercel
// serves a static file before any rewrite, so a live race page never reaches this): a 308
// to the new address when <path> is an old or former race address, the SPA shell for the
// SPA's own /kalendarz routes (SPA_PATHS), else a real 404 with the noindex shell. The 404
// used to be the shell at HTTP 200, which Google reads as a soft 404; the app still boots
// from the 404 page and shows its own "not found", and an in-app load
// (loadKalendarzPage) already treats a non-OK answer as no page.
//
// The addresses come from generated/kalendarz-redirects.json, written by
// scripts/generate-event-pages.js and copied in by `includeFiles` in vercel.json. Real
// permanent redirects instead of meta-refresh stub pages: Google calls a client-side
// redirect a last resort, and Vercel's bulk redirects cost extra past 1,000 addresses.
//
// Imports by relative path only (see api/event.js).
import { readFileSync } from 'node:fs'
import { sendNotFound } from '../src/lib/notFoundPage.js'

const REDIRECTS_URL = new URL('../generated/kalendarz-redirects.json', import.meta.url)
const SHELL_URL = new URL('../dist/index.html', import.meta.url)

// /kalendarz/<path> routes of src/App.jsx with no pre-rendered page.
export const SPA_PATHS = new Set(['/kalendarz/dodaj'])

let targets = null
// False when the list could not be read: then no miss is a sure 404.
let listLoaded = true
let shell = null

/** source → destination, from the generated rows. */
export function redirectMap(rows) {
  return new Map(rows.map(r => [r.source, r.destination]))
}

/**
 * The old address a request names: `/kalendarz/<path>` without a trailing slash or
 * `/index.html` (the SPA fetches `/kalendarz/<path>/index.html` on in-app navigation).
 */
export function oldAddress(path) {
  const p = String(path || '').replace(/\/index\.html$/, '').replace(/\/+$/, '')
  return `/kalendarz/${p}`
}

function loadTargets() {
  try {
    return redirectMap(JSON.parse(readFileSync(REDIRECTS_URL, 'utf8')))
  } catch (err) {
    // No list: every address gets the shell at 200, as before this function existed,
    // rather than a 404 on every old address Google has indexed.
    console.error('kalendarz-redirect: no redirect list', err.message)
    listLoaded = false
    return new Map()
  }
}

export default function handler(req, res, redirects = null, shellHtml = null) {
  targets ??= redirects ?? loadTargets()
  const url = new URL(req.url, 'http://localhost')
  const target = targets.get(oldAddress(url.searchParams.get('path')))
  // The CDN keeps either answer until the next deployment, which purges it.
  res.setHeader('Vercel-CDN-Cache-Control', 'max-age=86400')
  if (target) {
    url.searchParams.delete('path')
    const query = url.searchParams.toString()
    res.statusCode = 308
    res.setHeader('Location', query ? `${target}?${query}` : target)
    res.setHeader('Cache-Control', 'public, max-age=3600')
    return res.end()
  }
  shell ??= shellHtml ?? readFileSync(SHELL_URL, 'utf8')
  if (listLoaded && !SPA_PATHS.has(oldAddress(url.searchParams.get('path')))) {
    // A miss is an address that is no race page and no old one: rare, and only a path.
    console.log('kalendarz-redirect: no page for', req.url)
    return sendNotFound(res, shell)
  }
  res.statusCode = 200
  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate')
  res.end(shell)
}
