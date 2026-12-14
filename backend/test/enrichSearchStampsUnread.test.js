import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

// Reviewer, 2026-12-14: leaving enriched_search_at unstamped when a candidate
// could not be read (Zimowy Bieg Zbója's .docx regulamin) made every nightly
// run pay for a Claude web search that finds the same dead candidate again.
// The row is stamped as usual; the unread candidate goes to the run log as
// unread, never into the rejections. main() talks to Supabase, so this guards
// the script's text.
const SRC = readFileSync(fileURLToPath(new URL('../scripts/run-enrich-search.js', import.meta.url)), 'utf8')

test('an unread candidate does not hold back the search stamp', () => {
  assert.doesNotMatch(SRC, /retryLater/)
  const stamp = SRC.slice(SRC.indexOf('const stampSearched'), SRC.indexOf('const stampSearched') + 200)
  assert.match(stamp, /if \(dryRun \|\| stamped\) return/)
})

test('an unread candidate is logged as unread, not as a rejection', () => {
  const loop = SRC.slice(SRC.indexOf('for (const d of check.unread'), SRC.indexOf('for (const d of check.unread') + 300)
  assert.match(loop, /unread\.push/)
  assert.doesNotMatch(loop, /rejections\.push/)
  assert.match(SRC, /\n\s+unread,\n/)
})
