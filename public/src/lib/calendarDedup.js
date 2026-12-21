// The calendar list's duplicate filter: one row per race when two sources list it twice.

function normName(name) {
  return name.toLowerCase().replace(/[^a-z0-9ąćęłńóśźż ]/g, '').replace(/\s+/g, ' ').trim()
}

function nameSimilar(a, b) {
  const na = normName(a), nb = normName(b)
  // One contains the other or starts with the same prefix (first 60% of shorter)
  if (na.includes(nb) || nb.includes(na)) return true
  const minLen = Math.min(na.length, nb.length)
  const prefixLen = Math.floor(minLen * 0.6)
  if (prefixLen > 5 && na.slice(0, prefixLen) === nb.slice(0, prefixLen)) return true
  return false
}

// A kids' race and the main race of one day share a town, a date and most of a name; they
// are two races (two tabs of one page), never a duplicate.
const KIDS_NAME = /dzieci|dziecięc|kids|młodzież|mlodziez|junior|malucha|maluch/i
const sameAudience = (a, b) => KIDS_NAME.test(a.name || '') === KIDS_NAME.test(b.name || '')

export function dedup(events) {
  const seen = []
  return events.filter(e => {
    // Same town too: "Bieg Niepodległości" in Kraków and "Bieg Niepodległości Rumia" share a
    // date and a name prefix, and the name test alone hid one of them.
    const isDup = seen.some(s => s.date === e.date && normName(s.location || '') === normName(e.location || '') && sameAudience(s, e) && nameSimilar(s.name, e.name))
    if (!isDup) { seen.push(e); return true }
    return false
  })
}
