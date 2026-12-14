#!/usr/bin/env node
// Verify a URL on a JavaScript single-page app by rendering it in a headless
// browser. curl proves nothing there: the server answers every address, a
// made-up one too, with the same empty shell (CLAUDE.md, "URL verification",
// rule 5). Run this before asking a person to click.
//
//   cd backend && node --env-file=../.env scripts/check-rendered-url.js <url> \
//     [--name "<event name>"] [--date YYYY-MM-DD] [--control]
//
// --control also renders a made-up sibling address (the last path segment
// replaced by a random slug) and checks the real page differs from it.
// Exit 0 when verified, 2 otherwise. Reads nothing from and writes nothing to
// any database.
import { pathToFileURL } from 'url'
import { renderPage, closeBrowser, controlUrl, differsFromControl, looksNotFound } from './lib/renderedPage.js'
import { nameTokens } from '../src/lib/atestMatch.js'

const fold = (s) => String(s || '').toLowerCase().replace(/ł/g, 'l').normalize('NFD').replace(/[̀-ͯ]/g, '')

export function parseArgs(argv) {
  const out = { url: null, name: null, date: null, control: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--name') out.name = argv[++i]
    else if (a === '--date') out.date = argv[++i]
    else if (a === '--control') out.control = true
    else if (!out.url) out.url = a
  }
  return out
}

/**
 * Judge a rendered page (and an optional control render) against the event.
 * @returns {{ verified: boolean, nameWords: string[], missingWords: string[],
 *   yearFound: boolean|null, notFound: boolean, differs: boolean|null, reasons: string[] }}
 */
export function judgeRendered(rendered, { name, date, control } = {}) {
  const reasons = []
  if (!rendered || rendered.error) {
    return { verified: false, nameWords: [], missingWords: [], yearFound: null, notFound: false, differs: null, reasons: [`render failed: ${rendered?.error || 'no result'}`] }
  }
  const all = fold([rendered.title, ...(rendered.h1 || []), rendered.text].join(' '))
  const words = new Set(all.split(/[^a-z0-9]+/).filter(Boolean).map(w => w.slice(0, 6)))
  const nameWords = name ? [...nameTokens(name, '')] : []
  const missingWords = nameWords.filter(w => !words.has(w))
  if (name && nameWords.length === 0) reasons.push('the name has no distinctive word to look for')
  if (missingWords.length) reasons.push(`name words missing: ${missingWords.join(', ')}`)
  const year = date ? String(date).slice(0, 4) : null
  const yearFound = year ? all.includes(year) : null
  if (year && !yearFound) reasons.push(`year ${year} not on the page`)
  const notFound = looksNotFound(rendered)
  if (notFound) reasons.push('the page says not found')
  let differs = null
  if (control !== undefined) {
    differs = differsFromControl(rendered, control)
    if (!differs) reasons.push(control?.error ? `control render failed: ${control.error}` : 'the page does not differ from a made-up address')
  }
  if (String(rendered.text || '').trim().length < 200) reasons.push('almost no text rendered')
  return { verified: reasons.length === 0, nameWords, missingWords, yearFound, notFound, differs, reasons }
}

function show(label, r) {
  if (r.error) { console.log(`${label}: ERROR ${r.error}`); return }
  console.log(`${label}: ${r.finalUrl} (HTTP ${r.status ?? '?'})`)
  console.log(`  title: ${r.title || '(none)'}`)
  console.log(`  h1:    ${(r.h1 || []).join(' | ') || '(none)'}`)
  console.log(`  text:  ${String(r.text || '').length} chars`)
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (!args.url) {
    console.error('Usage: check-rendered-url.js <url> [--name "<event name>"] [--date YYYY-MM-DD] [--control]')
    process.exit(1)
  }
  const real = await renderPage(args.url)
  show('page', real)
  let control
  if (args.control && !real.error) {
    const cUrl = controlUrl(args.url)
    control = await renderPage(cUrl)
    show('control', control)
  }
  const v = judgeRendered(real, { name: args.name, date: args.date, ...(args.control ? { control } : {}) })
  if (args.name) console.log(`name words: ${v.nameWords.join(', ') || '(none)'}; missing: ${v.missingWords.join(', ') || 'none'}`)
  if (args.date) console.log(`year ${String(args.date).slice(0, 4)} on page: ${v.yearFound ? 'yes' : 'no'}`)
  console.log(`not-found text: ${v.notFound ? 'yes' : 'no'}`)
  if (args.control) console.log(`differs from control: ${v.differs ? 'yes' : 'no'}`)
  console.log(v.verified ? 'VERIFIED' : `NOT VERIFIED: ${v.reasons.join('; ')}`)
  return v.verified ? 0 : 2
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
    .then(async (code) => { await closeBrowser(); process.exit(code) })
    .catch(async (err) => { console.error(err); await closeBrowser(); process.exit(2) })
}
