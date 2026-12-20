import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { changedFiles, splitZ } from '../items.mjs'
import { documentKind } from '../texts.mjs'

const repo = mkdtempSync(join(tmpdir(), 'review-items-test-'))
after(() => rmSync(repo, { recursive: true, force: true }))
const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' })

test('splitZ splits a -z list and drops the empty tail', () => {
  assert.deepEqual(splitZ('a\0b c\0zmiany-ł.md\0'), ['a', 'b c', 'zmiany-ł.md'])
  assert.deepEqual(splitZ(''), [])
})

test('changedFiles lists both paths of a rename and non-ASCII paths as they are', () => {
  git('init', '-q')
  mkdirSync(join(repo, 'docs/legal'), { recursive: true })
  writeFileSync(join(repo, 'docs/legal/stary.md'), Array.from({ length: 30 }, (_, i) => `linia ${i}`).join('\n'))
  writeFileSync(join(repo, 'docs/legal/zostaje.md'), 'x\n')
  git('add', '-A')
  git('commit', '-q', '-m', 'base')
  const base = git('rev-parse', 'HEAD').trim()
  // A rename git would detect (same content): both the old and the new path must be listed.
  git('mv', 'docs/legal/stary.md', 'docs/legal/nowy.md')
  // Tracked and untracked files with Polish letters and a space.
  writeFileSync(join(repo, 'docs/legal/zmiany-ł.md'), 'nowe\n')
  writeFileSync(join(repo, 'docs/legal/żółć śledź.md'), 'nowe\n')
  git('add', 'docs/legal/żółć śledź.md')
  assert.deepEqual(changedFiles(base, repo), ['docs/legal/nowy.md', 'docs/legal/stary.md', 'docs/legal/zmiany-ł.md', 'docs/legal/żółć śledź.md'].sort())
})

test('documentKind: legal modules, and legal and GDPR markdown', () => {
  assert.equal(documentKind('public/src/legal/runnerDataInfo.js'), 'module')
  assert.equal(documentKind('docs/legal/zapisy/umowa-organizatora.md'), 'markdown')
  assert.equal(documentKind('docs/legal/zapisy/zmiany-ł.md'), 'markdown')
  assert.equal(documentKind('docs/gdpr/ropa.md'), 'markdown')
  assert.equal(documentKind('docs/gdpr/sub/x.md'), 'markdown')
  assert.equal(documentKind('docs/scrapers.md'), null)
  assert.equal(documentKind('public/src/pages/Regulamin.jsx'), null)
  assert.equal(documentKind('public/src/legal/nested/x.js'), null)
})
