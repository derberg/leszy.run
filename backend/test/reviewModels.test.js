import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { FIX_MODEL, REVIEW_MODEL } from '../scripts/lib/reviewAgents.js'
import { reviewPrompt } from '../scripts/lib/reviewPrompts.js'

// The reviewer is the only check before an automatic merge. A reviewer of the
// same model as the fix agent shares its blind spots.
test('the reviewer is a different model from the fix agent', () => {
  assert.ok(FIX_MODEL && REVIEW_MODEL)
  assert.notEqual(REVIEW_MODEL, FIX_MODEL)
})

test('the orchestrator calls no agent with a hardcoded model', () => {
  const src = readFileSync(new URL('../scripts/run-prepublish-review.js', import.meta.url), 'utf8')
  assert.doesNotMatch(src, /model:\s*'/)
  assert.match(src, /allowedTools: REVIEW_TOOLS,\s*model: REVIEW_MODEL/)
})

// #584 was correct and tested, but fixed only part of the report (the place name
// needed a migration), and the reviewer held it back. A person merged it by hand.
test('the reviewer is told to approve a correct partial fix', () => {
  const prompt = reviewPrompt({
    group: { file: 'backend/src/scrapers/sources/raatiming.js', layer: 'scraper', findings: [] },
    diff: '',
    prNumber: 1,
  })
  assert.match(prompt, /A partial fix is approved/)
  assert.match(prompt, /being sure it is correct but incomplete is not/)
  assert.match(prompt, /every test passed/)
  assert.match(prompt, /"verdict": "approve" \| "request-changes" \| "reject"/)
})
