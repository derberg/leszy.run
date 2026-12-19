// The review page: one self-contained index.html (inline CSS and JS, nothing from a CDN)
// that steps through every Item the collectors returned. See items.mjs for the contract.
//
// Every string from an item is escaped. An e-mail's HTML is shown only inside
// <iframe sandbox="" srcdoc="…">: no script runs and it gets no origin, so a hostile
// e-mail cannot reach the page around it.
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import { escapeHtml, lineDiff, markedHtml } from './diff.mjs'

export const GROUPS = ['E-mails', 'Pages', 'Documents', 'Not previewed']
const RANK = { failed: 0, new: 1, changed: 2, removed: 3, unpreviewed: 4, same: 5 }
const LABEL = { new: 'new', changed: 'changed', removed: 'removed', failed: 'failed', unpreviewed: 'not previewed', same: 'unchanged' }

const sha1 = (data) => createHash('sha1').update(data).digest('hex')

/** JSON that cannot end the <script> it sits in, whatever a string holds. */
export function scriptJson(value) {
  return JSON.stringify(value).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e').replaceAll('&', '\\u0026').replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029')
}

/**
 * Copies a screenshot into <out>/shots (named by its content, so two items never collide)
 * and returns its URL relative to index.html, or null when the file is missing.
 * A file already under <out> is used where it is.
 */
function placeShot(path, out, cache) {
  if (cache.has(path)) return cache.get(path)
  let result = null
  if (path && existsSync(path)) {
    const abs = resolve(path)
    const root = resolve(out)
    let rel
    if (abs.startsWith(root + sep)) {
      rel = relative(root, abs)
    } else {
      const bytes = readFileSync(abs)
      rel = join('shots', `${sha1(bytes).slice(0, 16)}.png`)
      const target = join(root, rel)
      if (!existsSync(target)) copyFileSync(abs, target)
    }
    result = { url: rel.split(sep).map(encodeURIComponent).join('/'), hash: sha1(readFileSync(abs)) }
  }
  cache.set(path, result)
  return result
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

/** Splits marked HTML into lines and folds unchanged stretches, keeping `context` lines. */
function foldLines(html, context = 2) {
  const lines = html.split('\n')
  const changed = lines.map((l) => /<(ins|del)[ >]/.test(l))
  if (!changed.some(Boolean)) return lines.map((l) => `<div class="ln">${l || '&nbsp;'}</div>`).join('')
  const keep = new Uint8Array(lines.length)
  changed.forEach((c, i) => {
    if (c) for (let j = Math.max(0, i - context); j <= Math.min(lines.length - 1, i + context); j++) keep[j] = 1
  })
  const out = []
  let run = []
  const flush = () => {
    if (!run.length) return
    // A fold of one or two lines saves nothing; show them.
    if (run.length < 3) out.push(...run)
    else out.push(`<details class="skip"><summary>… ${run.length} unchanged lines …</summary>${run.join('')}</details>`)
    run = []
  }
  lines.forEach((l, i) => {
    const row = `<div class="ln">${l || '&nbsp;'}</div>`
    if (keep[i]) { flush(); out.push(row) } else run.push(row)
  })
  flush()
  return out.join('')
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

function emailSide(side, marked, missing) {
  if (!side) return placeholder(missing)
  if (side.error) return `<div class="card">${errorBox(side)}</div>`
  const subject = marked.subject || '<span class="muted">(no subject)</span>'
  return `<div class="card email">
<div class="subject">${subject}</div>
<div class="frame"><iframe sandbox="" referrerpolicy="no-referrer" title="E-mail HTML" srcdoc="${escapeHtml(side.html ?? '')}"></iframe></div>
<div class="label">Text part</div>
<div class="textpart">${marked.text || '<span class="muted">(empty)</span>'}</div>
</div>`
}

function emailCard(item) {
  const { before, after } = item
  const subject = marks(before, after, 'subject')
  const text = marks(before, after, 'text')
  const notes = []
  if (before && after && !before.error && !after.error) {
    const htmlChanged = before.html !== after.html
    const textChanged = before.text !== after.text
    if (htmlChanged && !textChanged) notes.push('The HTML part changed; the text part did not.')
    if (textChanged && !htmlChanged) notes.push('The text part changed; the HTML part did not.')
    if (!htmlChanged && !textChanged && before.subject !== after.subject) notes.push('Only the subject changed.')
  }
  const cols = `<div class="cols"><div><div class="colhead">Before</div>${emailSide(before, { subject: subject.before, text: text.before }, 'Not sent before')}</div>
<div><div class="colhead">After</div>${emailSide(after, { subject: subject.after, text: text.after }, 'No longer sent')}</div></div>`
  const src = before && after && !before.error && !after.error ? sourceDiff(before.html, after.html) : ''
  return notes.map((n) => `<p class="info">${escapeHtml(n)}</p>`).join('') + cols + src
}

function screenCard(item, shots) {
  const viewports = [...new Set([...Object.keys(item.before?.shots ?? {}), ...Object.keys(item.after?.shots ?? {})])]
  const order = (v) => (v === 'desktop' ? 0 : v === 'mobile' ? 1 : 2)
  viewports.sort((a, b) => order(a) - order(b) || a.localeCompare(b))
  const errors = `${errorBox(item.before)}${errorBox(item.after)}`
  if (!viewports.length) return errors || '<p class="info">No screenshot on either side.</p>'
  const both = item.before && item.after
  const img = (side, v, cls, missing) => {
    if (!side) return placeholder(missing)
    const shot = side.shots?.[v] ? shots.get(side.shots[v]) : null
    if (!shot) return placeholder(side.error ? 'Not rendered' : `No ${v} screenshot`)
    return `<div class="card shot"><a href="${escapeHtml(shot.url)}" target="_blank" rel="noopener" title="Open full size"><img class="${cls}" src="${escapeHtml(shot.url)}" alt="${escapeHtml(`${cls} ${v}`)}"></a></div>`
  }
  const tabs = viewports.length > 1 || both
    ? `<div class="tabs">${viewports.map((v, i) => `<button class="tab${i ? '' : ' on'}" data-vp="${escapeHtml(v)}">${escapeHtml(v)}</button>`).join('')}${
      both ? '<span class="sepr"></span><button class="mode on" data-mode="side">Side by side</button><button class="mode" data-mode="overlay">Diff overlay</button>' : ''}</div>`
    : ''
  const panes = viewports.map((v, i) => `<div class="vp${i ? '' : ' on'}" data-vp="${escapeHtml(v)}">
<div class="cols side"><div><div class="colhead">Before</div>${img(item.before, v, 'before', 'Not there before')}</div><div><div class="colhead">After</div>${img(item.after, v, 'after', 'No longer there')}</div></div>
${both ? '<div class="overlay"><p class="info ovnote">Comparing…</p><div class="card shot"><canvas></canvas></div></div><p class="info bandnote"></p>' : ''}
</div>`).join('')
  return errors + tabs + panes
}

function textCard(item) {
  const { before, after } = item
  const m = marks(before, after, 'text')
  const side = (s, html, missing) => {
    if (!s) return placeholder(missing)
    if (s.error) return `<div class="card">${errorBox(s)}</div>`
    return `<div class="card doc">${foldLines(html)}</div>`
  }
  return `<div class="cols text"><div><div class="colhead">Before</div>${side(before, m.before, 'Did not exist before')}</div><div><div class="colhead">After</div>${side(after, m.after, 'Removed')}</div></div>`
}

function card(item, shots) {
  if (item.kind === 'email') return emailCard(item)
  if (item.kind === 'screen') return screenCard(item, shots)
  if (item.kind === 'text') return textCard(item)
  return `<div class="card note">${escapeHtml(item.note ?? '')}</div>`
}

/** Sorted in sidebar order: group, then what needs a look first, then title. */
export function sortItems(items) {
  const g = (x) => (GROUPS.indexOf(x) < 0 ? GROUPS.length : GROUPS.indexOf(x))
  return [...items].sort((a, b) => g(a.group) - g(b.group) || (RANK[a.status] ?? 9) - (RANK[b.status] ?? 9) || String(a.title).localeCompare(String(b.title)))
}

/** Writes <out>/index.html (and <out>/shots/) and returns the path of index.html. */
export function buildPage({ items, out, branch = '', base = '', generatedAt = new Date().toISOString() }) {
  mkdirSync(join(out, 'shots'), { recursive: true })
  const sorted = sortItems(items)
  const shots = new Map()
  for (const item of sorted) {
    if (item.kind !== 'screen') continue
    for (const side of [item.before, item.after]) for (const p of Object.values(side?.shots ?? {})) placeShot(p, out, shots)
  }
  const counts = {}
  const meta = []
  const nav = []
  const sections = []
  let group = null
  const seen = new Map()
  for (let item of sorted) {
    // Ids must be unique on the page; a collector that repeats one gets a suffix.
    const n = (seen.get(String(item.id)) ?? 0) + 1
    seen.set(String(item.id), n)
    if (n > 1) item = { ...item, id: `${item.id}#${n}` }
    counts[item.status] = (counts[item.status] ?? 0) + 1
    const id = String(item.id)
    const hash = contentHash(item, shots)
    meta.push({ id, hash, group: item.group, same: item.status === 'same' })
    if (item.group !== group) {
      if (group !== null) nav.push('</div>')
      group = item.group
      const same = sorted.filter((i) => i.group === group && i.status === 'same').length
      nav.push(`<div class="grp" data-group="${escapeHtml(group)}"><h2>${escapeHtml(group)}</h2>`)
      if (same) nav.push(`<button class="unfold" data-n="${same}">Show ${same} unchanged</button>`)
    }
    nav.push(`<a href="#${escapeHtml(encodeURIComponent(id))}" data-id="${escapeHtml(id)}" class="${item.status === 'same' ? 'same' : ''}" title="${escapeHtml(item.title)}"><span class="dot ${escapeHtml(item.status)}"></span><span class="t">${escapeHtml(item.title)}</span><span class="tick">✓</span></a>`)
    const note = item.kind !== 'note' && item.note ? `<div class="itemnote">${escapeHtml(item.note)}</div>` : ''
    sections.push(`<section class="item" data-id="${escapeHtml(id)}" data-kind="${escapeHtml(item.kind)}">
<div class="head"><h2>${escapeHtml(item.title)}</h2><span class="badge ${escapeHtml(item.status)}">${escapeHtml(LABEL[item.status] ?? item.status)}</span></div>
${item.detail ? `<div class="detail">${escapeHtml(item.detail)}</div>` : ''}
${card(item, shots)}${note}</section>`)
  }
  if (group !== null) nav.push('</div>')
  const summary = Object.keys(RANK).filter((s) => counts[s]).map((s) => `<span class="cnt"><span class="dot ${s}"></span>${counts[s]} ${LABEL[s]}</span>`).join('')
  const values = {
    TITLE: escapeHtml(`Review: ${branch}`),
    BRANCH: escapeHtml(branch),
    BASE: escapeHtml(String(base).slice(0, 7)),
    GENERATED: escapeHtml(generatedAt),
    COUNTS: summary,
    NAV: nav.join(''),
    ITEMS: sections.join('\n') || '<p class="info">Nothing differs from the base.</p>',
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
html, body { height:100%; }
body { margin:0; font:15px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color:var(--fg); background:var(--bg);
  display:grid; grid-template-columns:290px minmax(0,1fr); }
aside { background:var(--panel); border-right:1px solid var(--line); overflow:auto; height:100vh; position:sticky; top:0; padding:14px 0 24px; }
aside h1 { font-size:15px; margin:0 16px 2px; overflow-wrap:anywhere; }
aside .sub { font-size:12px; color:var(--muted); margin:0 16px 8px; }
.counts { display:flex; flex-wrap:wrap; gap:4px 10px; margin:0 16px 8px; font-size:12px; color:var(--muted); }
.cnt { display:inline-flex; gap:4px; align-items:center; }
.progress { margin:0 16px 4px; font-size:12px; color:var(--muted); }
.legend { margin:0 16px 8px; font-size:12px; color:var(--muted); }
aside h2 { font-size:11px; text-transform:uppercase; letter-spacing:.07em; color:var(--muted); margin:16px 16px 4px; }
aside a { display:flex; gap:8px; align-items:center; padding:4px 16px; color:var(--fg); text-decoration:none; font-size:14px; border-left:3px solid transparent; }
aside a:hover { background:#f0f3f6; }
aside a.active { background:#e7f0fb; border-left-color:var(--accent); }
aside a.same { display:none; }
.grp.open a.same { display:flex; color:var(--muted); }
aside a .t { flex:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
aside a .tick { color:var(--new); font-weight:700; visibility:hidden; }
aside a.done .tick { visibility:visible; }
aside a.done .t { color:var(--muted); }
button.unfold { margin:0 16px 4px; font:inherit; font-size:12px; color:var(--accent); background:none; border:0; padding:0; cursor:pointer; }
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
.frame { height:560px; resize:vertical; overflow:hidden; border:1px solid var(--line); border-radius:4px; background:#fff; }
.frame iframe { width:100%; height:100%; border:0; display:block; }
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
details.skip { margin:2px 0; }
details.skip summary { cursor:pointer; color:var(--muted); font-size:12px; font-style:italic; list-style:none; border-top:1px dashed var(--line); border-bottom:1px dashed var(--line); padding:1px 0; }
details.skip summary::-webkit-details-marker { display:none; }
details.skip[open] summary { margin-bottom:2px; }
.itemnote { background:#fff8e1; border:1px solid #f0d98a; border-radius:6px; padding:8px 12px; font-size:13px; white-space:pre-wrap; overflow-wrap:anywhere; margin-top:8px; }
.tabs { display:flex; gap:6px; flex-wrap:wrap; align-items:center; margin-bottom:10px; }
.tabs button { font:inherit; font-size:13px; padding:3px 12px; border-radius:14px; border:1px solid var(--line); background:var(--panel); cursor:pointer; color:var(--fg); }
.tabs button.on { background:var(--fg); color:#fff; border-color:var(--fg); }
.tabs .sepr { width:1px; height:20px; background:var(--line); margin:0 4px; }
.vp { display:none; } .vp.on { display:block; }
.vp .overlay { display:none; } .vp.ov .overlay { display:block; } .vp.ov .side, .vp.ov .bandnote { display:none; }
.shot { padding:0; overflow:hidden; }
.shot a { display:block; position:relative; }
.shot img, .shot canvas { display:block; max-width:100%; height:auto; margin:0 auto; }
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
  .bar .where { order:5; width:100%; margin:0; }
  #layout { display:none; }
}
</style></head><body>
<aside>
<h1>{{BRANCH}}</h1>
<p class="sub">Before: base {{BASE}} · After: this checkout<br>Built {{GENERATED}}</p>
<div class="counts">{{COUNTS}}</div>
<p class="progress"><span id="done">0</span> of <span id="total">0</span> reviewed</p>
<p class="legend"><ins>added</ins> <del>removed</del> · <kbd>j</kbd> <kbd>k</kbd> move · <kbd>r</kbd> reviewed</p>
{{NAV}}
</aside>
<main>
<div class="bar"><button id="menu" aria-label="Items">☰ Items</button><span class="where" id="where"></span>
<button id="layout" title="Side by side or stacked">Stack</button>
<button id="prev">← Prev</button><button id="mark" class="primary">Mark reviewed</button><button id="next">Next →</button></div>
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
  document.getElementById('done').textContent = meta.filter(m => isDone(m.id)).length;
  document.getElementById('total').textContent = meta.length;
  const b = document.getElementById('mark');
  const d = current && isDone(current);
  b.textContent = d ? 'Reviewed ✓' : 'Mark reviewed';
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
async function pixels(img) {
  if (!img.complete || !img.naturalWidth) await img.decode();
  const c = document.createElement('canvas');
  c.width = img.naturalWidth; c.height = img.naturalHeight;
  const x = c.getContext('2d', { willReadFrequently: true });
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
  let changed = 0;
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
    // Margin: green where the after side changed, red where only the before side has the row.
    const c = !rowChanged ? [240, 242, 245] : onlyA ? [209, 36, 47] : onlyB ? [31, 157, 85] : [212, 138, 0];
    for (let x = 0; x < M - 2; x++) { const k = (y * W + x) * 4; o[k] = c[0]; o[k + 1] = c[1]; o[k + 2] = c[2]; o[k + 3] = 255; }
  }
  ctx.putImageData(out, 0, 0);
  return { changed, total: w * h };
}
const done = new WeakSet();
async function preparePane(vp) {
  if (done.has(vp)) return;
  done.add(vp);
  const a = vp.querySelector('img.before'), b = vp.querySelector('img.after');
  const note = vp.querySelector('.ovnote'), bnote = vp.querySelector('.bandnote');
  if (!a || !b) { if (note) note.textContent = 'Only one side has this screenshot.'; return; }
  let pa, pb;
  try { [pa, pb] = await Promise.all([pixels(a), pixels(b)]); }
  catch (e) {
    const msg = 'Could not compare the screenshots (' + e.message + '). Serve the page (--serve) rather than opening it as a file.';
    if (note) note.textContent = msg; if (bnote) bnote.textContent = msg; return;
  }
  const [gone, added] = unmatched(runs(rowHashes(pa)), runs(rowHashes(pb)));
  const nb = bands(a, gone, 'del') + bands(b, added, 'ins');
  if (bnote) bnote.textContent = nb ? 'Margin bands: red on the left is gone or changed, green on the right is new or changed (rows that only moved are not marked). Click a screenshot to open it full size.' : 'Every row of the after screenshot is found in the before one.';
  const r = overlay(pa, pb, vp.querySelector('.overlay canvas'));
  note.textContent = r.changed
    ? r.changed.toLocaleString() + ' px changed (' + (r.changed / r.total * 100).toFixed(2) + '%)' + (pa.w !== pb.w || pa.h !== pb.h ? ' · sizes ' + pa.w + '×' + pa.h + ' → ' + pb.w + '×' + pb.h : '') + '. Magenta pixels differ; the margin marks changed rows.'
    : 'Pixel-identical.';
}
function prepare(section) {
  if (!section || section.dataset.kind !== 'screen') return;
  const vp = section.querySelector('.vp.on');
  if (vp) preparePane(vp);
}
document.querySelectorAll('section.item[data-kind=screen]').forEach(s => {
  s.querySelectorAll('.tab').forEach(t => t.onclick = () => {
    s.querySelectorAll('.tab').forEach(x => x.classList.toggle('on', x === t));
    s.querySelectorAll('.vp').forEach(v => v.classList.toggle('on', v.dataset.vp === t.dataset.vp));
    prepare(s);
  });
  s.querySelectorAll('.mode').forEach(t => t.onclick = () => {
    s.querySelectorAll('.mode').forEach(x => x.classList.toggle('on', x === t));
    s.querySelectorAll('.vp').forEach(v => v.classList.toggle('ov', t.dataset.mode === 'overlay'));
    prepare(s);
  });
});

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
function setLayout(stacked) { document.body.classList.toggle('stacked', stacked); layout.textContent = stacked ? 'Side by side' : 'Stack'; try { localStorage.setItem(KEY + ':stacked', stacked ? '1' : ''); } catch {} }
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
