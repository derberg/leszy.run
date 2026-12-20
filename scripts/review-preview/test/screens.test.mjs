import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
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

test('two specs with one slug get their own files and ids', async () => {
  const { screenIds, shotFile } = await import('../screens.mjs')
  const specs = [{ app: 'public', path: '/x' }, { app: 'public', path: '/x', setup: 'b.mjs' }, { app: 'admin', path: '/x' }, { app: 'public', path: '/x' }]
  assert.deepEqual(screenIds(specs), ['screen:public:/x', 'screen:public:/x#2', 'screen:admin:/x', 'screen:public:/x#3'])
  const long = `/${'a'.repeat(200)}`
  assert.equal(slugFor('public', `${long}1`), slugFor('public', `${long}2`), 'slugs are cut at 120 characters')
  assert.notEqual(shotFile('/o', 0, slugFor('public', '/x'), 'after', 'desktop'), shotFile('/o', 1, slugFor('public', '/x'), 'after', 'desktop'))
  assert.equal(shotFile('/o', 1, 'public-x', 'after', 'desktop'), '/o/1-public-x-after-desktop.png')
})

test('statusFor: a page of an app the base lacks is new, or failed when the after side did not render', async () => {
  const { statusFor } = await import('../screens.mjs')
  const read = () => Buffer.from('1')
  const gone = { shots: {}, error: 'app leszy-admin/ does not exist at the base commit' }
  assert.equal(statusFor(gone, { shots: { desktop: 'a' } }, { missingBefore: true }, read), 'new')
  assert.equal(statusFor(gone, { shots: { desktop: 'a' }, error: 'boom' }, { missingBefore: true }, read), 'failed')
  assert.equal(statusFor(gone, { shots: {}, error: 'app leszy-admin/ does not exist in this checkout' }, { missingBefore: true }, read), 'failed')
  // Any other failed start is a failure, not a new page.
  assert.equal(statusFor({ shots: {}, error: 'Vite exited with code 1' }, { shots: { desktop: 'a' } }, {}, read), 'failed')
  assert.equal(statusFor({ shots: { desktop: 'a' } }, { shots: { desktop: 'a' } }, {}, read), 'same')
})

test('parseVitePort reads the port Vite printed, colours or not', async () => {
  const { parseVitePort } = await import('../screens.mjs')
  assert.equal(parseVitePort(''), null)
  assert.equal(parseVitePort('  VITE v6.4.1  ready in 300 ms\n\n  ➜  Local:   http://127.0.0.1:5174/\n'), 5174)
  assert.equal(parseVitePort('\x1b[32m➜\x1b[39m  \x1b[1mLocal\x1b[22m:   \x1b[36mhttp://127.0.0.1:\x1b[1m61234\x1b[22m/\x1b[39m'), 61234)
  assert.equal(parseVitePort('Port 5173 is in use, trying another one...'), null)
})

test('waitVite turns a failed spawn or an early exit into a rejection, never a crash', async () => {
  const { spawn } = await import('node:child_process')
  const { waitVite } = await import('../screens.mjs')
  // A binary that is not there: without an error listener this is an uncaught exception.
  const missing = spawn('/nonexistent/review-preview-vite', [], { stdio: 'ignore' })
  const state = { out: '', error: null }
  missing.once('error', (e) => { state.error = e })
  await assert.rejects(waitVite(missing, state, 'http://127.0.0.1:9', 5000), /could not start.*ENOENT/)
  const exits = spawn(process.execPath, ['-e', 'process.exit(3)'], { stdio: 'ignore' })
  await assert.rejects(waitVite(exits, { out: '', error: null }, 'http://127.0.0.1:9', 5000), /exited with code 3/)
})

test('waitVite follows the port Vite printed, and refuses an answer once its child is gone', async () => {
  const { spawn } = await import('node:child_process')
  const { createServer } = await import('node:http')
  const { waitVite } = await import('../screens.mjs')
  const other = createServer((_, res) => res.end('other')).listen(0, '127.0.0.1')
  await new Promise((r) => other.once('listening', r))
  const port = other.address().port
  try {
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { stdio: 'ignore' })
    try {
      // It printed another port than the one asked for: that is the one used.
      assert.equal(await waitVite(child, { out: `  Local:   http://127.0.0.1:${port}/\n`, error: null }, 'http://127.0.0.1:9', 5000), `http://127.0.0.1:${port}`)
    } finally {
      child.kill('SIGKILL')
    }
    // The port answers (somebody else's server) but our child died: not our Vite.
    const dead = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' })
    await new Promise((r) => dead.once('exit', r))
    await assert.rejects(waitVite(dead, { out: `  Local:   http://127.0.0.1:${port}/\n`, error: null }, 'http://127.0.0.1:9', 5000), /exited/)
  } finally {
    other.close()
  }
})

test('viteConfigSource keeps the app config and replaces only cacheDir', async () => {
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { pathToFileURL } = await import('node:url')
  const { viteConfigSource } = await import('../screens.mjs')
  const dir = mkdtempSync(join(tmpdir(), 'rp-vitecfg-'))
  try {
    writeFileSync(join(dir, 'obj.mjs'), 'export default { plugins: [1], cacheDir: "node_modules/.vite", server: { port: 3003 } }\n')
    writeFileSync(join(dir, 'fn.mjs'), 'export default ({ mode }) => ({ define: { M: mode } })\n')
    const load = async (name, app) => {
      writeFileSync(join(dir, name), viteConfigSource(app, '/tmp/own-cache'))
      return (await import(pathToFileURL(join(dir, name)).href)).default({ mode: 'development' })
    }
    assert.deepEqual(await load('a.mjs', join(dir, 'obj.mjs')), { plugins: [1], cacheDir: '/tmp/own-cache', server: { port: 3003 } })
    assert.deepEqual(await load('b.mjs', join(dir, 'fn.mjs')), { define: { M: 'development' }, cacheDir: '/tmp/own-cache' })
    assert.deepEqual(await load('c.mjs', null), { cacheDir: '/tmp/own-cache' })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('resolveSetup: absolute as given, relative against the given directory or the cwd', async () => {
  const { resolveSetup } = await import('../screens.mjs')
  assert.equal(resolveSetup('/abs/open.mjs', '/pages'), '/abs/open.mjs')
  assert.equal(resolveSetup('open.mjs', '/pages/dir'), '/pages/dir/open.mjs')
  assert.equal(resolveSetup('../open.mjs', '/pages/dir'), '/pages/open.mjs')
  assert.equal(resolveSetup('open.mjs'), join(process.cwd(), 'open.mjs'))
})
