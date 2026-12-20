// E-mails for the review page: every fixture in fixtures/emails.mjs (this checkout's, plus those
// only the base commit has, so a removed builder shows as removed) rendered with the base
// revision's builders (before) and the working tree's (after). Each side runs in its own child
// Node process, so the two module graphs never share a cache and a hanging import can be killed.
import { execFile, execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ROOT, changedFiles, showAt } from './items.mjs'

const SHARED = 'supabase/functions/_shared'
const FIXTURES_PATH = 'scripts/review-preview/fixtures/emails.mjs'
const CHILD_TIMEOUT_MS = 60_000
const SELF_URL = import.meta.url

// Children and temp dirs in flight. Ctrl+C (or a closed terminal) kills the children and
// removes the dirs before exiting, so an interrupted run leaves nothing in tmp.
const live = { children: new Set(), dirs: new Set() }
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP']
let hooked = false
function onSignal() {
  for (const c of live.children) { try { c.kill('SIGKILL') } catch { /* gone */ } }
  for (const d of live.dirs) { try { rmSync(d, { recursive: true, force: true }) } catch { /* ignore */ } }
  process.exit(130)
}
function track(kind, value) {
  live[kind].add(value)
  if (!hooked) { hooked = true; for (const s of SIGNALS) process.on(s, onSignal) }
}
function untrack(kind, value) {
  live[kind].delete(value)
  if (hooked && !live.children.size && !live.dirs.size) { hooked = false; for (const s of SIGNALS) process.removeListener(s, onSignal) }
}

/** The fixtures and NOT_BUILDERS of the working tree. */
export async function loadFixtures() {
  const mod = await import(`${pathToFileURL(join(ROOT, FIXTURES_PATH)).href}?t=${Date.now()}`)
  return { fixtures: mod.default, notBuilders: mod.NOT_BUILDERS ?? [] }
}

/**
 * The fixtures a fixtures file's source text exports, read in a child process (the base
 * commit's file may not even parse). → fixtures[], or null when it cannot be read.
 */
export async function fixturesFromSource(source, timeoutMs = CHILD_TIMEOUT_MS) {
  const dir = mkdtempSync(join(tmpdir(), 'review-fixtures-'))
  track('dirs', dir)
  const file = join(dir, 'fixtures.mjs')
  const output = join(dir, 'out.json')
  writeFileSync(file, source)
  const code = `import { writeFileSync } from 'node:fs'
const mod = await import(${JSON.stringify(pathToFileURL(file).href)})
writeFileSync(${JSON.stringify(output)}, JSON.stringify(mod.default ?? null))
process.exit(0)`
  try {
    await new Promise((resolve, reject) => {
      const child = execFile(process.execPath, ['--no-warnings', '--input-type=module', '-e', code],
        { cwd: dir, timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 16 * 1024 * 1024 },
        (err) => { untrack('children', child); if (err) reject(err); else resolve() })
      track('children', child)
    })
    const list = JSON.parse(readFileSync(output, 'utf8'))
    return Array.isArray(list) ? list.filter((f) => f && typeof f.id === 'string' && typeof f.module === 'string' && typeof f.export === 'string') : null
  } catch {
    return null
  } finally {
    rmSync(dir, { recursive: true, force: true })
    untrack('dirs', dir)
  }
}

/**
 * The working tree's fixtures plus those only the base has (marked baseOnly): a builder the
 * branch removes loses its fixture too, and would otherwise never be shown as removed.
 */
export function unionFixtures(head, base = []) {
  const ids = new Set(head.map((f) => f.id))
  const extra = []
  for (const f of base) {
    if (ids.has(f.id)) continue
    ids.add(f.id)
    extra.push({ ...f, baseOnly: true })
  }
  return [...head, ...extra]
}

/**
 * Renders every fixture in this process, importing `${root}/supabase/functions/_shared/<module>`.
 * → [{ id, subject, text, html } | { id, missing: true, error } | { id, error }]
 */
export async function renderEmails({ root, fixtures }) {
  const out = []
  const modules = new Map()
  for (const f of fixtures) {
    const file = join(root, SHARED, f.module)
    let mod = modules.get(file)
    if (mod === undefined) {
      try {
        mod = existsSync(file) ? await import(pathToFileURL(file).href) : null
      } catch (e) {
        mod = { __importError: e?.message ?? String(e) }
      }
      modules.set(file, mod)
    }
    if (mod === null) { out.push({ id: f.id, missing: true, error: `no module ${f.module}` }); continue }
    if (mod.__importError) { out.push({ id: f.id, error: `import ${f.module}: ${mod.__importError}` }); continue }
    if (typeof mod[f.export] !== 'function') { out.push({ id: f.id, missing: true, error: `no export ${f.export} in ${f.module}` }); continue }
    try {
      const r = await mod[f.export](...(f.args ?? []))
      if (!r || typeof r !== 'object') throw new Error(`${f.export} returned ${r === null ? 'null' : typeof r}`)
      const norm = (v) => (v === undefined || v === null ? '' : v)
      const res = { id: f.id, subject: norm(r.subject), text: norm(r.text), html: norm(r.html) }
      for (const k of ['subject', 'text', 'html']) {
        if (typeof res[k] !== 'string') throw new Error(`${f.export} returned a non-string ${k}`)
      }
      out.push(res)
    } catch (e) {
      out.push({ id: f.id, error: e?.message ?? String(e) })
    }
  }
  return out
}

/** renderEmails in a child `node --no-warnings`, killed after CHILD_TIMEOUT_MS. Never throws. */
export async function renderInChild({ root, fixtures, timeoutMs = CHILD_TIMEOUT_MS }) {
  const dir = mkdtempSync(join(tmpdir(), 'review-emails-'))
  track('dirs', dir)
  const input = join(dir, 'in.json')
  const output = join(dir, 'out.json')
  writeFileSync(input, JSON.stringify({ root, fixtures }))
  const code = `import { renderEmails } from ${JSON.stringify(SELF_URL)}
import { readFileSync, writeFileSync } from 'node:fs'
const { root, fixtures } = JSON.parse(readFileSync(${JSON.stringify(input)}, 'utf8'))
writeFileSync(${JSON.stringify(output)}, JSON.stringify(await renderEmails({ root, fixtures })))
process.exit(0)`
  try {
    await new Promise((resolve, reject) => {
      const child = execFile(process.execPath, ['--no-warnings', '--input-type=module', '-e', code],
        { cwd: dir, timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 16 * 1024 * 1024 },
        (err, _stdout, stderr) => {
          untrack('children', child)
          if (err) reject(new Error(err.killed ? `timed out after ${timeoutMs / 1000} s` : (stderr || err.message).trim().split('\n').slice(-3).join(' ')))
          else resolve()
        })
      track('children', child)
    })
    return JSON.parse(readFileSync(output, 'utf8'))
  } catch (e) {
    return fixtures.map((f) => ({ id: f.id, error: `renderer failed: ${e.message}` }))
  } finally {
    rmSync(dir, { recursive: true, force: true })
    untrack('dirs', dir)
  }
}

/** supabase/functions/_shared at `base`, extracted into a temp dir. → { root, cleanup } */
function extractBase(base) {
  const root = mkdtempSync(join(tmpdir(), 'review-base-'))
  track('dirs', root)
  writeFileSync(join(root, 'package.json'), '{"type":"module"}\n')
  try {
    // git archive fails when the path does not exist at base: every builder is then new.
    execFileSync('sh', ['-c', 'git -C "$1" archive "$2" "$3" | tar -x -C "$4"', 'sh', ROOT, base, SHARED, root],
      { stdio: ['ignore', 'ignore', 'ignore'] })
  } catch { /* nothing extracted */ }
  return { root, cleanup: () => { rmSync(root, { recursive: true, force: true }); untrack('dirs', root) } }
}

const side = (r) => (r.error && !r.missing ? { subject: '', text: '', html: '', error: r.error } : { subject: r.subject, text: r.text, html: r.html })

function statusOf(b, a) {
  if (b.missing && a.missing) return 'failed'
  if ((b.error && !b.missing) || (a.error && !a.missing)) return 'failed'
  if (b.missing) return 'new'
  if (a.missing) return 'removed'
  return b.subject === a.subject && b.text === a.text && b.html === a.html ? 'same' : 'changed'
}

const SENDS_MAIL = /\b(sendEmail|sendEmailToEach|sendBulkEmail)\b/

/** 'Not previewed' notes: changed edge functions that build mail inline, and the SMS route. */
function noteItems(changed) {
  const notes = []
  for (const path of changed) {
    if (/^supabase\/functions\/(?!_shared\/)[^/]+\/index\.js$/.test(path)) {
      const file = join(ROOT, path)
      if (!existsSync(file)) continue
      const src = readFileSync(file, 'utf8')
      if (!src.includes('subject') || !SENDS_MAIL.test(src)) continue
      notes.push({
        id: `note:${path}`, group: 'Not previewed', kind: 'note', title: path, detail: path, status: 'unpreviewed',
        before: null, after: null,
        note: 'This function changed and builds an e-mail inline; move the builder into a pure module under _shared to preview it.',
      })
    } else if (path === 'backend/src/routes/sms.js') {
      notes.push({
        id: `note:${path}`, group: 'Not previewed', kind: 'note', title: path, detail: path, status: 'unpreviewed',
        before: null, after: null, note: 'The SMS route changed; the SMS text is not previewed.',
      })
    }
  }
  return notes
}

/** Item[] for the e-mails group (and its 'Not previewed' notes). */
export async function emailItems({ base, all = false }) {
  const changed = changedFiles(base)
  const notes = noteItems(changed)
  const sharedChanged = changed.filter((p) => p.startsWith(`${SHARED}/`))
  if (!all && !sharedChanged.length && !changed.includes(FIXTURES_PATH)) return notes

  const { fixtures: own } = await loadFixtures()
  const baseSource = showAt(base, FIXTURES_PATH)
  const fixtures = unionFixtures(own, baseSource === null ? [] : (await fixturesFromSource(baseSource)) ?? [])
  const baseTree = extractBase(base)
  let before, after
  try {
    ;[before, after] = await Promise.all([
      renderInChild({ root: baseTree.root, fixtures }),
      renderInChild({ root: ROOT, fixtures }),
    ])
  } finally {
    baseTree.cleanup()
  }
  return [...itemsFrom({ fixtures, before, after, all, sharedChanged }), ...notes]
}

export const REMOVED_SAMPLE_NOTE = 'The branch removes this sample from the fixtures, but its builder still exists: the e-mail is still sent.'

/** The e-mail items from both sides' render results (see renderEmails). */
export function itemsFrom({ fixtures, before, after, all = false, sharedChanged = [] }) {
  const byId = (rs) => new Map(rs.map((r) => [r.id, r]))
  const b = byId(before)
  const a = byId(after)
  const items = []
  for (const f of fixtures) {
    const rb = b.get(f.id) ?? { id: f.id, error: 'not rendered' }
    const ra = a.get(f.id) ?? { id: f.id, error: 'not rendered' }
    const status = statusOf(rb, ra)
    if (status === 'same' && !all && !sharedChanged.includes(`${SHARED}/${f.module}`)) continue
    const bs = rb.missing ? null : side(rb)
    let as = ra.missing ? null : side(ra)
    if (rb.missing && ra.missing) as = { subject: '', text: '', html: '', error: ra.error }
    const notes = [f.note, f.baseOnly && !ra.missing ? REMOVED_SAMPLE_NOTE : null].filter(Boolean)
    items.push({
      id: `email:${f.id}`, group: 'E-mails', kind: 'email', title: f.title ?? f.id, detail: `${f.module} · ${f.export}`,
      status, before: bs, after: as, ...(notes.length ? { note: notes.join('\n\n') } : {}),
    })
  }
  return items
}

function walkJs(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) { if (!/^(tests?|__tests__)$/.test(e.name)) walkJs(p, out) } else if (e.name.endsWith('.js') && !/\.test\.js$/.test(e.name)) out.push(p)
  }
  return out
}

// `export function xEmail(`, `export async function xEmail(` and `export const xEmail =`.
const BUILDER = /export\s+(?:async\s+)?function\s*\*?\s*(\w+Email)\s*\(|export\s+(?:const|let|var)\s+(\w+Email)\s*=/g

/** Every exported `<name>Email` function or const under _shared (tests excluded) → [{ name, file }]. */
export function scanBuilders(root = ROOT) {
  const found = []
  for (const file of walkJs(join(root, SHARED))) {
    for (const m of readFileSync(file, 'utf8').matchAll(BUILDER)) found.push({ name: m[1] ?? m[2], file: relative(join(root, SHARED), file) })
  }
  return found
}

/** For CI: every fixture renders on the working tree and every builder has a fixture. */
export async function checkEmails() {
  const { fixtures, notBuilders } = await loadFixtures()
  const problems = []
  const results = await renderInChild({ root: ROOT, fixtures })
  const byId = new Map(results.map((r) => [r.id, r]))
  const ids = new Set()
  for (const f of fixtures) {
    if (ids.has(f.id)) problems.push(`${f.id}: duplicate fixture id`)
    ids.add(f.id)
    const r = byId.get(f.id)
    if (!r) { problems.push(`${f.id}: not rendered`); continue }
    if (r.missing) { problems.push(`${f.id}: ${r.error}`); continue }
    if (r.error) { problems.push(`${f.id}: ${f.export} threw: ${r.error}`); continue }
    if (typeof r.html !== 'string' || typeof r.text !== 'string') problems.push(`${f.id}: non-string html or text`)
    if (!r.text && !r.html) problems.push(`${f.id}: empty e-mail`)
    if (!r.subject && f.export !== 'renderOrganizerMessage') problems.push(`${f.id}: empty subject`)
  }
  const covered = new Set(fixtures.map((f) => f.export))
  const excluded = new Set(notBuilders.map((n) => n.name))
  for (const { name, file } of scanBuilders()) {
    if (!covered.has(name) && !excluded.has(name)) problems.push(`${file}: builder ${name} has no fixture (add one to ${FIXTURES_PATH}, or to NOT_BUILDERS if it builds no e-mail)`)
  }
  return { ok: problems.length === 0, problems }
}

// `node scripts/review-preview/emails.mjs --check` prints the problems and exits 1 on any.
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href && process.argv.includes('--check')) {
  const { ok, problems } = await checkEmails()
  for (const p of problems) console.error(`- ${p}`)
  console.log(ok ? 'e-mail fixtures: ok' : `e-mail fixtures: ${problems.length} problem(s)`)
  process.exit(ok ? 0 : 1)
}
