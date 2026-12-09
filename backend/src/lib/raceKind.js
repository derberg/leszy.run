import { domainToUnicode } from 'node:url'

// A marathon's candidate whose address is a half marathon's, or the reverse.
// Same rule as race_kind_conflict() in enricher/enricher/steps/verify.py; keep
// the two equal. Poznań runs a half marathon in April and a marathon in October
// on sister sites, and on 2026-12-09 a model confirmed
// halfmarathon.poznan.pl/strefa-zawodnika/zgloszenia/ as Poznań Maraton's
// sign-up page. The address says which race it serves.

const fold = (s) => String(s || '').toLowerCase().replace(/ł/g, 'l')
  .normalize('NFKD').replace(/[̀-ͯ]/g, '')

// In a name: "Półmaraton", "Pół Maraton", "Half Marathon", "1/2 Maratonu".
const HALF = /\bhalf|\bpol[\s-]?maraton|1\/2/
const FULL = /maraton|marathon/
const HALF_PHRASE = /\bhalf[\s-]*marathon|\bpol[\s-]?maraton\w*|1\/2\s*maraton\w*/g
// In an address: never "1/2", which every dated path holds (/2026/11/24/).
const ADDR_HALF = /(?<![a-z])half|half-?marathon|pol-?maraton/
// A marathon of its own: a host label or path segment that is exactly the word.
const ADDR_FULL = /(^|[./])(marathon|maraton)([./]|$)/

export function raceKindConflict(event, url) {
  const name = fold(event?.name)
  let address = ''
  try {
    const u = new URL(url)
    // URL percent-encodes the path and punycodes the host; Python's urlparse
    // keeps the letters (/półmaraton/), so decode both to judge the same text.
    let path = u.pathname
    try { path = decodeURIComponent(path) } catch { /* keep it encoded */ }
    address = fold(domainToUnicode(u.hostname) + path)
  } catch {
    return false
  }
  const nameHalf = HALF.test(name)
  const nameFull = FULL.test(name.replace(HALF_PHRASE, ' '))
  // A name over both kinds (Silesia Ultramarathon, Marathon, Half Marathon) is not judged.
  if (nameHalf && nameFull) return false
  if (nameFull && ADDR_HALF.test(address)) return true
  if (nameHalf && ADDR_FULL.test(address) && !ADDR_HALF.test(address)) return true
  return false
}
