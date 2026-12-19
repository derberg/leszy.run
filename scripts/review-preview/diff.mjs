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
