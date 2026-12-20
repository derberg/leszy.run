// Word-level diff for the review page. Pure functions, no I/O.
//
// tokens() splits a text into words, whitespace runs and single punctuation, keeping a URL
// and a {placeholder} whole, so a mark never lands inside a link. diffTokens() aligns two
// token lists with Myers' algorithm; a pair too different to align cheaply falls back to a
// line-level diff, and a pair too different even for that is one deletion and one insertion.

const TOKEN = /https?:\/\/[^\s<>"'`]+|\{\{?[\w.$-]+\}?\}|\n|[^\S\n]+|[\p{L}\p{N}_]+|[^\s]/gu

/** Words, whitespace runs and single punctuation; a URL and a {placeholder} stay one token. */
export function tokens(text) {
  return String(text ?? '').match(TOKEN) ?? []
}

/** Lines, each keeping its trailing newline, so joining them gives the text back. */
function lines(text) {
  return String(text ?? '').match(/[^\n]*\n|[^\n]+$/g) ?? []
}

const MAX_TOKENS = 200_000
const MAX_EDITS = 3_000

/**
 * Myers' O(ND) shortest edit script over two arrays. Returns ops on elements, or null when
 * more than maxD edits would be needed (the caller then falls back to something coarser).
 */
function myers(a, b, maxD) {
  // A shared prefix and suffix cost nothing to find and shrink the search a lot.
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB-- }
  const head = a.slice(0, start).map((text) => ({ op: 'same', text }))
  const tail = a.slice(endA).map((text) => ({ op: 'same', text }))
  const x0 = a.slice(start, endA)
  const y0 = b.slice(start, endB)
  const n = x0.length
  const m = y0.length
  if (!n || !m) {
    return [...head, ...x0.map((text) => ({ op: 'del', text })), ...y0.map((text) => ({ op: 'ins', text })), ...tail]
  }
  const max = Math.min(n + m, maxD)
  const offset = max + 1
  const v = new Int32Array(2 * max + 3)
  const trace = []
  let found = -1
  outer: for (let d = 0; d <= max; d++) {
    trace.push(v.slice(offset - d - 1, offset + d + 2))
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1]) ? v[offset + k + 1] : v[offset + k - 1] + 1
      let y = x - k
      while (x < n && y < m && x0[x] === y0[y]) { x++; y++ }
      v[offset + k] = x
      if (x >= n && y >= m) { found = d; break outer }
    }
  }
  if (found < 0) return null
  // Walk back through the saved frontiers. trace[d] holds the frontier before step d, as a
  // window starting at k = -d - 1.
  const ops = []
  let x = n
  let y = m
  for (let d = found; d >= 0; d--) {
    const frame = trace[d]
    const at = (k) => frame[k + d + 1]
    const k = x - y
    if (d === 0) {
      while (x > 0 && y > 0) { ops.push({ op: 'same', text: x0[--x] }); y-- }
      break
    }
    const prevK = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1
    const prevX = at(prevK)
    const prevY = prevX - prevK
    while (x > prevX && y > prevY) { ops.push({ op: 'same', text: x0[--x] }); y-- }
    if (x === prevX) ops.push({ op: 'ins', text: y0[--y] })
    else ops.push({ op: 'del', text: x0[--x] })
  }
  ops.reverse()
  return [...head, ...ops, ...tail]
}

/** Neighbouring ops of one kind joined; inside a change, what went comes before what came. */
function coalesce(ops) {
  const out = []
  let dels = ''
  let ins = ''
  const flush = () => {
    if (dels) out.push({ op: 'del', text: dels })
    if (ins) out.push({ op: 'ins', text: ins })
    dels = ''
    ins = ''
  }
  for (const { op, text } of ops) {
    if (op === 'del') dels += text
    else if (op === 'ins') ins += text
    else {
      flush()
      const last = out[out.length - 1]
      if (last && last.op === 'same') last.text += text
      else out.push({ op: 'same', text })
    }
  }
  flush()
  return out
}

/** Ops turning a into b: [{ op: 'same'|'ins'|'del', text }]. Word-level, line-level when large. */
export function diffTokens(a, b) {
  a = String(a ?? '')
  b = String(b ?? '')
  if (a === b) return a ? [{ op: 'same', text: a }] : []
  const ta = tokens(a)
  const tb = tokens(b)
  let ops = ta.length + tb.length <= MAX_TOKENS ? myers(ta, tb, MAX_EDITS) : null
  if (!ops) ops = myers(lines(a), lines(b), MAX_EDITS)
  if (!ops) ops = [{ op: 'del', text: a }, { op: 'ins', text: b }]
  return coalesce(ops.filter((o) => o.text))
}

/** Text safe inside an element and inside a quoted attribute. */
export function escapeHtml(text) {
  return String(text ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

/**
 * A changed stretch wrapped in <ins>/<del>, one element per line so a mark never crosses a
 * line break (the page folds by line). A change that is only whitespace shows its spaces
 * as · and its line breaks as ↵, or nothing would show it.
 */
function wrap(tag, text) {
  const wsOnly = !/\S/.test(text)
  const parts = text.split('\n')
  return parts
    .map((part, i) => {
      const newline = i < parts.length - 1
      if (wsOnly) {
        const shown = part.replaceAll(' ', '·').replaceAll('\t', '→').replaceAll('\u00a0', '⍽') + (newline ? '↵' : '')
        return shown ? `<${tag} class="ws" title="whitespace changed here">${escapeHtml(shown)}</${tag}>` : ''
      }
      return part ? `<${tag}>${escapeHtml(part)}</${tag}>` : ''
    })
    .join('\n')
}

/** Both texts as HTML, escaped, with what the other side lacks marked <del> (before) / <ins> (after). */
export function markedHtml(before, after) {
  const left = []
  const right = []
  for (const { op, text } of diffTokens(before, after)) {
    if (op === 'same') {
      const safe = escapeHtml(text)
      left.push(safe)
      right.push(safe)
    } else if (op === 'del') left.push(wrap('del', text))
    else right.push(wrap('ins', text))
  }
  return { before: left.join(''), after: right.join('') }
}

/**
 * A unified diff of two texts by line, for HTML source: lines prefixed '  ', '- ' or '+ ',
 * unchanged stretches beyond `context` lines folded to '@@ N unchanged lines @@'.
 * Returns '' when the texts are equal.
 */
export function lineDiff(a, b, context = 3) {
  a = String(a ?? '')
  b = String(b ?? '')
  if (a === b) return ''
  const la = a.split('\n')
  const lb = b.split('\n')
  const ops = myers(la, lb, MAX_EDITS) ?? [...la.map((text) => ({ op: 'del', text })), ...lb.map((text) => ({ op: 'ins', text }))]
  const keep = new Uint8Array(ops.length)
  ops.forEach((o, i) => {
    if (o.op === 'same') return
    for (let j = Math.max(0, i - context); j <= Math.min(ops.length - 1, i + context); j++) keep[j] = 1
  })
  const out = []
  let skipped = 0
  const sign = { same: '  ', del: '- ', ins: '+ ' }
  ops.forEach((o, i) => {
    if (!keep[i]) { skipped++; return }
    if (skipped) { out.push(`@@ ${skipped} unchanged line${skipped === 1 ? '' : 's'} @@`); skipped = 0 }
    out.push(sign[o.op] + o.text)
  })
  if (skipped) out.push(`@@ ${skipped} unchanged line${skipped === 1 ? '' : 's'} @@`)
  return out.join('\n')
}

/**
 * Line alignment of two line arrays: [{ op: 'same'|'del'|'ins', text }], one op per line.
 * Too different to align: every line deleted, then every line inserted.
 */
export function lineOps(a, b) {
  return myers(a, b, MAX_EDITS) ?? [...a.map((text) => ({ op: 'del', text })), ...b.map((text) => ({ op: 'ins', text }))]
}

const squash = (s) => s.replace(/\s+/g, ' ').trim()
const clip = (s, n = 50) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

/**
 * What changed, in words: { count, examples: [{ before, after }] } from diffTokens ops.
 * A change is a stretch of deletions and insertions between unchanged text; one that only
 * moves whitespace is not counted. `before` or `after` is '' for a pure insertion or deletion.
 */
export function changeSummary(ops, max = 2) {
  const groups = []
  let cur = null
  for (const { op, text } of ops) {
    if (op === 'same') { cur = null; continue }
    if (!cur) groups.push((cur = { before: '', after: '' }))
    if (op === 'del') cur.before += text
    else cur.after += text
  }
  const real = groups.filter((g) => squash(g.before) !== squash(g.after) && /\S/.test(g.before + g.after))
  return { count: real.length, examples: real.slice(0, max).map((g) => ({ before: clip(squash(g.before)), after: clip(squash(g.after)) })) }
}

// ---- marks inside an e-mail's HTML
//
// The HTML is split into tags (opaque, never touched, attributes included), raw text
// (script, style, title, textarea: never marked) and text nodes. The visible words of all
// text nodes are diffed as one token list; each changed stretch inside one text node gets an
// <ins>/<del> with inline styles. A mark therefore never opens in one node and closes in
// another, and never lands inside a tag, an attribute or an entity.

const RAW_TEXT = new Set(['script', 'style', 'title', 'textarea', 'xmp', 'iframe', 'noembed', 'noframes', 'plaintext'])
const TAG = /<!--[\s\S]*?(?:-->|$)|<![^>]*>?|<\?[^>]*>?|<\/?[A-Za-z][^\s/>]*(?:[^>"']|"[^"]*"|'[^']*')*>/y
const HTML_TOKEN = /&(?:#\d+|#x[0-9a-f]+|[a-z][a-z0-9]*);|https?:\/\/[^\s<>"'`&]+|\s+|[\p{L}\p{N}_]+|[^\s&]|&/giu

/** The HTML as segments: { type: 'tag'|'raw'|'text', s }. Joined, they give the input back. */
export function htmlSegments(html) {
  html = String(html ?? '')
  const out = []
  let text = ''
  let i = 0
  const lower = html.toLowerCase()
  while (i < html.length) {
    const lt = html.indexOf('<', i)
    if (lt < 0) { text += html.slice(i); break }
    text += html.slice(i, lt)
    TAG.lastIndex = lt
    const m = TAG.exec(html)
    if (!m) { text += '<'; i = lt + 1; continue }
    if (text) { out.push({ type: 'text', s: text }); text = '' }
    out.push({ type: 'tag', s: m[0] })
    i = lt + m[0].length
    const name = /^<([A-Za-z][^\s/>]*)/.exec(m[0])?.[1]?.toLowerCase()
    if (name && RAW_TEXT.has(name) && !m[0].endsWith('/>')) {
      const close = lower.indexOf(`</${name}`, i)
      const end = close < 0 ? html.length : close
      if (end > i) out.push({ type: 'raw', s: html.slice(i, end) })
      i = end
    }
  }
  if (text) out.push({ type: 'text', s: text })
  return out
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" }
const decode = (s) => s.replace(/&(#\d+|#x[0-9a-f]+|[a-z]+\d*);/gi, (whole, e) => {
  if (ENTITIES[e.toLowerCase()] !== undefined) return ENTITIES[e.toLowerCase()]
  if (/^#x/i.test(e)) return String.fromCodePoint(parseInt(e.slice(2), 16))
  if (e[0] === '#') return String.fromCodePoint(Number(e.slice(1)))
  return whole
})

/** The words a reader sees in an e-mail's HTML, whitespace collapsed (for summaries). */
export function visibleText(html) {
  return squash(htmlSegments(html).filter((s) => s.type === 'text').map((s) => decode(s.s)).join(' '))
}

// A text node holding a stray '<' (malformed markup) is left unmarked: a mark next to it
// could be read as part of a tag.
const markable = (seg) => seg.type === 'text' && !seg.s.includes('<')

/**
 * What a token is compared by: its decoded text, and one space for anything a reader sees as
 * whitespace, so &nbsp;, &#160; and &#xA0; are the same token as a space.
 */
export function htmlKey(token) {
  const text = decode(token)
  return /^\s+$/.test(text) ? ' ' : text
}

function tokenize(segs) {
  const toks = []
  segs.forEach((seg, n) => {
    if (!markable(seg)) return
    seg.first = toks.length
    for (const t of seg.s.match(HTML_TOKEN) ?? []) toks.push({ seg: n, text: t, key: htmlKey(t) })
    seg.last = toks.length
  })
  return toks
}

const MARK_STYLE = {
  ins: 'background:#d1f4da!important;color:#0b5a1f!important;text-decoration:none!important;border-radius:2px',
  del: 'background:#ffdcd9!important;color:#8d1b13!important;text-decoration:line-through!important;border-radius:2px',
}

function renderMarked(segs, toks, changed, tag) {
  const open = `<${tag} style="${MARK_STYLE[tag]}">`
  const close = `</${tag}>`
  return segs.map((seg) => {
    if (!markable(seg) || seg.first === seg.last) return seg.s
    let out = ''
    let run = ''
    let pendingWs = ''
    for (let k = seg.first; k < seg.last; k++) {
      const t = toks[k]
      const ws = t.key === ' '
      if (changed[k] && !ws) {
        run += pendingWs + t.text
        pendingWs = ''
      } else if (ws && run) {
        pendingWs += t.text
      } else {
        if (run) { out += open + run + close + pendingWs; run = ''; pendingWs = '' }
        out += t.text
      }
    }
    if (run) out += open + run + close + pendingWs
    else out += pendingWs
    return out
  }).join('')
}

/**
 * Both e-mail HTMLs with what the other lacks marked inside the visible text:
 * { before, after, count } where count is the number of marked stretches (0: no visible
 * text changed). Too different to align: both returned unmarked, count null.
 */
export function markHtml(before, after) {
  const sb = htmlSegments(before)
  const sa = htmlSegments(after)
  const tb = tokenize(sb)
  const ta = tokenize(sa)
  const ops = myers(tb.map((t) => t.key), ta.map((t) => t.key), MAX_EDITS)
  if (!ops) return { before: String(before ?? ''), after: String(after ?? ''), count: null }
  const chB = new Uint8Array(tb.length)
  const chA = new Uint8Array(ta.length)
  let i = 0
  let j = 0
  let count = 0
  let inChange = false
  for (const o of ops) {
    const ws = o.text === ' '
    if (o.op === 'same') { i++; j++; if (!ws) inChange = false; continue }
    if (o.op === 'del') chB[i++] = 1
    else chA[j++] = 1
    if (!ws && !inChange) { count++; inChange = true }
  }
  return { before: renderMarked(sb, tb, chB, 'del'), after: renderMarked(sa, ta, chA, 'ins'), count }
}
