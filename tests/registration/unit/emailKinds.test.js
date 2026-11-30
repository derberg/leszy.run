// Every e-mail a registration path sends carries SendGrid tags (mailTags, _shared/emailTags.js), so the
// delivery webhook can tie a bounce back to the entry it was about. This scan reads every .js under
// supabase/functions and fails on a send call whose own argument text names no `tags`. Senders that are
// not about a registration are excluded by file (or by call, where the file also sends registration
// mail), each with its reason.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const ROOT = new URL('../../../supabase/functions/', import.meta.url).pathname

// file (relative to supabase/functions) → why its mail is not about a registration
const EXCLUDED_FILES = {
  '_shared/email.js': 'the senders themselves',
  '_shared/requestCode.js': 'login code e-mail',
  'join-registration-waitlist/index.js': 'waitlist notice to the operator',
  'update-club-payout/index.js': 'payout change notice to the club owner',
  'update-event-payout/index.js': 'payout change notice to the club owner',
  '_shared/registration/agreementNotices.js': 'agreement update notice to club owners',
  'my-entry-action/index.js': "runner-change notice to the club's contact address",
  'registration-watchdog/index.js': 'operator watchdog alert',
}

// [file, text the call's arguments start with] → why that one call is not about a registration
const EXCLUDED_CALLS = [
  ['send-organizer-message/index.js', '{ to: session.email', "the organizer's test message to their own address"],
  ['_shared/registration/jobsRun.js', '{ to: alertTo', 'the operator alert digest'],
]

const SEND_CALL = /(?<![\w.])(sendEmail|sendEmailToEach|sendBulkEmail|sendTransferEmail)\(/g

/** The text between the call's parentheses (balanced, string-unaware is enough for this code). */
function argsAt(src, open) {
  let depth = 0
  for (let i = open; i < src.length; i++) {
    if (src[i] === '(') depth++
    else if (src[i] === ')' && --depth === 0) return src.slice(open + 1, i)
  }
  return src.slice(open + 1)
}

function sendSites() {
  const sites = []
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name)
      if (statSync(p).isDirectory()) { if (name !== 'tests' && name !== 'node_modules') walk(p); continue }
      if (!p.endsWith('.js')) continue
      const file = relative(ROOT, p)
      if (EXCLUDED_FILES[file]) continue
      const src = readFileSync(p, 'utf8')
      for (const m of src.matchAll(SEND_CALL)) {
        const before = src.slice(Math.max(0, m.index - 16), m.index)
        if (/function\s*$/.test(before)) continue // a definition, not a call
        const args = argsAt(src, m.index + m[0].length - 1)
        const line = src.slice(0, m.index).split('\n').length
        sites.push({ file, line, fn: m[1], args })
      }
    }
  }
  walk(ROOT)
  return sites
}

test('the scan finds the registration send sites', () => {
  const files = new Set(sendSites().map((s) => s.file))
  for (const f of ['_shared/registration/orderFlow.js', '_shared/registration/freeConfirmation.js', 'team-squad/index.js',
    '_shared/registration/consentRequests.js', 'send-organizer-message/index.js', 'transfer-invite/index.js']) {
    assert.ok(files.has(f), `no send call found in ${f}`)
  }
})

test('every registration e-mail send carries tags', () => {
  const untagged = sendSites()
    .filter((s) => !/\btags\b/.test(s.args))
    .filter((s) => !EXCLUDED_CALLS.some(([file, start]) => file === s.file && s.args.replace(/\s+/g, ' ').trim().startsWith(start)))
    .map((s) => `${s.file}:${s.line} ${s.fn}(${s.args.replace(/\s+/g, ' ').slice(0, 80)}…)`)
  assert.deepEqual(untagged, [], `untagged send sites:\n${untagged.join('\n')}`)
})

test('every excluded file still exists (a renamed sender must be re-judged)', () => {
  for (const f of [...Object.keys(EXCLUDED_FILES), ...EXCLUDED_CALLS.map(([f]) => f)]) {
    assert.ok(statSync(join(ROOT, f)).isFile(), f)
  }
})
