#!/usr/bin/env node
// One local page to review what a branch changes in what people read and see: every
// changed e-mail (subject, HTML, text), the pages you name as screenshots, and the legal
// texts, before (the merge base with origin/main) and after (this checkout), changes marked.
//
//   node scripts/review-preview.mjs --serve 8777
//   node scripts/review-preview.mjs --page public:/events/x/results --serve 8777
//   node scripts/review-preview.mjs --check          # CI: e-mail builders render, exit 1 if not
//
// Writes index.html into --out (default: <tmp>/leszyrun-review-preview) and prints its path.
// Agents share one scratchpad: give each branch its own --out (<scratchpad>/review-<branch>).
// --serve PORT binds 127.0.0.1 first (a busy port fails at once), builds, then serves --out
// until Ctrl+C. --serve-only serves an existing --out. Nothing is sent anywhere.
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { changedFiles, git, mergeBase, ROOT } from './review-preview/items.mjs'
import { buildPage, sortItems } from './review-preview/page.mjs'
import { resolveSetup } from './review-preview/screens.mjs'
import { bind } from './review-preview/serve.mjs'

const HELP = `Usage: node scripts/review-preview.mjs [options]
  --out DIR          where index.html goes (default ${join(tmpdir(), 'leszyrun-review-preview')})
  --serve PORT       serve --out on 127.0.0.1:PORT after the build, until Ctrl+C
  --serve-only       serve what --out already holds, no build (needs --serve, default 8777)
  --base REF         compare with REF (default: merge-base of HEAD and origin/main)
  --page SPEC        a page to screenshot: public:/path, admin:/path or leszy-admin:/path, e.g. public:/regulamin (repeatable)
  --pages FILE.json  a JSON array of page specs; a relative "setup" path is relative to this file
  --admin-api URL    admin backend the admin pages talk to
  --all-emails       every e-mail, not only those whose modules changed
  --no-emails | --no-screens | --no-texts   skip a kind
  --check            CI mode: check that every e-mail builder renders; exit 1 on a problem`

function fail(message, code = 2) {
  process.stderr.write(`review-preview: ${message}\n`)
  process.exit(code)
}

let args
try {
  args = parseArgs({
    options: {
      out: { type: 'string', default: join(tmpdir(), 'leszyrun-review-preview') },
      serve: { type: 'string' },
      'serve-only': { type: 'boolean' },
      base: { type: 'string' },
      page: { type: 'string', multiple: true, default: [] },
      pages: { type: 'string' },
      'admin-api': { type: 'string' },
      'all-emails': { type: 'boolean' },
      'no-emails': { type: 'boolean' },
      'no-screens': { type: 'boolean' },
      'no-texts': { type: 'boolean' },
      check: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
    strict: true,
  }).values
} catch (error) {
  fail(`${error.message}\n${HELP}`)
}
if (args.help) {
  process.stdout.write(`${HELP}\n`)
  process.exit(0)
}

const out = resolve(args.out)
const port = args.serve !== undefined ? Number(args.serve) : args['serve-only'] ? 8777 : null
if (port !== null && !(Number.isInteger(port) && port > 0 && port < 65536)) fail(`--serve wants a port number, got ${args.serve}`)

function serving(server) {
  process.stderr.write(`serving http://127.0.0.1:${server.address().port}/  (Ctrl+C stops)\n`)
  const stop = () => server.close(() => process.exit(process.exitCode ?? 0))
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
}

if (args.check) {
  const { checkEmails } = await import('./review-preview/emails.mjs')
  const { ok, problems = [] } = await checkEmails()
  for (const p of problems) process.stderr.write(`${typeof p === 'string' ? p : JSON.stringify(p)}\n`)
  process.stderr.write(ok && !problems.length ? 'e-mails: ok\n' : `e-mails: ${problems.length} problem(s)\n`)
  process.exit(ok && !problems.length ? 0 : 1)
}

if (args['serve-only']) {
  if (!existsSync(join(out, 'index.html'))) fail(`${out} holds no index.html. Run without --serve-only first.`)
  try {
    serving(await bind(out, port))
  } catch (error) {
    fail(error.message)
  }
} else {
  await run()
}

async function run() {
  mkdirSync(out, { recursive: true })
  // Bound before anything slow, so a busy port fails at once.
  let server = null
  if (port !== null) {
    try {
      server = await bind(out, port)
    } catch (error) {
      fail(error.message)
    }
  }

  let base = args.base
  try {
    base = base ? git('rev-parse', '--verify', `${base}^{commit}`).trim() : mergeBase()
  } catch (error) {
    fail(`cannot find the base (${args.base ?? 'merge-base with origin/main'}): ${String(error.stderr ?? error.message).trim()}. Run git fetch origin first.`)
  }
  if (!args.base) warnIfStale()
  let branch = git('rev-parse', '--abbrev-ref', 'HEAD').trim()
  if (branch === 'HEAD') branch = git('rev-parse', '--short', 'HEAD').trim()

  const pages = readPages()
  const items = []
  const collect = async (group, label, fn) => {
    try {
      items.push(...((await fn()) ?? []))
    } catch (error) {
      items.push({ id: `error:${label}`, group, kind: 'note', title: `${label} could not be collected`, status: 'failed', before: null, after: null, note: String(error?.stack ?? error) })
    }
  }
  if (!args['no-emails']) {
    await collect('E-mails', 'E-mails', async () => (await import('./review-preview/emails.mjs')).emailItems({ base, all: !!args['all-emails'] }))
  }
  if (!args['no-texts']) {
    await collect('Documents', 'Documents', async () => (await import('./review-preview/texts.mjs')).textItems({ base }))
  }
  if (!args['no-screens']) {
    if (pages.length) {
      await collect('Pages', 'Pages', async () => {
        const mod = await import('./review-preview/screens.mjs')
        const specs = pages.map((p) => (typeof p === 'string' ? mod.parsePage(p) : p))
        return mod.screenItems({ base, pages: specs, out, adminApi: args['admin-api'] })
      })
    } else {
      const ui = changedFiles(base).filter((f) => /^(public\/src|frontend\/src|leszy-admin\/src|packages\/ui\/src)\//.test(f))
      if (ui.length) {
        const list = ui.slice(0, 10).join(', ') + (ui.length > 10 ? `, and ${ui.length - 10} more` : '')
        items.push({ id: 'note:ui-files', group: 'Not previewed', kind: 'note', title: 'UI files changed', status: 'unpreviewed', before: null, after: null, note: `UI files changed: ${list}. Pass --page public:/path or --page admin:/path to screenshot the pages they affect.` })
      }
    }
  }

  const sorted = sortItems(items)
  const width = Math.max(0, ...sorted.map((i) => i.group.length))
  for (const item of sorted) process.stderr.write(`${item.status.padEnd(12)} ${item.group.padEnd(width)}  ${item.title}\n`)
  const failed = items.some((i) => i.status === 'failed')
  // Still written when nothing differs, so a page left in --out by an earlier run (before a
  // revert) is replaced by one that says so.
  if (!items.some((i) => i.status !== 'same')) process.stderr.write('nothing differs\n')
  const path = buildPage({ items, out, branch, base, generatedAt: new Date().toISOString() })
  process.stdout.write(`${path}\n`)
  process.exitCode = failed ? 1 : 0
  if (server) serving(server)
  // A collector may leave a browser or a timer behind; without a server there is nothing to wait for.
  else process.stdout.write('', () => process.exit(process.exitCode))
}

function readPages() {
  const pages = [...args.page]
  if (args.pages) {
    const file = isAbsolute(args.pages) ? args.pages : resolve(process.cwd(), args.pages)
    let list
    try {
      list = JSON.parse(readFileSync(file, 'utf8'))
    } catch (error) {
      fail(`cannot read --pages ${file}: ${error.message}`)
    }
    if (!Array.isArray(list)) fail(`--pages ${file} must hold a JSON array`)
    // A relative setup path is relative to the pages file, like an import, not to the cwd.
    pages.push(...list.map((p) => (p && typeof p === 'object' && typeof p.setup === 'string' ? { ...p, setup: resolveSetup(p.setup, dirname(file)) } : p)))
  }
  return pages
}

/** origin/main last fetched more than a day ago: the base may miss what main has since. */
function warnIfStale() {
  try {
    const common = resolve(ROOT, git('rev-parse', '--git-common-dir').trim())
    const fetchHead = join(common, 'FETCH_HEAD')
    const when = existsSync(fetchHead) ? statSync(fetchHead).mtimeMs : Number(git('log', '-1', '--format=%ct', 'origin/main').trim()) * 1000
    if (Date.now() - when > 24 * 3600 * 1000) process.stderr.write('warning: origin/main was last fetched more than a day ago; run git fetch origin for an up-to-date base\n')
  } catch { /* no remote: nothing to warn about */ }
}
