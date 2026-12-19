import { test } from 'node:test'
import assert from 'node:assert/strict'
import { consoleNote, parsePage, shotKeys, shotStatus, slugFor } from '../screens.mjs'

test('parsePage reads app:path strings', () => {
  assert.deepEqual(parsePage('public:/regulamin'), { name: 'public /regulamin', app: 'public', path: '/regulamin' })
  assert.equal(parsePage('leszy-admin:/kalendarz').app, 'leszy-admin')
  assert.deepEqual(parsePage('admin:/events'), { name: 'admin /events', app: 'admin', path: '/events' })
  assert.equal(parsePage('public:events/x?nr=1').path, '/events/x?nr=1')
})

test('parsePage accepts objects and keeps their options', () => {
  const p = parsePage({ name: 'Dialog', app: 'admin', path: '/e', setup: 'x.mjs', viewports: ['mobile'], scheme: 'both' })
  assert.equal(p.name, 'Dialog')
  assert.deepEqual(p.viewports, ['mobile'])
  assert.equal(p.scheme, 'both')
  assert.equal(p.setup, 'x.mjs')
})

test('parsePage refuses what it cannot run', () => {
  assert.throws(() => parsePage('web:/x'), /unknown app/)
  assert.throws(() => parsePage('/regulamin'), /expected <app>:<path>/)
  assert.throws(() => parsePage({ app: 'public' }), /missing path/)
  assert.throws(() => parsePage({ app: 'public', path: '/', viewports: ['tablet'] }), /unknown viewport/)
  assert.throws(() => parsePage({ app: 'public', path: '/', scheme: 'sepia' }), /scheme/)
  assert.throws(() => parsePage(42), /string or an object/)
})

test('slugFor is file-name safe', () => {
  assert.equal(slugFor('public', '/'), 'public-root')
  assert.equal(slugFor('public', '/regulamin'), 'public-regulamin')
  assert.equal(slugFor('admin', '/events/AB?x=1&y=ż'), 'admin-events-ab-x-1-y')
})

test('shotKeys suffixes the scheme only for both', () => {
  assert.deepEqual(shotKeys(['desktop', 'mobile'], 'dark').map((k) => k.key), ['desktop', 'mobile'])
  assert.deepEqual(shotKeys(['desktop'], 'both').map((k) => [k.key, k.scheme]), [['desktop-dark', 'dark'], ['desktop-light', 'light']])
})

test('shotStatus compares bytes', () => {
  const bytes = { a: Buffer.from('1'), b: Buffer.from('1'), c: Buffer.from('2') }
  const read = (p) => bytes[p]
  assert.equal(shotStatus({ shots: { desktop: 'a' } }, { shots: { desktop: 'b' } }, read), 'same')
  assert.equal(shotStatus({ shots: { desktop: 'a' } }, { shots: { desktop: 'c' } }, read), 'changed')
  assert.equal(shotStatus({ shots: { desktop: 'a' } }, { shots: { desktop: 'a', mobile: 'b' } }, read), 'changed')
  assert.equal(shotStatus({ shots: { desktop: 'a' }, error: 'boom' }, { shots: { desktop: 'a' } }, read), 'failed')
  assert.equal(shotStatus({ shots: {} }, { shots: {} }, read), 'failed')
})

test('consoleNote only when the sides differ', () => {
  assert.equal(consoleNote(['x'], ['x']), undefined)
  assert.match(consoleNote([], ['boom']), /before:\n {2}\(none\)\nConsole errors after:\n {2}boom/)
})

test('linkNodeModules gives each tree its own .vite, workspaces included', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, existsSync, lstatSync, readlinkSync, rmSync, symlinkSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { linkNodeModules } = await import('../screens.mjs')
  const src = mkdtempSync(join(tmpdir(), 'rp-src-'))
  const dst = mkdtempSync(join(tmpdir(), 'rp-dst-'))
  try {
    for (const d of ['node_modules/react', 'node_modules/.vite/deps', 'node_modules/@leszyrun', 'public/node_modules/.vite/deps', 'public/node_modules/.vite-temp', 'public/node_modules/only-public', 'packages/ui']) mkdirSync(join(src, d), { recursive: true })
    symlinkSync('../../packages/ui', join(src, 'node_modules/@leszyrun/ui'))
    mkdirSync(join(dst, 'public'), { recursive: true })
    mkdirSync(join(dst, 'packages/ui'), { recursive: true })
    linkNodeModules(src, dst)
    assert.equal(existsSync(join(dst, 'node_modules/.vite')), false)
    assert.ok(lstatSync(join(dst, 'node_modules/react')).isSymbolicLink())
    assert.equal(readlinkSync(join(dst, 'node_modules/@leszyrun/ui')), join(dst, 'packages/ui'))
    // public/node_modules is a real folder of links, not a link to this checkout's (shared .vite).
    assert.ok(lstatSync(join(dst, 'public/node_modules')).isDirectory())
    assert.equal(lstatSync(join(dst, 'public/node_modules')).isSymbolicLink(), false)
    assert.equal(existsSync(join(dst, 'public/node_modules/.vite')), false)
    assert.equal(existsSync(join(dst, 'public/node_modules/.vite-temp')), false)
    assert.ok(lstatSync(join(dst, 'public/node_modules/only-public')).isSymbolicLink())
  } finally {
    rmSync(src, { recursive: true, force: true })
    rmSync(dst, { recursive: true, force: true })
  }
})

test('cookieConsent reads the side\'s policy version and key; isStaleDeps spots the Vite 504', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { cookieConsent, isStaleDeps } = await import('../screens.mjs')
  const root = mkdtempSync(join(tmpdir(), 'rp-cookie-'))
  try {
    assert.equal(cookieConsent(root), null)
    mkdirSync(join(root, 'public/src/lib'), { recursive: true })
    mkdirSync(join(root, 'public/src/components'), { recursive: true })
    writeFileSync(join(root, 'public/src/lib/policyVersion.js'), "export const POLICY_VERSION = '2026-10-28'\n")
    writeFileSync(join(root, 'public/src/components/CookieBanner.jsx'), "const CONSENT_KEY = 'leszy-cookie-consent'\n")
    const c = cookieConsent(root)
    assert.equal(c.key, 'leszy-cookie-consent')
    assert.deepEqual({ ...JSON.parse(c.value), timestamp: undefined }, { decision: 'rejected', timestamp: undefined, policyVersion: '2026-10-28', userAgent: null })
    // The real files of this checkout parse too.
    assert.match(JSON.parse(cookieConsent(new URL('../../..', import.meta.url).pathname).value).policyVersion, /^\d{4}-\d{2}-\d{2}/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
  assert.ok(isStaleDeps('Failed to load resource: the server responded with a status of 504 (Outdated Optimize Dep)'))
  assert.equal(isStaleDeps('Failed to load resource: 404'), false)
})
