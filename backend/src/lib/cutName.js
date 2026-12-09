// maratonypolskie's listing cuts a name at 40 characters and adds "..."; the
// scraper now reads the full one from the detail page (#532, #574), but
// run-publish only fills empty fields, so a calendar row published with the cut
// name kept it: 23 rows on 2026-12-08, "XX Integracyjny Biegu Świąteczno–S..."
// among them. A cut name is replaced by the full name it is the start of, and
// nothing else: an organizer's rename, or a name an admin typed, never is.

const CUT = /(\.\.\.|…)\s*$/

const fold = (s) => String(s || '').normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim()

/** The full name to publish in place of a cut one, or null. */
export function fullNameForCut(currentName, scrapedName) {
  if (!currentName || !scrapedName || !CUT.test(currentName)) return null
  if (CUT.test(scrapedName)) return null
  const prefix = fold(currentName.replace(CUT, ''))
  const full = fold(scrapedName)
  if (prefix.length < 10 || full.length <= prefix.length || !full.startsWith(prefix)) return null
  return scrapedName.trim()
}
