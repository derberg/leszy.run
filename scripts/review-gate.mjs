#!/usr/bin/env node
// Has this pull request been reviewed the way CLAUDE.md asks for?
//
//   node scripts/review-gate.mjs <pr number>     exit 0 yes, 1 no
//
// Run by .github/workflows/review-gate.yml, and by .claude/hooks/merge-review-gate.mjs
// before an agent merges. It checks that the result was recorded for the newest
// commit, not that the review was any good. The procedure is
// .claude/skills/dual-review/SKILL.md.
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

// The daily calendar publish changes this file and nothing else.
const GENERATED = new Set(['public/data-version.json'])
const LEGAL_DOCS = /^docs\/(legal|gdpr)\//
const DOCS = /\.md$|^docs\/.*\.(png|jpe?g|gif|svg|webp|pdf|txt)$/i

// How many independent reviewers the changed files need: 2 for code and legal
// text, 1 for documentation, 0 for generated data.
export function reviewersNeeded(files) {
  const written = files.filter((f) => !GENERATED.has(f))
  if (written.length === 0) return 0
  return written.every((f) => DOCS.test(f) && !LEGAL_DOCS.test(f)) ? 1 : 2
}

// Lines of the pull request body that record a result:
//   Review: dual pass, round 1, <head sha>
//   Review: single pass, round 2, <head sha>
//   Review: waived by the user, <head sha>
const RECORD = /^[\s>*-]*`?Review: (?:(dual|single) pass, round \d+|(waived) by the user), ([0-9a-f]{7,40})`?\s*$/gim

export function reviewRecords(body) {
  return [...(body || '').matchAll(RECORD)].map(([, seats, waived, sha]) => ({
    reviewers: waived ? Infinity : seats.toLowerCase() === 'dual' ? 2 : 1,
    sha: sha.toLowerCase(),
  }))
}

export function checkReview({ files, body, headSha }) {
  const needed = reviewersNeeded(files)
  if (needed === 0) return { ok: true, message: 'Only generated data changed: no review needed.' }

  const kind = needed === 2 ? 'dual' : 'single'
  const records = reviewRecords(body)
  const current = records.filter((r) => headSha.startsWith(r.sha))
  if (current.some((r) => r.reviewers >= needed)) return { ok: true, message: `Review recorded for ${headSha}.` }

  const why = current.length
    ? 'one reviewer passed it, and this change needs two'
    : records.length
      ? 'the recorded review is for an older commit'
      : 'the pull request body records no review'
  return {
    ok: false,
    message:
      `Not reviewed: ${why}. Follow .claude/skills/dual-review/SKILL.md, then add this line to the body with \`gh pr edit --body\`:\n` +
      `Review: ${kind} pass, round <N>, ${headSha}`,
  }
}

export function fetchPullRequest(number, { cwd, repo = process.env.GITHUB_REPOSITORY } = {}) {
  const base = `repos/${repo || '{owner}/{repo}'}/pulls/${number}`
  const gh = (...args) => execFileSync('gh', ['api', ...args], { cwd, encoding: 'utf8', timeout: 20_000, stdio: ['ignore', 'pipe', 'pipe'] })
  const pr = JSON.parse(gh(base))
  // A rename lists both names, so moving code to a .md path still counts as code.
  const files = gh('--paginate', `${base}/files?per_page=100`, '--jq', '.[] | .filename, (.previous_filename // empty)')
  return { files: files.split('\n').filter(Boolean), body: pr.body, headSha: pr.head.sha }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const number = process.argv[2]
  if (!/^\d+$/.test(number || '')) {
    console.error('Usage: node scripts/review-gate.mjs <pr number>')
    process.exit(1)
  }
  const { ok, message } = checkReview(fetchPullRequest(number))
  console.log(message)
  process.exit(ok ? 0 : 1)
}
