// UI page screenshots, before (the merge base, in a temporary detached worktree) and after
// (this working tree). One Vite dev server per side per requested app, each with a deps cache
// of its own; Playwright Chromium
// takes full-page shots at a desktop and a mobile viewport, in dark mode by default.
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseEnv } from 'node:util'
import { ROOT, git } from './items.mjs'

/** Which directory each app's Vite project lives in. */
// app name → workspace directory. admin is the race timing panel (frontend/), leszy-admin the
// leszy.run admin (Kalendarz, Kluby; leszy-admin/, its API on 127.0.0.1:3004).
export const APPS = { public: 'public', admin: 'frontend', 'leszy-admin': 'leszy-admin' }

export const VIEWPORTS = {
  desktop: { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 },
  mobile: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true },
}

export const SCHEMES = ['dark', 'light', 'both']

// The wall clock every shot sees: a page that shows a countdown or "today" renders the same
// on both sides and on every run. Timers keep running (Playwright clock.setFixedTime).
export const FIXED_TIME = '2027-01-15T11:00:00Z'

const FREEZE_CSS = '*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}'
const MAX_CONSOLE = 10

/**
 * 'public:/regulamin' → { app, path, name }. Objects from a pages JSON file pass through
 * with their optional setup (module path), viewports (names from VIEWPORTS) and scheme.
 */
export function parsePage(spec) {
  let page
  if (typeof spec === 'string') {
    const i = spec.indexOf(':')
    if (i < 0) throw new Error(`Page "${spec}": expected <app>:<path>, e.g. public:/regulamin`)
    page = { app: spec.slice(0, i).trim(), path: spec.slice(i + 1).trim() }
  } else if (spec && typeof spec === 'object') {
    page = { ...spec }
  } else {
    throw new Error(`Page spec must be a string or an object, got ${typeof spec}`)
  }
  if (!Object.hasOwn(APPS, page.app)) throw new Error(`Page "${page.app}:${page.path}": unknown app "${page.app}" (public, admin or leszy-admin)`)
  if (typeof page.path !== 'string' || !page.path) throw new Error(`Page of app ${page.app}: missing path`)
  if (!page.path.startsWith('/')) page.path = `/${page.path}`
  if (page.viewports != null) {
    if (!Array.isArray(page.viewports) || !page.viewports.length) throw new Error(`Page ${page.app}:${page.path}: viewports must be a non-empty array`)
    for (const v of page.viewports) if (!Object.hasOwn(VIEWPORTS, v)) throw new Error(`Page ${page.app}:${page.path}: unknown viewport "${v}" (${Object.keys(VIEWPORTS).join(', ')})`)
  }
  if (page.scheme != null && !SCHEMES.includes(page.scheme)) throw new Error(`Page ${page.app}:${page.path}: scheme must be one of ${SCHEMES.join(', ')}`)
  if (page.setup != null && typeof page.setup !== 'string') throw new Error(`Page ${page.app}:${page.path}: setup must be a module path`)
  return { name: page.name || `${page.app} ${page.path}`, ...page }
}

/** A file-name-safe slug of a page: 'public', '/events/x?a=1' → 'public-events-x-a-1'. */
export function slugFor(app, path) {
  const s = path.replace(/^\/+/, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase()
  return `${app}-${s || 'root'}`.slice(0, 120)
}

/** The shot keys for a page: one per viewport, suffixed with the scheme when both are taken. */
export function shotKeys(viewports, scheme) {
  const schemes = scheme === 'both' ? ['dark', 'light'] : [scheme]
  return viewports.flatMap((v) => schemes.map((s) => ({ key: scheme === 'both' ? `${v}-${s}` : v, viewport: v, scheme: s })))
}

/** Where a setup module is: absolute as given, else relative to `dir` (default: the cwd). */
export function resolveSetup(setup, dir = process.cwd()) {
  return isAbsolute(setup) ? setup : resolve(dir, setup)
}

/**
 * One id per page spec, in the order given: 'screen:<app>:<path>', and '#2', '#3'… for a
 * repeat (the same path with another setup), so an id names the same page on every run.
 */
export function screenIds(specs) {
  const seen = new Map()
  return specs.map((spec) => {
    const id = `screen:${spec.app}:${spec.path}`
    const n = (seen.get(id) ?? 0) + 1
    seen.set(id, n)
    return n > 1 ? `${id}#${n}` : id
  })
}

/** A shot's file: the spec's index leads, so two specs with one slug never share a file. */
export function shotFile(dir, index, slug, side, key) {
  return join(dir, `${index}-${slug}-${side}-${key}.png`)
}

/** The port in Vite's "Local: http://127.0.0.1:5173/" line, or null while it has not printed one. */
export function parseVitePort(output) {
  // eslint-disable-next-line no-control-regex
  const plain = String(output ?? '').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')
  const m = /Local:\s+https?:\/\/[^\s/:]+:(\d+)\//.exec(plain)
  return m ? Number(m[1]) : null
}

/**
 * A Vite config that is the app's own with only `cacheDir` replaced: a review server never
 * shares node_modules/.vite with the developer's own `npm run dev` (two servers on one cache
 * answer each other's pages with "504 Outdated Optimize Dep"). `appConfig` null: no config.
 */
export function viteConfigSource(appConfig, cacheDir) {
  return `${appConfig ? `import base from ${JSON.stringify(appConfig)}` : 'const base = {}'}
export default async (env) => {
  const config = (await (typeof base === 'function' ? base(env) : base)) ?? {}
  return { ...config, cacheDir: ${JSON.stringify(cacheDir)} }
}
`
}

/**
 * The item status when a side could not start at all. A page of an app the base commit does
 * not have is new; anything else falls to the screenshots (shotStatus).
 */
export function statusFor(before, after, { missingBefore = false } = {}, readBytes = readFileSync) {
  if (missingBefore) return after && !after.error && Object.keys(after.shots).length ? 'new' : 'failed'
  return shotStatus(before, after, readBytes)
}

/**
 * changed / same / failed from the two sides; readBytes(path) → Buffer (injected for tests).
 * A key present on only one side counts as changed.
 */
export function shotStatus(before, after, readBytes = readFileSync) {
  if (!before || !after || before.error || after.error) return 'failed'
  const keys = new Set([...Object.keys(before.shots), ...Object.keys(after.shots)])
  if (!keys.size) return 'failed'
  for (const k of keys) {
    const a = before.shots[k]
    const b = after.shots[k]
    if (!a || !b) return 'changed'
    if (!readBytes(a).equals(readBytes(b))) return 'changed'
  }
  return 'same'
}

/** A note when the two sides logged different console errors, else undefined. */
export function consoleNote(beforeLines, afterLines) {
  const same = beforeLines.length === afterLines.length && beforeLines.every((l, i) => l === afterLines[i])
  if (same) return undefined
  const fmt = (lines) => (lines.length ? lines.map((l) => `  ${l}`).join('\n') : '  (none)')
  return `Console errors before:\n${fmt(beforeLines)}\nConsole errors after:\n${fmt(afterLines)}`
}

function loadChromium() {
  for (const from of [ROOT, join(ROOT, 'backend'), join(ROOT, 'public'), join(ROOT, 'frontend')]) {
    try {
      return createRequire(join(from, 'package.json'))('playwright').chromium
    } catch { /* next */ }
  }
  throw new Error('playwright not found (npm install at the repo root)')
}

function freePort() {
  return new Promise((ok, fail) => {
    const srv = createServer()
    srv.unref()
    srv.on('error', fail)
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address()
      srv.close(() => ok(port))
    })
  })
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * Waits until the Vite `child` answers, and returns the URL it serves: the port Vite printed
 * (it moves to the next one when the port we asked for was taken meanwhile), else `fallback`.
 * `state` is { out, error }: its stdout so far and a spawn error, kept by the caller.
 */
export async function waitVite(child, state, fallback, timeoutMs = 60000) {
  const until = Date.now() + timeoutMs
  const gone = () => {
    if (state.error) throw new Error(`Vite could not start: ${state.error.message}`)
    if (child.exitCode != null || child.signalCode != null) throw new Error(`Vite exited with ${child.exitCode != null ? `code ${child.exitCode}` : child.signalCode}`)
  }
  while (Date.now() < until) {
    gone()
    const port = parseVitePort(state.out)
    // Before Vite prints its port the fallback is only probed after a while: whatever answers
    // there in the first seconds may be somebody else's server.
    const url = port ? `http://127.0.0.1:${port}` : Date.now() > until - timeoutMs + 15000 ? fallback : null
    if (url) {
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(2000) })
        if (res.status < 500) {
          // An answer proves nothing if our Vite died meanwhile: it came from another process.
          await sleep(50)
          gone()
          return url
        }
      } catch { /* not up yet */ }
    }
    await sleep(200)
  }
  throw new Error(`Vite did not answer within ${timeoutMs / 1000} s`)
}

/** The .env the repo's Vite configs read: this checkout's, else the main checkout's. */
function findEnvFile() {
  const own = join(ROOT, '.env')
  if (existsSync(own)) return own
  try {
    const common = git('rev-parse', '--path-format=absolute', '--git-common-dir').trim()
    const main = join(dirname(common), '.env')
    if (existsSync(main)) return main
  } catch { /* none */ }
  return null
}

/**
 * node_modules for the temp worktree: real directories of symlinks into this checkout's, the
 * root one and each workspace's, except workspace links (node_modules/@leszyrun/ui →
 * packages/ui), which must point at the temp worktree's own packages or the before side would
 * render today's shared components. `.vite` is never linked: Vite keeps its optimized deps
 * there, and two servers sharing one cache answer each other's pages with
 * "504 Outdated Optimize Dep" (a blank before side).
 */
export function linkNodeModules(srcRoot, dstRoot) {
  const linkDir = (src, dst) => {
    mkdirSync(dst, { recursive: true })
    for (const name of readdirSync(src)) {
      if (name.startsWith('.vite') || name === '.cache') continue
      const s = join(src, name)
      const d = join(dst, name)
      const st = lstatSync(s)
      if (st.isSymbolicLink()) {
        const target = resolve(dirname(s), readlinkSync(s))
        const rel = relative(srcRoot, target)
        const inRepo = !rel.startsWith('..') && !isAbsolute(rel) && !rel.startsWith('node_modules')
        symlinkSync(inRepo ? join(dstRoot, rel) : realpathSync(s), d)
      } else if (st.isDirectory() && name.startsWith('@')) {
        linkDir(s, d)
      } else {
        symlinkSync(s, d)
      }
    }
  }
  linkDir(join(srcRoot, 'node_modules'), join(dstRoot, 'node_modules'))
  for (const ws of ['public', 'frontend', 'leszy-admin', 'packages/ui', 'backend']) {
    const src = join(srcRoot, ws, 'node_modules')
    const dst = join(dstRoot, ws, 'node_modules')
    if (existsSync(src) && existsSync(join(dstRoot, ws)) && !existsSync(dst)) linkDir(src, dst)
  }
}

/** Gitignored data files the public app reads (`npm run fetch-manifests` in public/). */
export const MANIFESTS = ['kalendarz', 'listy', 'events', 'klub'].map((d) => `public/public/${d}/.manifest.json`)

/** Links the manifests this checkout has and the temp worktree lacks, so both sides read the same data. */
export function linkManifests(srcRoot, dstRoot) {
  for (const rel of MANIFESTS) {
    const src = join(srcRoot, rel)
    const dst = join(dstRoot, rel)
    if (!existsSync(src) || existsSync(dst)) continue
    mkdirSync(dirname(dst), { recursive: true })
    symlinkSync(src, dst)
  }
}

/**
 * What the cookie banner of the public app at `root` reads from localStorage, as a decided
 * "rejected" for that side's own policy version, so the banner never covers a shot.
 * Read from the source text (never imported). null when the files are not there.
 */
export function cookieConsent(root) {
  try {
    const version = /POLICY_VERSION\s*=\s*['"]([^'"]+)['"]/.exec(readFileSync(join(root, 'public/src/lib/policyVersion.js'), 'utf8'))?.[1]
    if (!version) return null
    let key = 'leszy-cookie-consent'
    try {
      key = /CONSENT_KEY\s*=\s*['"]([^'"]+)['"]/.exec(readFileSync(join(root, 'public/src/components/CookieBanner.jsx'), 'utf8'))?.[1] ?? key
    } catch { /* default key */ }
    return { key, value: JSON.stringify({ decision: 'rejected', timestamp: new Date(FIXED_TIME).toISOString(), policyVersion: version, userAgent: null }) }
  } catch {
    return null
  }
}

/** A console line that means Vite served a stale optimized-deps chunk (the page stays blank). */
export const isStaleDeps = (line) => /Outdated Optimize Dep/i.test(line)

/**
 * A relative `setup` path is read against the cwd (review-preview.mjs resolves those of a
 * --pages file against that file's directory first).
 * @param {{ base: string, pages: Array<string|object>, out: string, log?: Function,
 *   adminApi?: string, scheme?: 'dark'|'light'|'both' }} opts
 * @returns {Promise<import('./items.mjs').Item[]>}
 */
export async function screenItems({ base, pages, out, log = console.error, adminApi, scheme = 'dark' }) {
  if (!SCHEMES.includes(scheme)) throw new Error(`scheme must be one of ${SCHEMES.join(', ')}`)
  const specs = pages.map(parsePage)
  if (!specs.length) return []
  // The shots as taken; the page copies each into <out>/shots under a name made of its content.
  const shotsDir = join(out, 'raw-shots')
  mkdirSync(shotsDir, { recursive: true })

  const servers = [] // { child }
  const scratch = [] // config + deps cache directories of the review Vite servers
  let tmpWorktree = null
  let browser = null
  let cleaned = false

  const cleanupSync = () => {
    if (cleaned) return
    cleaned = true
    for (const s of servers) {
      try { process.kill(-s.child.pid, 'SIGTERM') } catch { /* gone */ }
    }
    for (const d of scratch) {
      try { rmSync(d, { recursive: true, force: true }) } catch { /* ignore */ }
    }
    if (tmpWorktree) {
      try { git('worktree', 'remove', '--force', tmpWorktree) } catch (e) { log(`[screens] worktree remove failed: ${e.message}`) }
      try { git('worktree', 'prune') } catch { /* ignore */ }
      try { rmSync(dirname(tmpWorktree), { recursive: true, force: true }) } catch { /* ignore */ }
    }
  }
  const onSignal = (sig) => {
    log(`[screens] ${sig}: stopping Vite and removing the temp worktree`)
    try { browser?.close() } catch { /* ignore */ }
    cleanupSync()
    process.exit(130)
  }
  process.once('SIGINT', onSignal)
  process.once('SIGTERM', onSignal)
  process.once('SIGHUP', onSignal)
  // Whatever way the process ends (an uncaught error, process.exit elsewhere), the temp
  // worktree and the Vite servers go with it.
  process.once('exit', cleanupSync)

  try {
    // A worktree left by a run that was killed hard is forgotten before a new one is made.
    try { git('worktree', 'prune') } catch { /* ignore */ }
    // Before side: a detached worktree of the base commit, sharing this checkout's node_modules.
    const parent = mkdtempSync(join(tmpdir(), 'review-preview-'))
    tmpWorktree = join(parent, 'base')
    log(`[screens] worktree of ${base.slice(0, 10)} in ${tmpWorktree}`)
    execFileSync('git', ['-C', ROOT, 'worktree', 'add', '--detach', tmpWorktree, base], { stdio: ['ignore', 'ignore', 'pipe'] })
    linkNodeModules(ROOT, tmpWorktree)
    linkManifests(ROOT, tmpWorktree)
    const envFile = findEnvFile()
    if (envFile && !existsSync(join(tmpWorktree, '.env'))) symlinkSync(envFile, join(tmpWorktree, '.env'))
    // The after side may be a worktree with no .env of its own: hand Vite the same values
    // through the environment (process.env wins), so both sides render with the same config.
    const fileEnv = envFile ? parseEnv(readFileSync(envFile, 'utf8')) : {}
    const env = { ...fileEnv, ...process.env, BROWSER: 'none' }
    if (adminApi) {
      env.VITE_API_URL = adminApi
      env.VITE_WS_URL = adminApi.replace(/^http/, 'ws')
    }

    const vite = join(ROOT, 'node_modules', '.bin', 'vite')
    const start = async (root, app, side) => {
      const cwd = join(root, APPS[app])
      if (!existsSync(cwd)) {
        throw Object.assign(new Error(`app ${APPS[app]}/ does not exist ${side === 'before' ? 'at the base commit' : 'in this checkout'}`), { missingApp: true })
      }
      if (!existsSync(vite)) throw new Error(`${app} dev server: no Vite at ${vite} (npm install at the repo root)`)
      // Its own deps cache, inside a node_modules so the dev server may read it.
      const modules = [join(cwd, 'node_modules'), join(root, 'node_modules')].find((d) => existsSync(d))
      const own = modules ? join(modules, `.vite-review-${process.pid}-${side}-${app}`) : mkdtempSync(join(tmpdir(), 'review-vite-'))
      scratch.push(own)
      mkdirSync(own, { recursive: true })
      const appConfig = ['vite.config.js', 'vite.config.mjs'].map((f) => join(cwd, f)).find((f) => existsSync(f)) ?? null
      const config = join(own, 'vite.config.mjs')
      writeFileSync(config, viteConfigSource(appConfig, join(own, 'cache')))
      const port = await freePort()
      const child = spawn(vite, ['--config', config, '--port', String(port), '--host', '127.0.0.1'], {
        cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'],
      })
      const state = { out: '', error: null }
      let stderr = ''
      // Without this listener a failed spawn (ENOENT) is an uncaught exception that ends the run.
      child.once('error', (e) => { state.error = e })
      child.stdout.on('data', (d) => { state.out = (state.out + d).slice(-8000) })
      child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-2000) })
      servers.push({ child })
      try {
        return await waitVite(child, state, `http://127.0.0.1:${port}`)
      } catch (e) {
        throw new Error(`${app} dev server (${cwd}): ${e.message}${stderr ? `\n${stderr}` : ''}`)
      }
    }

    // One side of one app failing to start costs only that side of that app's pages.
    const apps = [...new Set(specs.map((s) => s.app))]
    const urls = { before: {}, after: {} }
    const down = { before: {}, after: {} }
    await Promise.all(apps.flatMap((app) => [['before', tmpWorktree], ['after', ROOT]].map(([side, root]) =>
      start(root, app, side).then((u) => { urls[side][app] = u }, (e) => { down[side][app] = e }))))
    log(`[screens] servers: ${JSON.stringify(urls)}`)
    for (const side of ['before', 'after']) for (const [app, e] of Object.entries(down[side])) log(`[screens] ${side} ${app}: ${e.message.split('\n')[0]}`)

    // Our own SIGINT handler closes the browser; Playwright's would race it.
    browser = await loadChromium().launch({ handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false })
    const consent = { before: cookieConsent(tmpWorktree), after: cookieConsent(ROOT) }
    const items = []
    const ids = screenIds(specs)
    for (const [index, spec] of specs.entries()) {
      const viewports = spec.viewports || Object.keys(VIEWPORTS)
      const keys = shotKeys(viewports, spec.scheme || scheme)
      const slug = slugFor(spec.app, spec.path)
      let setup = null
      let setupError = null
      if (spec.setup) {
        try {
          setup = (await import(pathToFileURL(resolveSetup(spec.setup)).href)).default
          if (typeof setup !== 'function') throw new Error('it has no default export function')
        } catch (e) {
          setupError = `setup ${spec.setup}: ${e.message.split('\n')[0]}`
        }
      }
      const sides = {}
      const consoles = {}
      let unstable = false
      for (const side of ['before', 'after']) {
        const shots = {}
        const errors = []
        const lines = []
        consoles[side] = lines
        const cannot = setupError ?? down[side][spec.app]?.message
        if (cannot) {
          // No picture of an earlier run may stand in for a side that was not rendered.
          for (const { key } of keys) rmSync(shotFile(shotsDir, index, slug, side, key), { force: true })
          sides[side] = { shots, error: cannot }
          continue
        }
        for (const { key, viewport, scheme: s } of keys) {
          const file = shotFile(shotsDir, index, slug, side, key)
          const opts = { url: urls[side][spec.app] + spec.path, viewport, scheme: s, setup, app: spec.app, side, consent: spec.app === 'public' ? consent[side] : null }
          const err = await shoot(browser, { ...opts, file, lines })
          if (existsSync(file)) shots[key] = file
          if (err) errors.push(`${key}: ${err}`)
          // The after side is shot twice: a page that does not render the same twice (live
          // data, a clock the fixed time does not reach) would otherwise read as the branch's.
          if (side === 'after' && !err && existsSync(file)) {
            const again = `${file}.again.png`
            if (!(await shoot(browser, { ...opts, file: again, lines: [] })) && existsSync(again) && !readFileSync(again).equals(readFileSync(file))) unstable = true
            rmSync(again, { force: true })
          }
        }
        sides[side] = errors.length ? { shots, error: errors.join('; ') } : { shots }
      }
      const status = statusFor(sides.before, sides.after, { missingBefore: !setupError && !!down.before[spec.app]?.missingApp })
      const item = {
        id: ids[index],
        group: 'Pages',
        kind: 'screen',
        title: spec.name,
        detail: `${spec.path} · ${keys.map((k) => k.key).join(', ')}`,
        status,
        before: sides.before,
        after: sides.after,
      }
      const notes = []
      if (unstable) notes.push(UNSTABLE_NOTE)
      const cnote = sides.before.error && !Object.keys(sides.before.shots).length ? undefined : consoleNote(consoles.before, consoles.after)
      if (cnote) notes.push(cnote)
      if (notes.length) item.note = notes.join('\n\n')
      log(`[screens] ${item.id}: ${status}`)
      items.push(item)
    }
    return items
  } finally {
    try { await browser?.close() } catch { /* ignore */ }
    cleanupSync()
    process.removeListener('SIGINT', onSignal)
    process.removeListener('SIGTERM', onSignal)
    process.removeListener('SIGHUP', onSignal)
    process.removeListener('exit', cleanupSync)
  }
}

export const UNSTABLE_NOTE = 'This page does not render the same twice; differences may not be the branch\'s.'

/** Loads url, reloading once when Vite served stale deps or #root stayed empty. → error or null */
async function load(page, url, attempt) {
  const blank = async () => {
    const empty = await page.evaluate(() => {
      const root = document.querySelector('#root')
      return !!root && root.children.length === 0
    }).catch(() => false)
    return empty || attempt.some(isStaleDeps)
  }
  await page.goto(url, { waitUntil: 'load', timeout: 30000 })
  await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {})
  if (!(await blank())) return null
  attempt.length = 0
  await page.reload({ waitUntil: 'load', timeout: 30000 })
  await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {})
  if (!(await blank())) return null
  return attempt.some(isStaleDeps) ? 'blank page: Vite answered "Outdated Optimize Dep", also after a reload' : 'blank page: #root stayed empty, also after a reload'
}

/** One screenshot; returns an error message or null. Saves what it can even on an error. */
async function shoot(browser, { url, file, viewport, scheme, setup, app, side, lines, consent }) {
  // A failed shot must never leave the previous run's picture under this name.
  rmSync(file, { force: true })
  const context = await browser.newContext({ ...VIEWPORTS[viewport], colorScheme: scheme, reducedMotion: 'reduce' })
  if (consent) {
    await context.addInitScript(({ key, value }) => {
      try { if (!localStorage.getItem(key)) localStorage.setItem(key, value) } catch { /* no storage */ }
    }, consent)
  }
  const page = await context.newPage()
  await page.clock.setFixedTime(new Date(FIXED_TIME))
  // Console lines of the load that counts: a first load Vite answered stale is not compared.
  const attempt = []
  const add = (t) => { if (attempt.length < MAX_CONSOLE && !attempt.includes(t)) attempt.push(t) }
  page.on('console', (m) => {
    if (m.type() === 'error') add(m.text().replace(/\s+/g, ' ').replace(/:\d{4,5}\//g, ':PORT/').slice(0, 300))
  })
  page.on('pageerror', (e) => add(`pageerror: ${e.message}`.slice(0, 300)))
  let error = null
  try {
    error = await load(page, url, attempt)
    await page.addStyleTag({ content: FREEZE_CSS })
    if (setup) {
      await setup(page, { app, side })
      await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {})
    }
    await page.evaluate(() => document.fonts.ready).catch(() => {})
    await sleep(400)
  } catch (e) {
    error = e.message.split('\n')[0]
  }
  for (const t of attempt) if (lines.length < MAX_CONSOLE && !lines.includes(t)) lines.push(t)
  try {
    await page.screenshot({ path: file, fullPage: true, animations: 'disabled', timeout: 20000 })
  } catch (e) {
    error ??= `screenshot: ${e.message.split('\n')[0]}`
  }
  await context.close().catch(() => {})
  return error
}
