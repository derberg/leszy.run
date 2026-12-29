import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { mergesIn } from '../.claude/hooks/merge-review-gate.mjs'
import { checkReview, reviewersNeeded, reviewRecords } from './review-gate.mjs'

const ROOT = resolve(fileURLToPath(import.meta.url), '../..')
const SHA = 'd03c2068aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const OLD = 'c11ad6bbaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const CODE = ['enricher/enricher/pipeline.py']
const DOC = ['docs/scrapers.md']

describe('reviewersNeeded', () => {
  const cases = [
    [0, ['public/data-version.json']],
    [1, ['docs/scrapers.md']],
    [1, ['CLAUDE.md', '.claude/skills/dev-workflow/SKILL.md', 'docs/img/flow.png']],
    [1, ['docs/scrapers.md', 'public/data-version.json']],
    [2, CODE],
    [2, ['docs/scrapers.md', ...CODE]],
    [2, ['public/data-version.json', ...CODE]],
    [2, ['docs/legal/zapisy/umowa.md']],
    [2, ['docs/gdpr/ropa.md']],
    [2, ['docs/tool.js']],
    [2, ['.github/workflows/pr-title.yml']],
    [2, ['public/data-version.json.js']],
  ]
  for (const [needed, files] of cases) {
    it(`${files.join(', ')} needs ${needed}`, () => assert.equal(reviewersNeeded(files), needed))
  }
})

describe('checkReview', () => {
  const ok = (files, body) => checkReview({ files, body, headSha: SHA }).ok

  it('accepts a result recorded for the head commit, full or short sha', () => {
    assert.equal(ok(CODE, `- What changed\n\nReview: dual pass, round 1, ${SHA}`), true)
    assert.equal(ok(CODE, 'text\r\n- Review: dual pass, round 3, d03c2068\r\nmore'), true)
    assert.equal(ok(DOC, `Review: single pass, round 1, ${SHA}`), true)
    assert.equal(ok(DOC, `Review: dual pass, round 1, ${SHA}`), true)
    assert.equal(ok(CODE, `Review: waived by the user, ${SHA}`), true)
  })
  it('refuses code that only one reviewer passed', () => {
    const r = checkReview({ files: CODE, body: `Review: single pass, round 1, ${SHA}`, headSha: SHA })
    assert.equal(r.ok, false)
    assert.match(r.message, /needs two/)
  })
  it('refuses a result recorded before the last push', () => {
    const r = checkReview({ files: CODE, body: `Review: dual pass, round 1, ${OLD}`, headSha: SHA })
    assert.equal(r.ok, false)
    assert.match(r.message, /older commit/)
  })
  it('refuses a missing body, a failed review and an unfilled template', () => {
    for (const body of [null, '', 'dual review: pass', `Review: dual fail, round 1, ${SHA}`, 'Review: dual pass, round <N>, <sha>']) {
      assert.equal(ok(CODE, body), false, String(body))
    }
  })
  it('prints the exact line to add, and that line passes', () => {
    const { message } = checkReview({ files: CODE, body: '', headSha: SHA })
    const line = message.split('\n').at(-1).replace('<N>', '1')
    assert.equal(ok(CODE, line), true)
  })
  it('needs nothing for the calendar publish', () => assert.equal(ok(['public/data-version.json'], ''), true))
  it('reads several records', () => {
    assert.equal(reviewRecords(`Review: dual pass, round 1, ${OLD}\nReview: dual pass, round 2, ${SHA}`).length, 2)
  })
})

describe('mergesIn', () => {
  const cases = [
    ['gh pr merge 691 --squash', [{ target: '691', dir: null }]],
    ['gh pr merge --squash 691', [{ target: '691', dir: null }]],
    ['gh pr merge --squash --match-head-commit abc1234 691', [{ target: '691', dir: null }]],
    ['gh pr merge --squash', [{ target: null, dir: null }]],
    ['gh pr merge --squash 2>&1 | tail -1', [{ target: null, dir: null }]],
    ['gh pr merge "feature/x" --squash', [{ target: 'feature/x', dir: null }]],
    ['gh pr checks 1 >/dev/null && gh pr merge 1 --squash; gh pr view 1', [{ target: '1', dir: null }]],
    ['if true; then gh pr merge 5 --squash; fi', [{ target: '5', dir: null }]],
    ['cd /repo/a && gh pr merge 7 --squash', [{ target: '7', dir: '/repo/a' }]],
    ['gh pr merge 1 --squash\ngh pr merge 2 --squash', [{ target: '1', dir: null }, { target: '2', dir: null }]],
    ['gh pr merge --squash --body "fixes 123" 691', [{ target: '691', dir: null }]],
    ["gh pr merge --subject 'feat(x): a thing (#12)' 691", [{ target: '691', dir: null }]],
    ['gh pr merge \\\n  5 --squash', [{ target: '5', dir: null }]],
    ['GH_PAGER= gh pr merge 5', [{ target: '5', dir: null }]],
    ['env X=1 gh pr merge 5', [{ target: '5', dir: null }]],
    ['{ gh pr merge 5; }', [{ target: '5', dir: null }]],
    ['(gh pr merge 5 --squash)', [{ target: '5', dir: null }]],
    ['cd /repo/a && cd b && gh pr merge 7', [{ target: '7', dir: '/repo/a/b' }]],
    ["cat <<'EOF' > note\nit's \"text\nEOF\ngh pr merge 5", [{ target: '5', dir: null }]],
    // Not readable from the text, so left to the check on the pull request.
    ['P=$(cat pr); gh pr merge $P --squash', []],
    ['gh pr merge "$B" --squash', []],
    ['cd "$W" && gh pr merge 7 --squash', []],
    ['gh pr merge 72 --squash --repo other/repo', []],
    ['cd "$W" && cd backend && gh pr merge 7', []],
    ['gh pr merge -Rother/repo 72', []],
    ['GH_REPO=other/repo gh pr merge 72', []],
    ['export GH_REPO=other/repo; gh pr merge 72', []],
    ['gh pr merge https://github.com/other/repo/pull/72', []],
    // Not merges.
    ['gh pr edit 7 --body "after the checks:\ngh pr merge 7 --squash"', []],
    ["gh pr edit 7 --body \"$(cat <<'EOF'\nrun \"x\"\ngh pr merge 7 --squash\nEOF\n)\"", []],
    ['git commit -m "wait, then gh pr checks 5 && gh pr merge 5"', []],
    ['echo done # then gh pr merge 5; gh pr merge 6', []],
    ['git commit -m "explain gh pr merge"', []],
    ['grep -rn "gh pr merge" docs', []],
    ['gh pr merge --help', []],
    ['gh pr view 691', []],
  ]
  for (const [command, expected] of cases) {
    it(command.replace(/\n/g, ' ⏎ '), () => assert.deepEqual(mergesIn(command), expected))
  }
})

describe('the hook, with a fake gh', () => {
  const bin = mkdtempSync(join(tmpdir(), 'review-gate-'))
  after(() => rmSync(bin, { recursive: true }))

  function run(command, { body = '', files = CODE, ghFails = false, cwd = ROOT, root = ROOT } = {}) {
    writeFileSync(join(bin, 'gh'), `#!/usr/bin/env node
const a = process.argv.slice(2).join(' ')
if (${ghFails}) process.exit(1)
if (a.startsWith('pr view')) console.log('9')
else if (a.includes('/files')) console.log(${JSON.stringify(files.join('\n'))})
else console.log(${JSON.stringify(JSON.stringify({ body, head: { sha: SHA } }))})
`)
    chmodSync(join(bin, 'gh'), 0o755)
    const out = execFileSync('node', [join(root, '.claude/hooks/merge-review-gate.mjs')], {
      cwd: tmpdir(),
      input: JSON.stringify({ cwd, tool_input: { command } }),
      env: { ...process.env, PATH: bin + delimiter + process.env.PATH },
      encoding: 'utf8',
    })
    return out ? JSON.parse(out).hookSpecificOutput : null
  }

  it('denies an unreviewed merge and says what is missing', () => {
    const out = run('gh pr merge 9 --squash')
    assert.equal(out.permissionDecision, 'deny')
    assert.match(out.permissionDecisionReason, new RegExp(`PR #9 .*Review: dual pass, round <N>, ${SHA}`, 's'))
  })
  it('works from a project directory reached through a symlink', () => {
    symlinkSync(ROOT, join(bin, 'link'))
    assert.equal(run('gh pr merge 9 --squash', { root: join(bin, 'link') }).permissionDecision, 'deny')
  })
  it('lets the edit that records the review through', () => {
    assert.equal(run('gh pr edit 9 --body "after the checks:\ngh pr merge 9 --squash"'), null)
  })
  it('finds the pull request of the current branch', () => assert.equal(run('gh pr merge --squash').permissionDecision, 'deny'))
  it('lets a reviewed merge through', () => assert.equal(run('gh pr merge 9 --squash', { body: `Review: dual pass, round 1, ${SHA}` }), null))
  it('lets the calendar publish through', () => assert.equal(run('gh pr merge 9 --squash', { files: ['public/data-version.json'] }), null))
  it('leaves other repositories alone', () => assert.equal(run('gh pr merge 9 --squash', { cwd: tmpdir() }), null))
  it('lets the merge through when GitHub does not answer', () => assert.equal(run('gh pr merge 9 --squash', { ghFails: true }), null))
  it('ignores every other command', () => assert.equal(run('npm test'), null))
})
