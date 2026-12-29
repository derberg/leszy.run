import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildAdminApp } from '../src/app/buildAdminApp.js'
import { panelAllowed, readTailnet, tailnetAllowed } from '../src/app/tailnet.js'

// The second way into the leszy.run admin API: a phone in the operator's own
// tailnet, through `tailscale serve` on port 8443 (scripts/phone.sh).

const TAILNET = { host: 'mac.example.ts.net', user: 'operator@example.com' }
const PHONE = {
  host: 'mac.example.ts.net:8443',
  'tailscale-user-login': 'operator@example.com',
  'x-forwarded-for': '100.64.0.2',
  'x-forwarded-host': 'mac.example.ts.net:8443',
}
const ORIGIN = 'https://mac.example.ts.net:8443'

const without = (headers, key) => Object.fromEntries(Object.entries(headers).filter(([k]) => k !== key))

const PASSES = [
  ['a page load', PHONE],
  ['a request of the app itself', { ...PHONE, origin: ORIGIN, 'sec-fetch-site': 'same-origin' }],
  ['an address typed by hand', { ...PHONE, 'sec-fetch-site': 'none' }],
  ['a Host in capitals', { ...PHONE, host: 'MAC.example.ts.net:8443' }],
]
const REFUSED = [
  ['another tailnet user', { ...PHONE, 'tailscale-user-login': 'guest@example.com' }],
  ['no user (funnel, tagged device)', without(PHONE, 'tailscale-user-login')],
  ['an empty user', { ...PHONE, 'tailscale-user-login': '' }],
  ['two users joined by Node', { ...PHONE, 'tailscale-user-login': 'operator@example.com, guest@example.com' }],
  ['another host', { ...PHONE, host: 'other.example.ts.net:8443' }],
  ['a host that only starts alike', { ...PHONE, host: 'mac.example.ts.net.evil.example:8443' }],
  ['the race panel port', { ...PHONE, host: 'mac.example.ts.net:8444' }],
  ['no port', { ...PHONE, host: 'mac.example.ts.net' }],
  ['no Host', without(PHONE, 'host')],
  ['a foreign Origin', { ...PHONE, origin: 'https://evil.example' }],
  ['the loopback Origin', { ...PHONE, origin: 'http://127.0.0.1:3003' }],
  ['the race panel Origin', { ...PHONE, origin: 'https://mac.example.ts.net:8444' }],
  ['a plain http Origin', { ...PHONE, origin: 'http://mac.example.ts.net:8443' }],
  ['a null Origin', { ...PHONE, origin: 'null' }],
  ['a cross-site request with the right Origin', { ...PHONE, origin: ORIGIN, 'sec-fetch-site': 'cross-site' }],
  ['a cross-site request', { ...PHONE, 'sec-fetch-site': 'cross-site' }],
  ['a request from another machine of the tailnet', { ...PHONE, 'sec-fetch-site': 'same-site' }],
  ['a loopback Host through serve', { ...PHONE, host: '127.0.0.1:3004' }],
]

test('tailnetAllowed', () => {
  for (const [name, headers] of PASSES) assert.equal(tailnetAllowed(headers, TAILNET), true, name)
  for (const [name, headers] of REFUSED) assert.equal(tailnetAllowed(headers, TAILNET), false, name)
  assert.equal(tailnetAllowed(PHONE, null), false, 'no tailnet')
  assert.equal(tailnetAllowed({ host: 'undefined:8443' }, {}), false, 'an empty tailnet')
})

test('the admin API lets the operator in through the tailnet and nobody else', async () => {
  const app = await buildAdminApp({ logger: false, tailnet: TAILNET })
  for (const [name, headers] of PASSES) {
    const res = await app.inject({ method: 'GET', url: '/health', headers })
    assert.equal(res.statusCode, 200, name)
  }
  for (const [name, headers] of REFUSED) {
    const res = await app.inject({ method: 'POST', url: '/api/scrapers/run', headers })
    assert.equal(res.statusCode, 403, name)
  }
  await app.close()
})

test('a proxied request with a loopback Host is not loopback', async () => {
  const app = await buildAdminApp({ logger: false, tailnet: TAILNET })
  const local = { host: '127.0.0.1:3004' }
  for (const extra of [
    { 'tailscale-user-login': 'guest@example.com' },
    { 'x-forwarded-host': 'mac.example.ts.net:8443' },
    { 'x-forwarded-for': '100.64.0.3' },
    { 'x-forwarded-for': '' },
  ]) {
    const res = await app.inject({ method: 'GET', url: '/health', headers: { ...local, ...extra } })
    assert.equal(res.statusCode, 403, JSON.stringify(extra))
  }
  const plain = await app.inject({ method: 'GET', url: '/health', headers: { ...local, origin: 'http://127.0.0.1:3003' } })
  assert.equal(plain.statusCode, 200)
  const tailnetOrigin = await app.inject({ method: 'GET', url: '/health', headers: { ...local, origin: ORIGIN } })
  assert.equal(tailnetOrigin.statusCode, 403)
  await app.close()
})

test('without a tailnet only loopback gets in', async () => {
  for (const opts of [{}, { tailnet: null }]) {
    const app = await buildAdminApp({ logger: false, ...opts })
    const phone = await app.inject({ method: 'GET', url: '/health', headers: PHONE })
    assert.equal(phone.statusCode, 403)
    const local = await app.inject({ method: 'GET', url: '/health', headers: { host: '127.0.0.1:3004' } })
    assert.equal(local.statusCode, 200)
    await app.close()
  }
})

test('the dev server gate: loopback as before, the tailnet by the same rule', () => {
  assert.equal(panelAllowed({ host: '127.0.0.1:3003' }, TAILNET), true)
  assert.equal(panelAllowed({ host: 'localhost:3003', 'sec-fetch-site': 'cross-site' }, null), true)
  assert.equal(panelAllowed({ host: 'evil.example:3003' }, TAILNET), false)
  for (const [name, headers] of PASSES) assert.equal(panelAllowed(headers, TAILNET), true, name)
  for (const [name, headers] of REFUSED) assert.equal(panelAllowed(headers, TAILNET), false, name)
})

/** A fake `tailscale` that prints `stdout` and exits with `code`. */
function withFakeTailscale(body, run) {
  const dir = mkdtempSync(join(tmpdir(), 'tailnet-'))
  const bin = join(dir, 'tailscale')
  writeFileSync(bin, `#!/bin/sh\n${body}\n`)
  chmodSync(bin, 0o755)
  try { return run(bin) } finally { rmSync(dir, { recursive: true, force: true }) }
}
const status = (over = {}) => JSON.stringify({
  BackendState: 'Running',
  Self: { DNSName: 'Mac.example.ts.net.', UserID: 7 },
  User: { 7: { LoginName: 'operator@example.com' }, 8: { LoginName: 'guest@example.com' } },
  ...over,
})

test('readTailnet reads this machine and its owner', () => {
  const got = withFakeTailscale(`[ "$*" = "status --json" ] && echo '${status()}'`, (bin) => readTailnet({ bin }))
  assert.deepEqual(got, TAILNET)
})

test('readTailnet answers null on any failure', () => {
  assert.equal(readTailnet({ bin: '/nonexistent/tailscale' }), null)
  const cases = {
    'a failing command': 'exit 1',
    'no JSON': 'echo stopped',
    'logged out': `echo '${status({ BackendState: 'NeedsLogin' })}'`,
    'no name': `echo '${status({ Self: { DNSName: '', UserID: 7 } })}'`,
    'no owner': `echo '${status({ User: {} })}'`,
    'a tagged machine': `echo '${status({ Self: { DNSName: 'mac.example.ts.net.', UserID: 7, Tags: ['tag:server'] } })}'`,
  }
  for (const [name, body] of Object.entries(cases)) {
    assert.equal(withFakeTailscale(body, (bin) => readTailnet({ bin })), null, name)
  }
  const started = Date.now()
  assert.equal(withFakeTailscale('exec sleep 20', (bin) => readTailnet({ bin, timeout: 200 })), null, 'a hanging command')
  assert.ok(Date.now() - started < 5000)
})
