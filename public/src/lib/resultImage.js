// The „Obrazek” button of the results page: the story picture of a runner's
// result, from api/result-og.js.

const SHOWN = new Set(['final', 'dnf', 'dsq', 'dns'])

/**
 * Whether there is a result to draw: a place and time, or a status. A runner
 * still on course gets none. Kept in one place so a relay member's team
 * result can be added to it.
 */
export function hasResultImage(summary, bibNumber) {
  return bibNumber != null && SHOWN.has(summary?.positionType)
}

export function resultImageUrl(slug, bibNumber) {
  return `/api/result-og?slug=${encodeURIComponent(slug)}&nr=${encodeURIComponent(bibNumber)}&v=story`
}

/** True when a response is the runner's PNG and not the site's fallback image. */
export function isResultImage(res) {
  return res.ok
    && (res.headers.get('content-type') || '').startsWith('image/png')
    && !(res.url || '').endsWith('/og-image.png')
}
