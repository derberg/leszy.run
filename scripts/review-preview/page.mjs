// The review page: one self-contained index.html (inline CSS and JS, nothing from a CDN)
// that steps through every Item the collectors returned. See items.mjs for the contract.
//
// Every string from an item is escaped. An e-mail's HTML is shown only inside
// <iframe sandbox="allow-same-origin" srcdoc="…"> (kept in data-srcdoc and assigned when the
// item is first shown, so a page of 80 e-mails does not lay out 160 documents on load) with a
// CSP that loads nothing remote: no
// script runs inside (no allow-scripts), so a hostile e-mail cannot reach the page around
// it; allow-same-origin only lets the page read the frame's height.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { changeSummary, diffTokens, escapeHtml, lineDiff, lineOps, markHtml, markedHtml, visibleText } from './diff.mjs'

export const GROUPS = ['E-mails', 'Pages', 'Documents', 'Not previewed']
const RANK = { failed: 0, new: 1, changed: 2, removed: 3, unpreviewed: 4, same: 5 }
const LABEL = { new: 'new', changed: 'changed', removed: 'removed', failed: 'failed', unpreviewed: 'not previewed', same: 'unchanged' }

const sha1 = (data) => createHash('sha1').update(data).digest('hex')

/** JSON that cannot end the <script> it sits in, whatever a string holds. */
export function scriptJson(value) {
  return JSON.stringify(value).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e').replaceAll('&', '\\u0026').replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029')
}

/**
 * Copies a screenshot into <out>/shots/<sha1 of its bytes>.png and returns its URL relative to
 * index.html, or null when the file is missing. Always a copy, also of a file already under
 * <out>: the page then shows the bytes this item was built from, whatever a later shot (or
 * another item with the same file name) writes over the original.
 */
function placeShot(path, out, cache) {
  if (cache.has(path)) return cache.get(path)
  let result = null
  if (path && existsSync(path)) {
    const bytes = readFileSync(resolve(path))
    const hash = sha1(bytes)
    const target = join(resolve(out), 'shots', `${hash}.png`)
    if (!existsSync(target)) writeFileSync(target, bytes)
    result = { url: `shots/${hash}.png`, hash }
  }
  cache.set(path, result)
  return result
}

/** Removes the content-named shots of earlier runs that this page no longer shows. */
function pruneShots(out, shots) {
  const used = new Set([...shots.values()].filter(Boolean).map((s) => s.url.slice('shots/'.length)))
  const dir = join(out, 'shots')
  for (const name of readdirSync(dir)) {
    if (/^[0-9a-f]{16,40}\.png$/.test(name) && !used.has(name)) rmSync(join(dir, name), { force: true })
  }
}

/**
 * The items with ids unique on the page, in the order the collectors returned them: a repeat
 * gets '#2', '#3'…, the same one on every run (the sidebar's order depends on the status).
 */
export function uniqueIds(items) {
  const seen = new Map()
  const taken = new Set(items.map((i) => String(i.id)))
  return items.map((item) => {
    const id = String(item.id)
    const n = (seen.get(id) ?? 0) + 1
    seen.set(id, n)
    if (n === 1) return item
    let k = n
    while (taken.has(`${id}#${k}`)) k++
    taken.add(`${id}#${k}`)
    return { ...item, id: `${id}#${k}` }
  })
}

/** A hash of what the item shows; a reviewed mark is kept only while it is unchanged. */
function contentHash(item, shots) {
  const sideShots = (side) => side?.shots ? Object.fromEntries(Object.entries(side.shots).map(([k, p]) => [k, shots.get(p)?.hash ?? 'missing'])) : null
  return sha1(JSON.stringify({
    status: item.status,
    note: item.note ?? '',
    before: item.kind === 'screen' ? { ...item.before, shots: sideShots(item.before) } : item.before,
    after: item.kind === 'screen' ? { ...item.after, shots: sideShots(item.after) } : item.after,
  })).slice(0, 12)
}

const errorBox = (side) => side?.error ? `<div class="err"><strong>Failed:</strong> ${escapeHtml(side.error)}</div>` : ''
const placeholder = (text) => `<div class="card none">${escapeHtml(text)}</div>`

/** Marks for one field: both sides marked when both exist, else plain escaped text. */
function marks(before, after, field) {
  const b = before && !before.error ? String(before[field] ?? '') : null
  const a = after && !after.error ? String(after[field] ?? '') : null
  if (b !== null && a !== null) return markedHtml(b, a)
  return { before: b === null ? '' : escapeHtml(b), after: a === null ? '' : escapeHtml(a) }
}

const lineRow = (l) => `<div class="ln">${l || '&nbsp;'}</div>`
const hasMark = (l) => /<(ins|del)[ >]/.test(l)

/** One side alone (new or removed): every line shown. */
function plainLines(html) {
  return html.split('\n').map(lineRow).join('')
}

/**
 * Both sides of a text, aligned by line and folded together: a stretch of lines unchanged
 * on both sides becomes one fold of the same length on each side (folds open together), and
 * a side that lacks a line gets an empty row, so before and after stay level.
 */
export function foldPair(rawBefore, rawAfter, markedBefore, markedAfter, context = 2) {
  const lb = markedBefore.split('\n')
  const la = markedAfter.split('\n')
  const rows = []
  let i = 0
  let j = 0
  let dels = []
  let ins = []
  const flush = () => {
    for (let k = 0; k < Math.max(dels.length, ins.length); k++) rows.push({ b: dels[k], a: ins[k] })
    dels = []
    ins = []
  }
  for (const o of lineOps(String(rawBefore).split('\n'), String(rawAfter).split('\n'))) {
    if (o.op === 'same') { flush(); rows.push({ b: i++, a: j++ }) } else if (o.op === 'del') dels.push(i++)
    else ins.push(j++)
  }
  flush()
  const plain = rows.map((r) => r.b !== undefined && r.a !== undefined && !hasMark(lb[r.b] ?? '') && !hasMark(la[r.a] ?? ''))
  const keep = new Uint8Array(rows.length)
  plain.forEach((p, k) => {
    if (!p) for (let x = Math.max(0, k - context); x <= Math.min(rows.length - 1, k + context); x++) keep[x] = 1
  })
  const left = []
  const right = []
  const cell = (lines, n) => (n === undefined ? '<div class="ln gap">&nbsp;</div>' : lineRow(lines[n]))
  let run = []
  let folds = 0
  const flushRun = () => {
    if (run.length >= 3) {
      const label = `<summary>… ${run.length} unchanged lines …</summary>`
      left.push(`<details class="skip" data-fold="${folds}">${label}${run.map((r) => cell(lb, r.b)).join('')}</details>`)
      right.push(`<details class="skip" data-fold="${folds}">${label}${run.map((r) => cell(la, r.a)).join('')}</details>`)
      folds++
    } else {
      for (const r of run) { left.push(cell(lb, r.b)); right.push(cell(la, r.a)) }
    }
    run = []
  }
  rows.forEach((r, k) => {
    if (plain[k] && !keep[k]) { run.push(r); return }
    flushRun()
    left.push(cell(lb, r.b))
    right.push(cell(la, r.a))
  })
  flushRun()
  return { before: left.join(''), after: right.join('') }
}

/** HTML source with a line break between tags when it comes as a few very long lines. */
function sourceLines(html) {
  const text = String(html ?? '')
  return text.split('\n').some((l) => l.length > 300) ? text.replace(/>\s*</g, '>\n<') : text
}

function sourceDiff(before, after) {
  const diff = lineDiff(sourceLines(before), sourceLines(after))
  if (!diff) return ''
  const rows = diff.split('\n').map((l) => {
    const cls = l.startsWith('+ ') ? 'a' : l.startsWith('- ') ? 'd' : l.startsWith('@@') ? 'h' : ''
    return `<div class="${cls}">${escapeHtml(l) || '&nbsp;'}</div>`
  })
  return `<details class="src"><summary>HTML source diff</summary><div class="srcbody">${rows.join('')}</div></details>`
}

// Inside the e-mail frame nothing may load from the network: no remote images, fonts or
// stylesheets (a tracking pixel would tell its owner the e-mail was opened here).
const EMAIL_CSP = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">`

/** The e-mail HTML with the CSP meta where a browser applies it: in the head, never before the doctype. */
export function withCsp(html) {
  html = String(html ?? '')
  for (const re of [/<head\b(?:[^>"']|"[^"]*"|'[^']*')*>/i, /<html\b(?:[^>"']|"[^"]*"|'[^']*')*>/i, /^\s*<!doctype[^>]*>/i]) {
    const m = re.exec(html)
    if (m) return html.slice(0, m.index + m[0].length) + EMAIL_CSP + html.slice(m.index + m[0].length)
  }
  return EMAIL_CSP + html
}

/** The summary line under an item's title: 'N word changes: “a” → “b”; added “c”'. */
function summaryLine(count, examples) {
  if (!count) return ''
  const q = (s) => `<code>${escapeHtml(s)}</code>`
  const ex = examples.map((e) => (e.before && e.after ? `${q(e.before)} → ${q(e.after)}` : e.after ? `added ${q(e.after)}` : `removed ${q(e.before)}`))
  const more = count > examples.length ? `; ${count - examples.length} more` : ''
  return `${count} word change${count === 1 ? '' : 's'}: ${ex.join('; ')}${more}`
}

const sideSummary = (item, what) => {
  // A page of an app the base commit lacks: its before side holds only the reason.
  if (item.status === 'new' && item.after && !item.after.error) return `New ${what}`
  if (item.before?.error || item.after?.error) return `Failed to render: ${item.after?.error ? 'after' : 'before'} side`
  if (!item.before) return `New ${what}`
  if (!item.after) return `${what[0].toUpperCase()}${what.slice(1)} removed`
  return null
}

/**
 * The word changes of an e-mail: { count, examples, htmlOnly }. The text part is counted when
 * it changed, and with it the changes only the HTML part has (a word reworded in the HTML and
 * left alone in the text); when the text part did not change, the HTML's words are the count.
 */
export function emailChanges(b, a) {
  const all = (x, y) => changeSummary(diffTokens(x, y), Infinity)
  const subject = all(b.subject, a.subject)
  const text = all(b.text, a.text)
  let html = b.html !== a.html ? all(visibleText(b.html), visibleText(a.html)).examples : []
  if (text.count) {
    const key = (e) => `${e.before}\u0000${e.after}`
    const inText = new Set(text.examples.map(key))
    html = html.filter((e) => !inText.has(key(e)))
  }
  const htmlOnly = text.count ? html.length : 0
  return { count: subject.count + text.count + html.length, examples: [...subject.examples, ...text.examples, ...html], htmlOnly }
}

function emailSummary(item) {
  const fixed = sideSummary(item, 'e-mail')
  if (fixed) return escapeHtml(fixed)
  const { before: b, after: a } = item
  const { count, examples, htmlOnly } = emailChanges(b, a)
  if (!count) return b.html !== a.html ? 'Only the HTML markup changed; the words did not.' : 'No visible change.'
  return summaryLine(count, examples.slice(0, 2)) + (htmlOnly ? ` (${htmlOnly} only in the HTML part)` : '')
}

function textSummary(item) {
  const fixed = sideSummary(item, 'document')
  if (fixed) return escapeHtml(fixed)
  const s = changeSummary(diffTokens(item.before.text, item.after.text))
  return s.count ? summaryLine(s.count, s.examples) : 'Only whitespace changed.'
}

function emailSide(side, marked, missing, { subjectSame, html, clean }) {
  if (!side) return placeholder(missing)
  if (side.error) return `<div class="card">${errorBox(side)}</div>`
  const subject = (marked.subject || '<span class="muted">(no subject)</span>') + (subjectSame ? ' <span class="same-subject">subject unchanged</span>' : '')
  const alt = clean !== undefined && clean !== html ? ` data-clean="${escapeHtml(withCsp(clean))}"` : ''
  return `<div class="card email">
<div class="subject">${subject}</div>
<div class="frame"><iframe sandbox="allow-same-origin" referrerpolicy="no-referrer" title="E-mail HTML" data-srcdoc="${escapeHtml(withCsp(html))}"${alt}></iframe></div>
<div class="fnote">Remote images and fonts are blocked in this preview.</div>
<div class="label">Text part</div>
<div class="textpart">${marked.text || '<span class="muted">(empty)</span>'}</div>
</div>`
}

function emailCard(item) {
  const { before, after } = item
  const subject = marks(before, after, 'subject')
  const text = marks(before, after, 'text')
  const notes = []
  const both = before && after && !before.error && !after.error
  let html = { before: before?.html ?? '', after: after?.html ?? '' }
  let marked = false
  if (both) {
    const htmlChanged = before.html !== after.html
    const textChanged = before.text !== after.text
    if (htmlChanged && !textChanged) notes.push('The HTML part changed; the text part did not.')
    if (textChanged && !htmlChanged) notes.push('The text part changed; the HTML part did not.')
    if (!htmlChanged && !textChanged && before.subject !== after.subject) notes.push('Only the subject changed.')
    if (htmlChanged) {
      const m = markHtml(before.html, after.html)
      if (m.count) { html = m; marked = true }
    }
  }
  const subjectSame = both && before.subject === after.subject
  const toggle = marked
    ? '<div class="tabs ctl"><span class="glabel">Show:</span><button class="mk on" data-mk="marks" title="Changed words marked inside the e-mail">Marks</button><button class="mk" data-mk="clean" title="Exactly as sent">Clean</button></div>'
    : ''
  const cols = `<div class="cols"><div><div class="colhead">Before</div>${emailSide(before, { subject: subject.before, text: text.before }, 'Not sent before', { subjectSame, html: html.before, clean: marked ? before.html : undefined })}</div>
<div><div class="colhead">After</div>${emailSide(after, { subject: subject.after, text: text.after }, 'No longer sent', { subjectSame, html: html.after, clean: marked ? after.html : undefined })}</div></div>`
  const src = both ? sourceDiff(before.html, after.html) : ''
  return notes.map((n) => `<p class="info">${escapeHtml(n)}</p>`).join('') + toggle + cols + src
}

function screenCard(item, shots) {
  const viewports = [...new Set([...Object.keys(item.before?.shots ?? {}), ...Object.keys(item.after?.shots ?? {})])]
  const order = (v) => (v === 'desktop' ? 0 : v === 'mobile' ? 1 : 2)
  viewports.sort((a, b) => order(a) - order(b) || a.localeCompare(b))
  const absent = item.status === 'new' && item.before?.error
  const errors = `${absent ? `<p class="info">Before: ${escapeHtml(item.before.error)}.</p>` : errorBox(item.before)}${errorBox(item.after)}`
  if (!viewports.length) return errors || '<p class="info">No screenshot on either side.</p>'
  const both = item.before && item.after && !absent
  const img = (side, v, cls, missing) => {
    if (!side) return placeholder(missing)
    const shot = side.shots?.[v] ? shots.get(side.shots[v]) : null
    if (!shot) return placeholder(absent && side === item.before ? missing : side.error ? 'Not rendered' : `No ${v} screenshot`)
    return `<div class="card shot" title="Click: fit width / 100%"><div class="wrap"><img class="${cls}" loading="lazy" decoding="async" src="${escapeHtml(shot.url)}" alt="${escapeHtml(`${cls} ${v}`)}"></div></div><a class="full" href="${escapeHtml(shot.url)}" target="_blank" rel="noopener">open full size ↗</a>`
  }
  const tabs = `<div class="tabs ctl"><span class="glabel">Viewport:</span>${viewports.map((v, i) => `<button class="tab${i ? '' : ' on'}" data-vp="${escapeHtml(v)}">${escapeHtml(v)}</button>`).join('')}${
    both ? '<span class="glabel">Compare:</span><button class="mode on" data-mode="side">Side<span class="long"> by side</span></button><button class="mode" data-mode="overlay"><span class="long">Diff </span>overlay</button><button class="jump" title="Scroll to the first changed row">Jump<span class="long"> to change</span></button>' : ''}</div>`
  const panes = viewports.map((v, i) => `<div class="vp${i ? '' : ' on'}" data-vp="${escapeHtml(v)}">
<div class="cols side"><div><div class="colhead">Before</div>${img(item.before, v, 'before', 'Not there before')}</div><div><div class="colhead">After</div>${img(item.after, v, 'after', 'No longer there')}</div></div>
${both ? '<div class="overlay"><p class="info ovnote">Comparing…</p><div class="card shot" title="Click: fit width / 100%"><div class="wrap"><canvas></canvas></div></div></div><p class="info bandnote"></p>' : ''}
</div>`).join('')
  return errors + tabs + panes
}

function textCard(item) {
  const { before, after } = item
  const m = marks(before, after, 'text')
  let html = { before: plainLines(m.before), after: plainLines(m.after) }
  if (before && after && !before.error && !after.error) html = foldPair(before.text, after.text, m.before, m.after)
  const side = (s, body, missing) => {
    if (!s) return placeholder(missing)
    if (s.error) return `<div class="card">${errorBox(s)}</div>`
    return `<div class="card doc">${body}</div>`
  }
  return `<div class="cols text"><div><div class="colhead">Before</div>${side(before, html.before, 'Did not exist before')}</div><div><div class="colhead">After</div>${side(after, html.after, 'Removed')}</div></div>`
}

function card(item, shots) {
  if (item.kind === 'email') return emailCard(item)
  if (item.kind === 'screen') return screenCard(item, shots)
  if (item.kind === 'text') return textCard(item)
  return `<div class="card note">${escapeHtml(item.note ?? '')}</div>`
}

/** The 'what changed' strip above Before/After. Screens are filled in by the page's script. */
function summaryStrip(item) {
  if (item.status === 'same') return '<div class="summary">Unchanged.</div>'
  if (item.kind === 'email') return `<div class="summary">${emailSummary(item)}</div>`
  if (item.kind === 'text') return `<div class="summary">${textSummary(item)}</div>`
  if (item.kind === 'screen') {
    const fixed = sideSummary(item, 'page')
    return `<div class="summary"${fixed ? '' : ' data-screen'}>${escapeHtml(fixed ?? 'Comparing screenshots…')}</div>`
  }
  return ''
}

const KIND = { email: 'e-mail', screen: 'page', text: 'text', note: 'note' }

/** Sorted in sidebar order: group, then what needs a look first, then title. */
export function sortItems(items) {
  const g = (x) => (GROUPS.indexOf(x) < 0 ? GROUPS.length : GROUPS.indexOf(x))
  return [...items].sort((a, b) => g(a.group) - g(b.group) || (RANK[a.status] ?? 9) - (RANK[b.status] ?? 9) || String(a.title).localeCompare(String(b.title)))
}

/** Writes <out>/index.html (and <out>/shots/) and returns the path of index.html. */
export function buildPage({ items, out, branch = '', base = '', generatedAt = new Date().toISOString() }) {
  mkdirSync(join(out, 'shots'), { recursive: true })
  const sorted = sortItems(uniqueIds(items))
  const shots = new Map()
  for (const item of sorted) {
    if (item.kind !== 'screen') continue
    for (const side of [item.before, item.after]) for (const p of Object.values(side?.shots ?? {})) placeShot(p, out, shots)
  }
  pruneShots(out, shots)
  const counts = {}
  const meta = []
  const nav = []
  const sections = []
  let group = null
  let groupSame = 0
  const closeGroup = () => {
    if (group === null) return
    // The unchanged items of a group are folded behind a small button at its end.
    if (groupSame) nav.push(`<button class="unfold" data-n="${groupSame}">Show ${groupSame} unchanged</button>`)
    nav.push('</div>')
  }
  for (const item of sorted) {
    counts[item.status] = (counts[item.status] ?? 0) + 1
    const id = String(item.id)
    const hash = contentHash(item, shots)
    meta.push({ id, hash, group: item.group, same: item.status === 'same' })
    if (item.group !== group) {
      closeGroup()
      group = item.group
      groupSame = 0
      nav.push(`<div class="grp" data-group="${escapeHtml(group)}"><h2>${escapeHtml(group)}</h2>`)
    }
    if (item.status === 'same') groupSame++
    const kind = KIND[item.kind] ?? item.kind
    const tip = item.detail ? `${item.title}\n${item.detail}` : item.title
    nav.push(`<a href="#${escapeHtml(encodeURIComponent(id))}" data-id="${escapeHtml(id)}" class="${item.status === 'same' ? 'same' : ''}" title="${escapeHtml(tip)}"><span class="dot ${escapeHtml(item.status)}"></span><span class="t">${escapeHtml(item.title)}</span><span class="kind">${escapeHtml(kind)}</span><span class="tick">✓</span></a>`)
    const note = item.kind !== 'note' && item.note ? `<div class="itemnote">${escapeHtml(item.note)}</div>` : ''
    sections.push(`<section class="item" data-id="${escapeHtml(id)}" data-kind="${escapeHtml(item.kind)}">
<div class="head"><h2>${escapeHtml(item.title)}</h2><span class="badge ${escapeHtml(item.status)}">${escapeHtml(LABEL[item.status] ?? item.status)}</span></div>
${item.detail ? `<div class="detail">${escapeHtml(item.detail)}</div>` : ''}
${summaryStrip(item)}
${card(item, shots)}${note}</section>`)
  }
  closeGroup()
  const nothing = !sorted.some((i) => i.status !== 'same')
  const summary = Object.keys(RANK).filter((s) => counts[s]).map((s) => `<span class="cnt"><span class="dot ${s}"></span>${counts[s]} ${LABEL[s]}</span>`).join('')
  const values = {
    TITLE: escapeHtml(`Review: ${branch}`),
    BRANCH: escapeHtml(branch),
    BASE: escapeHtml(String(base).slice(0, 7)),
    GENERATED: escapeHtml(generatedAt),
    COUNTS: summary,
    NAV: nav.join(''),
    ITEMS: (nothing ? '<p class="nothing">Nothing differs from the base.</p>' : '') + sections.join('\n'),
    META: scriptJson(meta),
    KEY: scriptJson(`leszyrun-review:${branch}`),
  }
  // One pass, so a "{{…}}" inside an item's own text is never mistaken for a slot.
  const html = PAGE.replace(/\{\{([A-Z]+)\}\}/g, (whole, key) => values[key] ?? whole)
  const path = join(out, 'index.html')
  writeFileSync(path, html)
  return path
}

const PAGE = String.raw`<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>{{TITLE}}</title>
<style>
:root { --bg:#f6f7f9; --panel:#fff; --fg:#1f2328; --muted:#59636e; --line:#d8dee4; --accent:#0b62c4;
  --ins:#d1f4da; --ins-fg:#0b5a1f; --del:#ffdcd9; --del-fg:#8d1b13;
  --new:#1f9d55; --changed:#d48a00; --removed:#d1242f; --grey:#8c959f; }
* { box-sizing:border-box; }
html, body { min-height:100%; }
body { margin:0; font:15px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color:var(--fg); background:var(--bg);
  display:grid; grid-template-columns:290px minmax(0,1fr); }
aside { background:var(--panel); border-right:1px solid var(--line); overflow:auto; height:100vh; position:sticky; top:0; padding:14px 0 24px; }
aside h1 { font-size:15px; margin:0 16px 2px; overflow-wrap:anywhere; }
aside .sub { font-size:12px; color:var(--muted); margin:0 16px 8px; }
.counts { display:flex; flex-wrap:wrap; gap:4px 10px; margin:0 16px 8px; font-size:12px; color:var(--muted); }
.cnt { display:inline-flex; gap:4px; align-items:center; }
.progress { margin:0 16px 4px; font-size:12px; color:var(--muted); }
.legend { margin:0 16px 8px; font-size:12px; color:var(--muted); line-height:1.6; }
.sw { display:inline-block; width:6px; height:11px; vertical-align:-1px; } .sw.del { background:var(--removed); } .sw.ins { background:var(--new); } .sw.mag { background:#f0f; width:9px; }
aside h2 { font-size:11px; text-transform:uppercase; letter-spacing:.07em; color:var(--muted); margin:16px 16px 4px; }
aside a { display:flex; gap:8px; align-items:center; padding:5px 16px; color:var(--fg); text-decoration:none; font-size:14px; border-left:3px solid transparent; }
aside a:hover { background:#f0f3f6; }
aside a.active { background:#e7f0fb; border-left-color:var(--accent); }
aside a.same { display:none; }
.grp.open a.same { display:flex; color:var(--muted); }
aside a .t { flex:1; min-width:0; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; line-height:1.3; overflow-wrap:anywhere; }
aside a .kind { flex:none; font-size:10px; color:var(--muted); border:1px solid var(--line); border-radius:3px; padding:0 4px; line-height:1.5; }
aside a .tick { color:var(--new); font-weight:700; visibility:hidden; }
aside a.done .tick { visibility:visible; }
aside a.done .t { color:var(--muted); }
button.unfold { margin:4px 16px 2px; font:inherit; font-size:11px; color:var(--accent); background:none; border:0; padding:0; cursor:pointer; }
.dot { width:9px; height:9px; border-radius:50%; flex:none; display:inline-block; }
.dot.new, .badge.new { background:var(--new); } .dot.changed, .badge.changed { background:var(--changed); }
.dot.removed, .badge.removed { background:var(--removed); }
.dot.failed { background:#fff; box-shadow:inset 0 0 0 2px var(--removed); } .badge.failed { background:var(--removed); }
.dot.unpreviewed, .badge.unpreviewed { background:var(--grey); }
.dot.same { background:#fff; box-shadow:inset 0 0 0 2px var(--grey); } .badge.same { background:var(--grey); }
main { min-width:0; padding:0 28px 60px; }
.bar { position:sticky; top:0; z-index:3; background:var(--bg); display:flex; gap:8px; align-items:center; padding:10px 0; border-bottom:1px solid var(--line); margin-bottom:16px; flex-wrap:wrap; }
.bar .where { margin-right:auto; color:var(--muted); font-size:13px; white-space:nowrap; }
.bar button { font:inherit; font-size:14px; padding:5px 12px; border-radius:6px; border:1px solid var(--line); background:var(--panel); cursor:pointer; white-space:nowrap; color:var(--fg); }
.bar button.primary { background:#1a7f37; color:#fff; border-color:#1a7f37; }
.bar button.primary.done { background:var(--panel); color:#1a7f37; }
.bar button.primary kbd { background:transparent; color:inherit; border-color:currentColor; }
#menu { display:none; }
.item { display:none; max-width:1500px; }
.item.show { display:block; }
.head { display:flex; gap:10px; align-items:baseline; flex-wrap:wrap; margin-bottom:12px; }
.head h2 { margin:0; font-size:20px; overflow-wrap:anywhere; }
.badge { font-size:12px; padding:1px 8px; border-radius:10px; color:#fff; white-space:nowrap; }
.detail { color:var(--muted); font-size:13px; margin:-8px 0 14px; overflow-wrap:anywhere; font-family:ui-monospace, SFMono-Regular, Menlo, monospace; }
.cols { display:grid; grid-template-columns:repeat(2, minmax(0,1fr)); gap:16px; margin-bottom:14px; }
body.stacked .cols { grid-template-columns:minmax(0,1fr); }
.colhead { font-size:11px; text-transform:uppercase; letter-spacing:.07em; color:var(--muted); margin:0 0 4px; font-weight:600; }
.card { background:var(--panel); border:1px solid var(--line); border-radius:8px; padding:12px 14px; min-width:0; }
.card.none { color:var(--muted); font-style:italic; display:flex; align-items:center; justify-content:center; min-height:80px; }
.card.note { white-space:pre-wrap; overflow-wrap:anywhere; }
.err { background:#fff0ef; border:1px solid #f5b5b0; color:#8d1b13; border-radius:6px; padding:8px 10px; white-space:pre-wrap; overflow-wrap:anywhere; font-size:13px; margin-bottom:10px; font-family:ui-monospace, SFMono-Regular, Menlo, monospace; }
.info { color:var(--muted); font-size:13px; margin:0 0 12px; }
.muted { color:var(--muted); font-style:italic; }
.subject { font-weight:650; font-size:16px; padding-bottom:8px; margin-bottom:10px; border-bottom:1px solid var(--line); overflow-wrap:anywhere; }
.frame { border:1px solid var(--line); border-radius:4px; background:#fff; overflow:hidden; }
.frame iframe { width:100%; height:560px; border:0; display:block; }
.fnote { font-size:11px; color:var(--muted); margin-top:3px; }
.same-subject { font-weight:400; font-size:11px; color:var(--muted); border:1px solid var(--line); border-radius:3px; padding:0 5px; margin-left:4px; white-space:nowrap; }
.summary { background:var(--panel); border:1px solid var(--line); border-left:4px solid var(--changed); border-radius:6px; padding:6px 12px; font-size:14px; margin:0 0 12px; overflow-wrap:anywhere; }
.summary code { font:13px ui-monospace, SFMono-Regular, Menlo, monospace; background:#f0f3f6; border-radius:3px; padding:0 3px; }
.nothing { background:var(--panel); border:1px solid var(--line); border-radius:8px; padding:16px; font-size:16px; }
.label { font-size:11px; text-transform:uppercase; letter-spacing:.07em; color:var(--muted); margin:12px 0 4px; font-weight:600; }
.textpart { white-space:pre-wrap; overflow-wrap:anywhere; font:13px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; background:#fafbfc; border:1px solid var(--line); border-radius:4px; padding:8px 10px; max-height:480px; overflow:auto; }
details.src { margin:4px 0 14px; }
details.src summary { cursor:pointer; color:var(--accent); font-size:13px; }
.srcbody { font:12px/1.45 ui-monospace, SFMono-Regular, Menlo, monospace; background:var(--panel); border:1px solid var(--line); border-radius:6px; padding:8px 0; margin-top:6px; overflow:auto; max-height:600px; }
.srcbody div { white-space:pre-wrap; overflow-wrap:anywhere; padding:0 10px; }
.srcbody .a { background:var(--ins); color:var(--ins-fg); } .srcbody .d { background:var(--del); color:var(--del-fg); }
.srcbody .h { color:var(--muted); background:#f0f3f6; font-style:italic; }
.doc { font-size:14px; overflow-wrap:anywhere; }
.doc .ln { white-space:pre-wrap; min-height:1.5em; }
.doc .ln.gap { background:repeating-linear-gradient(135deg, transparent 0 6px, #f0f3f6 6px 9px); }
details.skip { margin:2px 0; }
details.skip summary { cursor:pointer; color:var(--muted); font-size:12px; font-style:italic; list-style:none; border-top:1px dashed var(--line); border-bottom:1px dashed var(--line); padding:1px 0; }
details.skip summary::-webkit-details-marker { display:none; }
details.skip[open] summary { margin-bottom:2px; }
.itemnote { background:#fff8e1; border:1px solid #f0d98a; border-radius:6px; padding:8px 12px; font-size:13px; white-space:pre-wrap; overflow-wrap:anywhere; margin-top:8px; }
.tabs { display:flex; gap:6px; flex-wrap:wrap; align-items:center; margin-bottom:10px; }
.tabs .glabel { font-size:12px; color:var(--muted); margin-left:6px; white-space:nowrap; } .tabs .glabel:first-child { margin-left:0; }
.tabs button { white-space:nowrap; }
.tabs button { font:inherit; font-size:13px; padding:3px 12px; border-radius:14px; border:1px solid var(--line); background:var(--panel); cursor:pointer; color:var(--fg); }
.tabs button.on { background:var(--fg); color:#fff; border-color:var(--fg); }
.vp { display:none; } .vp.on { display:block; }
.vp .overlay { display:none; } .vp.ov .overlay { display:block; } .vp.ov .side, .vp.ov .bandnote { display:none; }
.shot { padding:0; overflow:hidden; cursor:zoom-in; }
.shot.actual { overflow-x:auto; cursor:zoom-out; }
.shot .wrap { position:relative; width:fit-content; max-width:100%; margin:0 auto; }
.shot.actual .wrap { max-width:none; }
.shot img, .shot canvas { display:block; max-width:100%; height:auto; }
.shot.actual img, .shot.actual canvas { max-width:none; }
a.full { font-size:12px; color:var(--accent); display:inline-block; margin-top:3px; }
.band { position:absolute; left:0; width:7px; pointer-events:none; }
.band.ins { background:var(--new); left:auto; right:0; } .band.del { background:var(--removed); }
ins { background:var(--ins); color:var(--ins-fg); text-decoration:none; border-radius:2px; }
del { background:var(--del); color:var(--del-fg); border-radius:2px; text-decoration:line-through; text-decoration-thickness:1px; }
ins.ws, del.ws { font-weight:700; padding:0 1px; text-decoration:none; }
kbd { font:11px ui-monospace, monospace; border:1px solid var(--line); border-bottom-width:2px; border-radius:3px; padding:0 4px; background:#fff; }
@media (max-width: 820px) {
  body { display:block; }
  aside { position:fixed; inset:0 auto 0 0; width:min(86vw, 320px); z-index:10; transform:translateX(-105%); transition:transform .15s; box-shadow:0 0 24px rgba(0,0,0,.2); }
  body.menu aside { transform:none; }
  #menu { display:inline-block; }
  main { padding:0 12px 48px; }
  .cols { grid-template-columns:minmax(0,1fr); }
  .frame { height:520px; }
  .bar { flex-wrap:nowrap; overflow-x:auto; gap:6px; }
  .bar .where { margin-right:auto; font-size:12px; }
  .bar kbd, .long { display:none; }
  .bar button { padding:5px 9px; }
  #layout { display:none; }
  .tabs.ctl { flex-wrap:nowrap; overflow-x:auto; padding-bottom:2px; }
  .frame iframe { height:60vh !important; }
  .shot { max-height:60vh; overflow:auto; }
}
</style></head><body>
<aside>
<h1>{{BRANCH}}</h1>
<p class="sub">Before: base {{BASE}} · After: this checkout<br>Built {{GENERATED}}</p>
<div class="counts">{{COUNTS}}</div>
<p class="progress"><span id="done">0</span> of <span id="total">0</span> changed reviewed</p>
<p class="legend"><ins>added</ins> <del>removed</del> words<br>Pages: <span class="sw del"></span> left strip: rows gone or changed · <span class="sw ins"></span> right strip: rows new or changed · Diff overlay: <span class="sw mag"></span> pixels that differ<br><kbd>j</kbd> <kbd>k</kbd> move · <kbd>r</kbd> reviewed</p>
{{NAV}}
</aside>
<main>
<div class="bar"><button id="menu" aria-label="Items">☰ Items</button><span class="where" id="where"></span>
<button id="layout" title="Show Before above After instead of side by side">Stack before/after</button>
<button id="prev" title="Previous item (k)">←<span class="long"> Prev</span> <kbd>k</kbd></button><button id="mark" class="primary" title="Mark reviewed (r)"><span class="ml">Mark reviewed</span> <kbd>r</kbd></button><button id="next" title="Next item (j)"><span class="long">Next </span><kbd>j</kbd> →</button></div>
{{ITEMS}}
</main>
<script>
(() => {
const meta = {{META}};
const KEY = {{KEY}};
const byId = new Map(meta.map(m => [m.id, m]));
const sections = new Map([...document.querySelectorAll('section.item')].map(s => [s.dataset.id, s]));
const links = new Map([...document.querySelectorAll('aside a[data-id]')].map(a => [a.dataset.id, a]));
let marks = {};
try { marks = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch { marks = {}; }
const isDone = id => marks[id] === byId.get(id).hash;
const visible = () => meta.filter(m => !m.same || links.get(m.id).closest('.grp').classList.contains('open')).map(m => m.id);
let current = null;
function show(id) {
  if (!byId.has(id)) id = visible()[0] || (meta[0] && meta[0].id);
  if (!id) return;
  const m = byId.get(id);
  if (m.same) links.get(id).closest('.grp').classList.add('open');
  current = id;
  sections.forEach((s, k) => s.classList.toggle('show', k === id));
  links.forEach((a, k) => a.classList.toggle('active', k === id));
  links.get(id).scrollIntoView({ block: 'nearest' });
  history.replaceState(null, '', '#' + encodeURIComponent(id));
  window.scrollTo(0, 0);
  document.body.classList.remove('menu');
  paint();
  loadFrames(sections.get(id));
  sizeFrames(sections.get(id));
  prepare(sections.get(id));
}
function step(d) {
  const ids = visible();
  if (!ids.length) return;
  const i = ids.indexOf(current);
  show(ids[((i < 0 ? 0 : i + d) + ids.length) % ids.length]);
}
function paint() {
  links.forEach((a, k) => a.classList.toggle('done', isDone(k)));
  const changed = meta.filter(m => !m.same);
  document.getElementById('done').textContent = changed.filter(m => isDone(m.id)).length;
  document.getElementById('total').textContent = changed.length;
  const b = document.getElementById('mark');
  const d = current && isDone(current);
  b.querySelector('.ml').textContent = d ? 'Reviewed ✓' : 'Mark reviewed';
  b.classList.toggle('done', !!d);
  const ids = visible();
  document.getElementById('where').textContent = current ? (ids.indexOf(current) + 1) + ' of ' + ids.length : '';
}
function toggleMark() {
  if (!current) return;
  if (isDone(current)) delete marks[current]; else marks[current] = byId.get(current).hash;
  // Marks of items that are gone or changed are dropped, so the store stays small.
  for (const k of Object.keys(marks)) if (!byId.has(k) || marks[k] !== byId.get(k).hash) delete marks[k];
  try { localStorage.setItem(KEY, JSON.stringify(marks)); } catch {}
  if (isDone(current)) step(1); else paint();
}

// ---- screenshots
// Browsers refuse a canvas beyond these (Chrome: 32,767 px a side, 268 million px in all;
// Safari less): the drawing then comes back empty or throws, with nothing saying why.
const MAX_SIDE = 32767, MAX_AREA = 268435456;
const TOO_TALL = 'page too tall for the pixel diff; compare side by side';
function fits(w, h) { return w <= MAX_SIDE && h <= MAX_SIDE && w * h <= MAX_AREA; }
async function pixels(img) {
  // The shots are lazy (a page with many items loads only what is looked at); a pane that is
  // not on screen, the other viewport's, would never load by itself.
  img.loading = 'eager';
  if (!img.complete || !img.naturalWidth) await img.decode();
  if (!fits(img.naturalWidth, img.naturalHeight)) throw Object.assign(new Error(TOO_TALL), { tooTall: true });
  const c = document.createElement('canvas');
  c.width = img.naturalWidth; c.height = img.naturalHeight;
  const x = c.getContext('2d', { willReadFrequently: true });
  if (!x) throw Object.assign(new Error(TOO_TALL), { tooTall: true });
  x.drawImage(img, 0, 0);
  return { w: c.width, h: c.height, data: x.getImageData(0, 0, c.width, c.height).data };
}
// Rows hashed and aligned (LCS over runs of equal rows), so a block that only moved down is
// not marked in side-by-side mode; what changed or is new gets a band in the margin.
function rowHashes(p) {
  const out = new Array(p.h), W = p.w * 4;
  for (let y = 0; y < p.h; y++) {
    let h = 2166136261 ^ p.w;
    for (let i = y * W, e = i + W; i < e; i += 4) h = Math.imul(h ^ (p.data[i] | p.data[i + 1] << 8 | p.data[i + 2] << 16), 16777619);
    out[y] = h >>> 0;
  }
  return out;
}
function runs(hs) {
  const out = [];
  for (let y = 0; y < hs.length; y++) {
    const l = out[out.length - 1];
    if (l && l.hash === hs[y]) l.end = y + 1; else out.push({ hash: hs[y], start: y, end: y + 1 });
  }
  return out;
}
function unmatched(a, b) {
  const ka = a.map(r => r.hash + ':' + (r.end - r.start)), kb = b.map(r => r.hash + ':' + (r.end - r.start));
  let lo = 0; while (lo < ka.length && lo < kb.length && ka[lo] === kb[lo]) lo++;
  let ha = ka.length, hb = kb.length; while (ha > lo && hb > lo && ka[ha - 1] === kb[hb - 1]) { ha--; hb--; }
  const n = ha - lo, m = hb - lo, keepA = new Uint8Array(ka.length), keepB = new Uint8Array(kb.length);
  for (let i = 0; i < lo; i++) keepA[i] = keepB[i] = 1;
  for (let i = ha; i < ka.length; i++) keepA[i] = 1;
  for (let j = hb; j < kb.length; j++) keepB[j] = 1;
  if (n && m && n * m > 16e6) {
    const where = new Map();
    for (let j = hb - 1; j >= lo; j--) { if (!where.has(kb[j])) where.set(kb[j], []); where.get(kb[j]).push(j); }
    let j = lo;
    for (let i = lo; i < ha; i++) {
      const list = where.get(ka[i]);
      while (list && list.length && list[list.length - 1] < j) list.pop();
      if (list && list.length && list[list.length - 1] - j < 400) { j = list.pop(); keepA[i] = keepB[j] = 1; j++; }
    }
  } else if (n && m) {
    const t = new Uint16Array((n + 1) * (m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
      t[i * (m + 1) + j] = ka[lo + i] === kb[lo + j] ? t[(i + 1) * (m + 1) + j + 1] + 1 : Math.max(t[(i + 1) * (m + 1) + j], t[i * (m + 1) + j + 1]);
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (ka[lo + i] === kb[lo + j]) { keepA[lo + i] = keepB[lo + j] = 1; i++; j++; }
      else if (t[(i + 1) * (m + 1) + j] >= t[i * (m + 1) + j + 1]) i++; else j++;
    }
  }
  return [a.filter((_, i) => !keepA[i]), b.filter((_, j) => !keepB[j])];
}
function bands(img, changed, kind) {
  const merged = [];
  for (const r of changed) { const l = merged[merged.length - 1]; if (l && r.start - l.end < 8) l.end = r.end; else merged.push({ ...r }); }
  for (const r of merged) {
    const d = document.createElement('div');
    d.className = 'band ' + kind;
    d.style.top = (r.start / img.naturalHeight * 100) + '%';
    d.style.height = Math.max((r.end - r.start) / img.naturalHeight * 100, .4) + '%';
    img.parentElement.appendChild(d);
  }
  return merged.length;
}
// Pixel overlay: the after image dimmed, every pixel that differs by more than TOL in any
// channel painted magenta; the shorter image is padded, and padding counts as changed.
const TOL = 16;
function overlay(pa, pb, canvas) {
  const w = Math.max(pa.w, pb.w), h = Math.max(pa.h, pb.h), M = 10, W = w + M;
  canvas.width = W; canvas.height = h;
  const ctx = canvas.getContext('2d');
  const out = ctx.createImageData(W, h), o = out.data;
  let changed = 0, first = -1;
  for (let y = 0; y < h; y++) {
    let rowChanged = false, onlyA = y >= pb.h, onlyB = y >= pa.h;
    for (let x = 0; x < w; x++) {
      const ia = x < pa.w && y < pa.h ? (y * pa.w + x) * 4 : -1, ib = x < pb.w && y < pb.h ? (y * pb.w + x) * 4 : -1;
      let diff;
      if (ia < 0 || ib < 0) diff = ia !== ib;
      else diff = Math.abs(pa.data[ia] - pb.data[ib]) > TOL || Math.abs(pa.data[ia + 1] - pb.data[ib + 1]) > TOL || Math.abs(pa.data[ia + 2] - pb.data[ib + 2]) > TOL || Math.abs(pa.data[ia + 3] - pb.data[ib + 3]) > TOL;
      const k = (y * W + x + M) * 4;
      if (diff) { changed++; rowChanged = true; o[k] = 255; o[k + 1] = 0; o[k + 2] = 255; o[k + 3] = 255; }
      else {
        const s = ib >= 0 ? pb.data : pa.data, i = ib >= 0 ? ib : ia;
        // dimmed toward white
        o[k] = 255 - (255 - s[i]) * .28; o[k + 1] = 255 - (255 - s[i + 1]) * .28; o[k + 2] = 255 - (255 - s[i + 2]) * .28; o[k + 3] = 255;
      }
    }
    if (rowChanged && first < 0) first = y;
    // Margin: green where the after side changed, red where only the before side has the row.
    const c = !rowChanged ? [240, 242, 245] : onlyA ? [209, 36, 47] : onlyB ? [31, 157, 85] : [212, 138, 0];
    for (let x = 0; x < M - 2; x++) { const k = (y * W + x) * 4; o[k] = c[0]; o[k + 1] = c[1]; o[k + 2] = c[2]; o[k + 3] = 255; }
  }
  ctx.putImageData(out, 0, 0);
  return { changed, total: w * h, first };
}
const done = new WeakSet();
async function preparePane(vp) {
  if (done.has(vp)) return;
  done.add(vp);
  const a = vp.querySelector('img.before'), b = vp.querySelector('img.after');
  const note = vp.querySelector('.ovnote'), bnote = vp.querySelector('.bandnote');
  if (!a || !b) { if (note) note.textContent = 'Only one side has this screenshot.'; return; }
  let pa, pb;
  const fail = e => {
    // Past 16,384 px (Safari's limit) a failure is the size, whatever the browser calls it.
    const big = e.tooTall || e.name === 'RangeError' || Math.max(a.naturalHeight || 0, b.naturalHeight || 0) > 16384;
    const msg = big ? TOO_TALL[0].toUpperCase() + TOO_TALL.slice(1) + ' (' + a.naturalWidth + '×' + a.naturalHeight + ' and ' + b.naturalWidth + '×' + b.naturalHeight + ' px).'
      : 'Could not compare the screenshots (' + e.message + ').' + (location.protocol === 'file:' ? ' Serve the page (--serve) rather than opening it as a file.' : '');
    if (note) note.textContent = msg; if (bnote) bnote.textContent = msg;
    vp._r = null; vp._msg = big ? 'too tall for the pixel diff' : 'not compared';
  };
  try { [pa, pb] = await Promise.all([pixels(a), pixels(b)]); }
  catch (e) { fail(e); return; }
  // The overlay is as tall as the taller shot and 10 px wider than the wider one.
  if (!fits(Math.max(pa.w, pb.w) + 10, Math.max(pa.h, pb.h))) { fail(Object.assign(new Error(TOO_TALL), { tooTall: true })); return; }
  const [gone, added] = unmatched(runs(rowHashes(pa)), runs(rowHashes(pb)));
  const nb = bands(a, gone, 'del') + bands(b, added, 'ins');
  if (bnote) bnote.textContent = nb ? 'Red strip on the left: rows gone or changed. Green strip on the right: rows new or changed. Rows that only moved are not marked. Click a screenshot for 100%.' : 'Every row of the after screenshot is found in the before one.';
  let r;
  try { r = overlay(pa, pb, vp.querySelector('.overlay canvas')); } catch (e) { fail(e); return; }
  vp._r = { changed: r.changed, total: r.total, firstOv: r.first, firstAfter: added.length ? added[0].start : -1, firstBefore: gone.length ? gone[0].start : -1 };
  note.textContent = r.changed
    ? r.changed.toLocaleString() + ' px changed (' + pct(r) + ')' + (pa.w !== pb.w || pa.h !== pb.h ? ' · sizes ' + pa.w + '×' + pa.h + ' → ' + pb.w + '×' + pb.h : '') + '. Magenta pixels differ; the margin marks changed rows.'
    : 'Pixel-identical.';
}
function pct(r) { const p = r.changed / r.total * 100; return p > 0 && p < 0.01 ? '<0.01%' : p.toFixed(2) + '%'; }
function setMode(s, mode) {
  s.querySelectorAll('.mode').forEach(x => x.classList.toggle('on', x.dataset.mode === mode));
  s.querySelectorAll('.vp').forEach(v => v.classList.toggle('ov', mode === 'overlay'));
}
async function prepare(section) {
  if (!section || section.dataset.kind !== 'screen' || section._prep) return;
  section._prep = true;
  const panes = [...section.querySelectorAll('.vp')];
  for (const vp of panes) await preparePane(vp);
  const strip = section.querySelector('.summary[data-screen]');
  if (strip) strip.textContent = panes.map(vp => {
    const r = vp._r;
    return vp.dataset.vp + ': ' + (!r ? (vp._msg || 'not compared') : r.changed ? r.changed.toLocaleString() + ' px (' + pct(r) + ') differ' : 'identical');
  }).join(' · ');
  // A small change is easier to find in the overlay than by comparing two screenshots.
  const r = (section.querySelector('.vp.on') || {})._r;
  if (!section.dataset.userMode && r && r.changed && r.changed / r.total < 0.01) setMode(section, 'overlay');
}
function jump(section) {
  const vp = section.querySelector('.vp.on'), r = vp && vp._r;
  if (!r) return;
  let el, row;
  if (vp.classList.contains('ov')) { el = vp.querySelector('.overlay canvas'); row = r.firstOv; }
  else if (r.firstAfter >= 0) { el = vp.querySelector('img.after'); row = r.firstAfter; }
  else { el = vp.querySelector('img.before'); row = r.firstBefore; }
  if (!el || row < 0) return;
  const natural = el.naturalHeight || el.height, rect = el.getBoundingClientRect(), y = row / natural * rect.height;
  const box = el.closest('.shot');
  if (box.scrollHeight > box.clientHeight + 1) {
    box.scrollTop = Math.max(0, y - 60);
    window.scrollTo({ top: window.scrollY + box.getBoundingClientRect().top - 120 });
  } else window.scrollTo({ top: window.scrollY + rect.top + y - 160 });
}
document.querySelectorAll('section.item[data-kind=screen]').forEach(s => {
  s.querySelectorAll('.tab').forEach(t => t.onclick = () => {
    s.querySelectorAll('.tab').forEach(x => x.classList.toggle('on', x === t));
    s.querySelectorAll('.vp').forEach(v => v.classList.toggle('on', v.dataset.vp === t.dataset.vp));
    prepare(s);
  });
  s.querySelectorAll('.mode').forEach(t => t.onclick = () => { s.dataset.userMode = '1'; setMode(s, t.dataset.mode); });
  s.querySelectorAll('.jump').forEach(t => t.onclick = () => jump(s));
  s.querySelectorAll('.shot').forEach(c => c.onclick = () => c.classList.toggle('actual'));
});

// ---- e-mail frames: no script runs inside (sandbox without allow-scripts); allow-same-origin
// only lets this page read the frame's height to fit it to the e-mail.
function sizeFrame(f) {
  if (!f.offsetParent) return;
  try {
    const d = f.contentDocument;
    if (!d || !d.documentElement) return;
    const was = f.style.height;
    f.style.height = '40px';
    const h = Math.max(d.documentElement.scrollHeight, d.body ? d.body.scrollHeight : 0);
    f.style.height = h > 40 ? Math.min(1600, h + 2) + 'px' : was;
  } catch {}
}
function sizeFrames(section) { if (section) section.querySelectorAll('.frame iframe').forEach(sizeFrame); }
document.querySelectorAll('.frame iframe').forEach(f => f.addEventListener('load', () => sizeFrame(f)));
window.addEventListener('resize', () => sizeFrames(current && sections.get(current)));
// An e-mail's document is built when its item is first shown, not on page load.
const CLEAN = KEY + ':clean';
let cleanMode = false;
try { cleanMode = !!localStorage.getItem(CLEAN); } catch {}
const wanted = f => (cleanMode && f.dataset.clean !== undefined ? f.dataset.clean : f.dataset.srcdoc);
function loadFrames(section) {
  if (!section) return;
  section.querySelectorAll('iframe[data-srcdoc]').forEach(f => { if (f.getAttribute('srcdoc') !== wanted(f)) f.setAttribute('srcdoc', wanted(f)); });
}
function setClean(clean) {
  cleanMode = clean;
  // Only the frames already built; the others take the mode when their item is shown.
  document.querySelectorAll('iframe[data-clean][srcdoc]').forEach(f => { if (f.getAttribute('srcdoc') !== wanted(f)) f.setAttribute('srcdoc', wanted(f)); });
  document.querySelectorAll('button.mk').forEach(b => b.classList.toggle('on', (b.dataset.mk === 'clean') === clean));
  try { localStorage.setItem(CLEAN, clean ? '1' : ''); } catch {}
}
document.querySelectorAll('button.mk').forEach(b => b.onclick = () => setClean(b.dataset.mk === 'clean'));
if (cleanMode) setClean(true);

// ---- texts: a fold opens and closes on both sides together
document.querySelectorAll('section.item[data-kind=text]').forEach(s => s.addEventListener('toggle', e => {
  const d = e.target;
  if (!d.matches || !d.matches('details.skip')) return;
  s.querySelectorAll('details.skip[data-fold="' + d.dataset.fold + '"]').forEach(x => { if (x !== d && x.open !== d.open) x.open = d.open; });
}, true));

// ---- chrome
document.querySelectorAll('aside a[data-id]').forEach(a => a.addEventListener('click', e => { e.preventDefault(); show(a.dataset.id); }));
document.querySelectorAll('button.unfold').forEach(b => b.onclick = () => {
  const g = b.closest('.grp'); g.classList.toggle('open');
  b.textContent = g.classList.contains('open') ? 'Hide unchanged' : 'Show ' + b.dataset.n + ' unchanged';
  paint();
});
document.getElementById('prev').onclick = () => step(-1);
document.getElementById('next').onclick = () => step(1);
document.getElementById('mark').onclick = toggleMark;
document.getElementById('menu').onclick = () => document.body.classList.toggle('menu');
const layout = document.getElementById('layout');
function setLayout(stacked) { document.body.classList.toggle('stacked', stacked); layout.textContent = stacked ? 'Side by side' : 'Stack before/after'; try { localStorage.setItem(KEY + ':stacked', stacked ? '1' : ''); } catch {} }
layout.onclick = () => setLayout(!document.body.classList.contains('stacked'));
try { setLayout(!!localStorage.getItem(KEY + ':stacked')); } catch {}
document.addEventListener('keydown', e => {
  if (e.metaKey || e.ctrlKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
  if (e.key === 'j' || e.key === 'ArrowRight') { e.preventDefault(); step(1); }
  else if (e.key === 'k' || e.key === 'ArrowLeft') { e.preventDefault(); step(-1); }
  else if (e.key === 'r') toggleMark();
});
window.addEventListener('hashchange', () => { const id = decodeURIComponent(location.hash.slice(1)); if (id !== current && byId.has(id)) show(id); });
show(decodeURIComponent(location.hash.slice(1)));
})();
</script>
</body></html>
`
