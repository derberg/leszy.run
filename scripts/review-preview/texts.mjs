// Legal texts for the review page: the changed public/src/legal/*.js modules (flattened to
// readable text) and docs/legal/**/*.md and docs/gdpr/**/*.md files, before (merge-base) and
// after (working tree).
import { execFile } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ROOT, changedFiles, showAt } from './items.mjs'

const CHILD_TIMEOUT_MS = 60_000
const SELF_URL = import.meta.url

// An exported function (runnerDataInfo) is called with these invented values, every switch on,
// so the preview shows the longest text it can produce.
export const LEGAL_ARGS = {
  eventName: 'Bieg Testowy po Lesie',
  organizerName: 'Klub Biegowy Testowo',
  contactEmail: 'zawody@example.com',
  paid: true,
  teams: true,
  nationality: true,
}

function flattenValue(value, path, out) {
  if (typeof value === 'string') {
    if (!value.includes('\n') && value.length <= 120) out.push(`${path}: ${value}`)
    else out.push(`── ${path} ──`, value, '')
  } else if (typeof value === 'number' || typeof value === 'boolean') {
    out.push(`${path}: ${value}`)
  } else if (Array.isArray(value)) {
    value.forEach((v, i) => flattenValue(v, `${path}[${i}]`, out))
  } else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) flattenValue(v, path ? `${path}.${k}` : k, out)
  }
}

/** Every export of a module namespace as labelled text. */
export function flattenModule(ns) {
  const out = []
  for (const [name, value] of Object.entries(ns)) {
    if (typeof value === 'function') {
      let r
      try { r = value(LEGAL_ARGS) } catch (e) { out.push(`${name}(…): threw ${e?.message ?? e}`); continue }
      flattenValue(r, `${name}(…)`, out)
    } else {
      flattenValue(value, name, out)
    }
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n'
}

/** Imports `file` in a child `node --no-warnings` and flattens it. → { text } | { text: '', error } */
async function flattenInChild(file) {
  const code = `import { flattenModule } from ${JSON.stringify(SELF_URL)}
process.stdout.write(JSON.stringify({ text: flattenModule(await import(${JSON.stringify(pathToFileURL(file).href)})) }))`
  return new Promise((resolve) => {
    execFile(process.execPath, ['--no-warnings', '--input-type=module', '-e', code],
      { timeout: CHILD_TIMEOUT_MS, killSignal: 'SIGKILL', maxBuffer: 16 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) return resolve({ text: '', error: err.killed ? 'timed out' : (stderr || err.message).trim().split('\n').slice(-3).join(' ') })
        try { resolve(JSON.parse(stdout)) } catch (e) { resolve({ text: '', error: `bad output: ${e.message}` }) }
      })
  })
}

/** 'module' for a legal text module, 'markdown' for a legal or GDPR document, else null. */
export function documentKind(path) {
  if (/^public\/src\/legal\/[^/]+\.js$/.test(path)) return 'module'
  if (/^docs\/(legal|gdpr)\/.+\.md$/.test(path)) return 'markdown'
  return null
}

function item(path, before, after) {
  const status = before?.error || after?.error ? 'failed' : !before ? 'new' : !after ? 'removed' : before.text === after.text ? 'same' : 'changed'
  return { id: `text:${path}`, group: 'Documents', kind: 'text', title: path.split('/').pop(), detail: path, status, before, after }
}

/** Item[] for the documents group. Unchanged texts are left out. */
export async function textItems({ base }) {
  const changed = changedFiles(base)
  const items = []
  const tmp = mkdtempSync(join(tmpdir(), 'review-texts-'))
  try {
    for (const path of changed) {
      const kind = documentKind(path)
      if (kind === 'module') {
        const old = showAt(base, path)
        let before = null
        if (old !== null) {
          const file = join(tmp, `${items.length}-${path.split('/').pop().replace(/\.js$/, '')}.mjs`)
          writeFileSync(file, old)
          before = await flattenInChild(file)
        }
        const head = join(ROOT, path)
        const after = existsSync(head) ? await flattenInChild(head) : null
        items.push(item(path, before, after))
      } else if (kind === 'markdown') {
        const old = showAt(base, path)
        const head = join(ROOT, path)
        items.push(item(path, old === null ? null : { text: old }, existsSync(head) ? { text: readFileSync(head, 'utf8') } : null))
      }
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
  return items.filter((i) => i.status !== 'same')
}
