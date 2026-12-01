// Renders an organizer's plain-text message as an HTML e-mail (plan: organizer message HTML).
// Pure ESM with no runtime APIs: it runs unchanged in Deno, node:test and the browser.
// The club never supplies HTML: every typed character is escaped, and the only tags
// are the ones built here. Inline styles and tables only (Gmail, Outlook, Apple Mail).
import { escapeHtml } from './emails.js'

export const MESSAGE_IMAGES_MAX = 5
export const IMAGE_NAME_MAX = 80
const IMAGE_MAX_WIDTH = 560

// Same rule as public/src/lib/linkify.js: bare http(s) addresses, trailing punctuation dropped.
const URL_RE = /https?:\/\/[^\s<>"']+/gi
const TRAILING = /[.,;:!?)\]}]+$/
// Greedy capture, trimmed after: a lazy `\s*(.+?)\s*` backtracks cubically on a long run of spaces.
const MARKER_RE = /^\[obraz:(.*)\]$/
const IMAGE_EXT_MAX = 10

export const imageMarker = (name) => `[obraz: ${name}]`

const markerName = (line) => MARKER_RE.exec(line.trim())?.[1].trim() || null
const normalise = (s) => String(s ?? '').replace(/\r\n?/g, '\n')

/** Names of every marker line of the body, in order (a marker inside a sentence is not one). */
export function markerNames(body) {
  return normalise(body).split('\n').map(markerName).filter((n) => n !== null)
}

/** A file name safe to use inside a marker: no brackets or control characters, unique among `taken`. */
export function cleanImageName(fileName, taken) {
  // eslint-disable-next-line no-control-regex
  const cleaned = String(fileName ?? '').replace(/[[\]\u0000-\u001f\u007f\u2028\u2029]/g, '').trim().slice(0, IMAGE_NAME_MAX).trim() || 'obraz'
  const dot = cleaned.lastIndexOf('.')
  // A short extension only: a long one would push a de-duplicated name past IMAGE_NAME_MAX.
  const hasExt = dot > 0 && cleaned.length - dot <= IMAGE_EXT_MAX
  const base = hasExt ? cleaned.slice(0, dot) : cleaned
  const ext = hasExt ? cleaned.slice(dot) : ''
  let name = cleaned
  for (let n = 2; taken.includes(name); n++) {
    const suffix = `-${n}${ext}`
    name = base.slice(0, IMAGE_NAME_MAX - suffix.length) + suffix
  }
  return name
}

function linkify(text) {
  let out = ''
  let last = 0
  for (const m of text.matchAll(URL_RE)) {
    const href = m[0].replace(TRAILING, '')
    if (href.length <= 'https://'.length) continue
    out += escapeHtml(text.slice(last, m.index))
    out += `<a href="${escapeHtml(href)}" style="color:#2d5a27;text-decoration:underline">${escapeHtml(href)}</a>`
    last = m.index + href.length
  }
  return out + escapeHtml(text.slice(last))
}

const P_STYLE = 'margin:0 0 16px 0;font-size:16px;line-height:1.5;color:#1a1a1a'

function imageBlock(img) {
  const width = img.width > 0 ? Math.min(Math.round(img.width), IMAGE_MAX_WIDTH) : null
  const height = width && img.height > 0 && img.width > 0 ? Math.max(1, Math.round(img.height * width / img.width)) : null
  const attrs = `src="${escapeHtml(img.url)}" alt="${escapeHtml(img.name)}"${width ? ` width="${width}"` : ''}${height ? ` height="${height}"` : ''}`
  return `<img ${attrs} style="display:block;max-width:100%;height:auto;border:0;margin:0 0 16px 0">`
}

function bodyHtml(body, byName) {
  const blocks = []
  for (const para of normalise(body).split(/\n\s*\n/)) {
    let lines = []
    const flush = () => {
      if (lines.some((l) => l !== '')) blocks.push(`<p style="${P_STYLE}">${lines.map(linkify).join('<br>')}</p>`)
      lines = []
    }
    for (const line of para.split('\n')) {
      const img = byName.get(markerName(line))
      if (img) { flush(); blocks.push(imageBlock(img)) } else lines.push(line.trim() === '' ? '' : line)
    }
    flush()
  }
  return blocks.join('')
}

/**
 * @param {{ body: string, images?: { name: string, url: string, width?: number, height?: number }[], clubName: string, eventName: string }} p
 * @returns {{ html: string, text: string }}
 */
export function renderOrganizerMessage({ body, images = [], clubName, eventName }) {
  const byName = new Map(images.map((i) => [i.name, i]))
  const source = normalise(body)
  const club = escapeHtml(clubName)
  const html = `<!DOCTYPE html><html lang="pl"><body style="margin:0;padding:0;background:#f3f3ee">`
    + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f3f3ee"><tr><td align="center" style="padding:24px 12px">`
    + `<!--[if mso]><table role="presentation" width="600" align="center" cellpadding="0" cellspacing="0"><tr><td><![endif]-->`
    + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;table-layout:fixed;background:#ffffff;border-radius:6px;font-family:Arial,Helvetica,sans-serif">`
    + `<tr><td style="padding:20px 24px;border-bottom:1px solid #e5e5dc;font-size:18px;font-weight:bold;color:#1a1a1a">${club}</td></tr>`
    + `<tr><td style="padding:24px 24px 8px 24px">${bodyHtml(source, byName)}</td></tr>`
    + `<tr><td style="padding:16px 24px 24px 24px;border-top:1px solid #e5e5dc;font-size:12px;line-height:1.4;color:#6b6b60">`
    + `Wiadomość od ${club} dla uczestników: ${escapeHtml(eventName)}. Wysłano przez LESZY.RUN.</td></tr>`
    + `</table>`
    + `<!--[if mso]></td></tr></table><![endif]-->`
    + `</td></tr></table></body></html>`
  const text = source.split('\n').map((line) => byName.get(markerName(line))?.url ?? line).join('\n')
    + `\n\n—\n${clubName} · ${eventName}\nLESZY.RUN`
  return { html, text }
}
