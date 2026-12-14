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

// A site's home page is never a sign-up form. The enricher refuses one from a
// search (is_bare_origin), but a scraper column went in unchecked: on
// 2026-12-14 biegigorskie's ZAPISY cell gave Zimowy Bieg Zbója
// https://www.biegzboja.pl/ as its registration_url, and six more future rows
// carried a bare origin the same way (Rzeźnik, Loop Run, Babia Góra, Kasprowy,
// herkules' biegikoszalin.eu/). A root of a host whose first label says it is
// a registration site (rejestracja.maratonwarszawski.com, zapisy.*) is the
// sign-up page itself and is kept. A query string names an event
// (site.pl/?event=12), so it is not a root.
const REGISTRATION_SUBDOMAIN = /^(rejestracja|zapisy|zgloszeni[ae]|formularz|registration|register|signup|entries|entry)\b/

export function isSiteRoot(url) {
  if (!url) return false
  let u
  try { u = new URL(url) } catch { return false }
  if (u.pathname !== '/' && u.pathname !== '') return false
  if (u.search) return false
  const host = u.hostname.toLowerCase().replace(/^www\./, '')
  return !REGISTRATION_SUBDOMAIN.test(host)
}

// Registration platforms and portals: their home page lists every event, so it
// is neither one event's sign-up nor its website.
const PLATFORM_HOST = /(^|\.)(b4sportonline\.pl|dostartu\.pl|datasport\.pl|elektronicznezapisy\.pl|zapisyonline\.pl|timekeeper\.pl|foxter-sport\.pl|plus-timing\.pl|e-gepard\.eu|sts-timing\.pl|zapisy\.info|maratonypolskie\.pl|biegigorskie\.pl|motivato\.pl|facebook\.com)$/

/**
 * Registration and website for a merged row: a site root given as the
 * registration URL becomes the website when none is known, else it is dropped.
 */
export function registrationAndWebsite(registrationUrl, website) {
  if (!isSiteRoot(registrationUrl)) return { registration_url: registrationUrl || null, website: website || null }
  const host = new URL(registrationUrl).hostname.toLowerCase().replace(/^www\./, '')
  const usable = !website && !PLATFORM_HOST.test(host)
  return { registration_url: null, website: website || (usable ? registrationUrl : null) }
}
