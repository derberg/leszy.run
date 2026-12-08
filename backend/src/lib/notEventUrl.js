// A search or map address is never an event's page, form or rules, whatever
// it names. Seen in scraper_all on 2026-12-08:
// - elektronicznezapisy takes the first external link of an event description
//   as its website, and organizers link the venue on Google Maps
//   (google.com/maps/search/Wejherowo,+ul.+Sobieskiego+255) or paste a Google
//   search they ran (google.com/search?q=Domki+Letniskowe+Frida...);
// - the enricher's page discovery took an events directory's "Zapisy" link to
//   google.com/search?q=Strzelinski%20Rogaining%20registration as the sign-up.
const SEARCH_OR_MAP = [
  [/(^|\.)google\.[a-z.]+$/, /^\/(search|maps|url)\b/],
  [/^maps\.google\.[a-z.]+$/, /./],
  [/^maps\.app\.goo\.gl$/, /./],
  [/^goo\.gl$/, /^\/maps\b/],
  [/(^|\.)bing\.com$/, /^\/(search|maps)\b/],
  [/(^|\.)duckduckgo\.com$/, /./],
  [/^search\.brave\.com$/, /./],
  [/(^|\.)yandex\.[a-z]+$/, /^\/(search|maps)\b/],
  [/(^|\.)openstreetmap\.org$/, /./],
  [/(^|\.)mapy\.(cz|com)$/, /./],
]

export function isSearchOrMapUrl(url) {
  let u
  try { u = new URL(url) } catch { return false }
  const host = u.hostname.toLowerCase().replace(/^www\./, '')
  return SEARCH_OR_MAP.some(([h, p]) => h.test(host) && p.test(u.pathname))
}

/** The URL, or null when it is a search or map address. */
export function eventUrl(url) {
  return url && !isSearchOrMapUrl(url) ? url : null
}
