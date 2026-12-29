import { test } from 'node:test'
import assert from 'node:assert/strict'
import { combineReviews, mergeCommands, needsRevision, withReviewRecord } from '../scripts/lib/reviewAgents.js'
import { reviewPrompt, revisePrompt } from '../scripts/lib/reviewPrompts.js'
import { checkReview } from '../../scripts/review-gate.mjs'

const SHA = 'd03c206840fe82197f3acfa0c2345d7adb1b746a'
const approve = { ok: true, json: { verdict: 'approve', reasoning: 'Correct.', concerns: ['place name left out'], breaks_other_cases: false } }
const changes = { ok: true, json: { verdict: 'request-changes', reasoning: 'Drops relays.', concerns: ['a relay named "MTB"'], breaks_other_cases: true } }
const reject = { ok: true, json: { verdict: 'reject', reasoning: 'Writes to the database.', concerns: [] } }

test('a fix is approved only when both reviewers approve it', () => {
  assert.equal(combineReviews([approve, approve]).verdict, 'approve')
  assert.equal(combineReviews([approve, changes]).verdict, 'request-changes')
  assert.equal(combineReviews([changes, approve]).verdict, 'request-changes')
})

test('one rejection rejects, whatever the other reviewer says', () => {
  assert.equal(combineReviews([approve, reject]).verdict, 'reject')
  assert.equal(combineReviews([reject, changes]).verdict, 'reject')
})

test('one reviewer alone never approves', () => {
  assert.equal(combineReviews([approve]).verdict, 'request-changes')
  assert.equal(combineReviews([]).verdict, 'request-changes')
})

test('a reviewer that failed or answered something else does not count as an approval', () => {
  for (const broken of [{ ok: false, error: 'timed out after 900s', json: null }, { ok: true, json: null }, { ok: true, json: { verdict: 'approved' } }, { ok: true, json: { reasoning: 'x' } }]) {
    const r = combineReviews([approve, broken])
    assert.equal(r.verdict, 'request-changes', JSON.stringify(broken))
  }
  assert.match(combineReviews([approve, { ok: false, error: 'timed out after 900s', json: null }]).reasoning, /timed out after 900s/)
})

test('the fix agent gets the concerns of both reviewers, and one revision', () => {
  const r = combineReviews([approve, changes])
  assert.deepEqual(r.concerns, ['place name left out', 'a relay named "MTB"'])
  assert.match(r.reasoning, /Reviewer 1 \(approve\): Correct\.\nReviewer 2 \(request-changes\): Drops relays\./)
  assert.equal(r.breaks_other_cases, true)
  assert.equal(needsRevision(r, 0), true)
  const prompt = revisePrompt({ group: {}, review: r, branch: 'fix/auto-x', prNumber: 5 })
  assert.match(prompt, /Drops relays/)
  assert.match(prompt, /a relay named "MTB"/)
})

test('a reviewer is not told it is the only check', () => {
  const prompt = reviewPrompt({ group: { file: 'f', layer: 'scraper', findings: [] }, diff: '', prNumber: 1 })
  assert.doesNotMatch(prompt, /You are the only check/)
  assert.match(prompt, /another reviewer/i)
})

test('the merge takes only the commit the reviewers read', () => {
  const [merge] = mergeCommands(128, 'fix/auto-thing', SHA)
  assert.deepEqual(merge, ['pr', 'merge', '128', '--squash', '--match-head-commit', SHA])
})

test('the recorded result passes the review-gate check', () => {
  const body = withReviewRecord('What works now.', { round: 2, sha: SHA })
  assert.match(body, /^What works now\.\n\nReview: dual pass, round 2, /)
  assert.equal(checkReview({ files: ['backend/src/lib/x.js'], body, headSha: SHA }).ok, true)
  assert.equal(checkReview({ files: ['backend/src/lib/x.js'], body: withReviewRecord(null, { round: 1, sha: SHA }), headSha: SHA }).ok, true)
})
