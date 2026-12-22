// The share image of an event's gift voucher page (/events/<slug>/voucher): the voucher's own artwork
// (public/voucher/bg-<occasion>.png, scripts/render-voucher-art.js) with „PODARUJ START” and the event.
//   link   1200×630, the Open Graph image (api/event-og.js, &v=voucher): the stub panel on the left
//          with the texts, the occasion's scene (Leszy and its overlay) on the right;
//   square 1080×1080, for a social media post: the scene filling the square, the texts in its empty
//          top, a band in the stub's colour at the bottom.
// The occasion follows the calendar (voucherOgOccasion): Christmas in December, Valentine's Day in
// early February, the plain gift otherwise. Drawn with sharp like generate-event-og.js; api/event-og.js
// points fontconfig at og-fonts/ first.
import sharp from 'sharp'
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { escapeXml, formatPolishDate, truncate } from './generate-event-og.js'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

// The art is 1190×839 with the stub from x 845 (mockup 568 of 800); the scene is what lies left of it.
const ART_W = 1190
const ART_H = 839
const SCENE_W = 845

// Per occasion: the panel (the voucher's stub colour, opaque), its text colours and the accent.
const LOOKS = {
  swieta: { panel: '#b8102b', fg: '#ffffff', accent: '#ffd76a', muted: '#ffe3e3', border: '#ffffff', kicker: 'WESOŁYCH ŚWIĄT!' },
  prezent: { panel: '#141b12', fg: '#E4E6D6', accent: '#C2DB55', muted: '#b8bdaa', border: '#E4E6D6', kicker: 'VOUCHER W PREZENCIE' },
  urodziny: { panel: '#ffd23f', fg: '#2b1d3a', accent: '#c8283f', muted: '#4a3a5c', border: '#2b1d3a', kicker: 'WSZYSTKIEGO NAJLEPSZEGO!' },
  walentynki: { panel: '#b0154f', fg: '#ffffff', accent: '#ffd1de', muted: '#ffe3ea', border: '#ffffff', kicker: 'DLA CIEBIE, Z MIŁOŚCIĄ' },
}

/** The occasion of the share image on `now` (Warsaw): 1–26 December Christmas, 1–14 February Valentine's. */
export function voucherOgOccasion(now = new Date()) {
  const [m, d] = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Warsaw', month: 'numeric', day: 'numeric' })
    .formatToParts(now).filter((p) => p.type !== 'literal').map((p) => Number(p.value))
  if (m === 12 && d <= 26) return 'swieta'
  if (m === 2 && d <= 14) return 'walentynki'
  return 'prezent'
}

/** `text` in lines of at most `max` characters, at most `lines` of them, the last one cut with „…”. */
function wrap(text, max, lines) {
  const out = []
  let cur = ''
  for (const w of String(text).split(/\s+/).filter(Boolean)) {
    const next = cur ? `${cur} ${w}` : w
    if (next.length <= max || !cur) { cur = next; continue }
    out.push(cur)
    cur = w
  }
  if (cur) out.push(cur)
  if (out.length <= lines) return out.map((l) => truncate(l, max))
  const kept = out.slice(0, lines)
  kept[lines - 1] = truncate(`${kept[lines - 1]} ${out[lines]}`, max)
  if (!kept[lines - 1].endsWith('…')) kept[lines - 1] = `${kept[lines - 1].slice(0, max - 1)}…`
  return kept
}

const text = (x, y, size, fill, body, { font = 'Barlow Condensed', weight = 800, anchor = 'start', spacing = 0 } = {}) =>
  `<text x="${x}" y="${y}" font-family="'${font}', Arial, sans-serif" font-weight="${weight}" font-size="${size}"`
  + ` letter-spacing="${spacing}" text-anchor="${anchor}" fill="${fill}">${escapeXml(body)}</text>`

async function scene(occasion, width, height) {
  const art = readFileSync(resolve(ROOT, `public/voucher/bg-${occasion}.png`))
  return sharp(art).extract({ left: 0, top: 0, width: SCENE_W, height: ART_H })
    .resize(width, height, { fit: 'cover', position: 'centre' }).png().toBuffer()
}

/**
 * @param {{ name: string, date?: string, location?: string }} event
 * @param {{ occasion?: string, format?: 'link'|'square', footer?: string }} [opts]
 * @returns {Promise<Buffer>} PNG
 */
export async function renderGiftVoucherOg(event, { occasion = 'prezent', format = 'link', footer = 'leszy.run' } = {}) {
  const look = LOOKS[occasion] ?? LOOKS.prezent
  const art = LOOKS[occasion] ? occasion : 'prezent'
  const name = truncate(String(event.name || 'Wydarzenie').toUpperCase(), 60)
  const facts = [formatPolishDate(event.date), String(event.location || '').toUpperCase()].filter(Boolean).join('  ·  ')

  if (format === 'square') {
    const W = 1080
    const H = 1080
    const BAND = 150
    const bg = await scene(art, W, H)
    const nameLines = wrap(name, 22, 2)
    const parts = [
      text(W / 2, 112, 34, look.accent, look.kicker, { font: 'Rajdhani', weight: 600, anchor: 'middle', spacing: 8 }),
      text(W / 2, 236, 128, look.accent, 'PODARUJ START', { anchor: 'middle', spacing: 2 }),
      ...nameLines.map((l, i) => text(W / 2, 318 + i * 64, 60, '#ffffff', l, { weight: 700, anchor: 'middle', spacing: 1 })),
    ]
    const svg = `<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">
      <defs><linearGradient id="fade" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#000" stop-opacity="0.35"/><stop offset="1" stop-color="#000" stop-opacity="0"/>
      </linearGradient></defs>
      ${art === 'swieta' || art === 'prezent' ? '' : `<rect width="${W}" height="440" fill="url(#fade)"/>`}
      ${parts.join('\n')}
      <rect x="0" y="${H - BAND}" width="${W}" height="${BAND}" fill="${look.panel}"/>
      <line x1="0" y1="${H - BAND}" x2="${W}" y2="${H - BAND}" stroke="${look.border}" stroke-opacity="0.5" stroke-width="3" stroke-dasharray="9 9"/>
      ${facts ? text(W / 2, H - BAND + 62, 40, look.fg, facts, { weight: 700, anchor: 'middle', spacing: 3 }) : ''}
      ${text(W / 2, H - BAND + 112, 30, look.accent, footer, { font: 'Rajdhani', weight: 600, anchor: 'middle', spacing: 2 })}
    </svg>`
    return sharp(bg).composite([{ input: Buffer.from(svg) }]).png().toBuffer()
  }

  const W = 1200
  const H = 630
  const PANEL = 566
  const bg = await scene(art, W - PANEL, H)
  const nameLines = wrap(name, 24, 2)
  const x = 56
  // The block centred in the panel above the footer: kicker, „PODARUJ START”, the name, the facts.
  const blockH = 30 + 92 + nameLines.length * 58 + (facts ? 48 : 0)
  let y = Math.round((H - 90 - blockH) / 2) + 30
  const parts = [text(x, y, 26, look.fg, look.kicker, { font: 'Rajdhani', weight: 600, spacing: 6 })]
  y += 92
  // Barlow Condensed ExtraBold at 78 px: „PODARUJ START” is about 465 px, inside the 566 px panel.
  parts.push(text(x, y, 78, look.accent, 'PODARUJ START', { spacing: 1 }))
  y += 66
  for (const l of nameLines) { parts.push(text(x, y, 52, look.fg, l, { weight: 700, spacing: 1 })); y += 58 }
  if (facts) { y += 4; parts.push(text(x, y, 28, look.muted, truncate(facts, 40), { weight: 700, spacing: 2 })) }
  const svg = `<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">
    <rect width="${PANEL}" height="${H}" fill="${look.panel}"/>
    ${parts.join('\n')}
    ${text(x, H - 52, 24, look.fg, footer, { font: 'Rajdhani', weight: 600, spacing: 2 })}
    <line x1="${PANEL - 1.5}" y1="0" x2="${PANEL - 1.5}" y2="${H}" stroke="${look.border}" stroke-opacity="0.5" stroke-width="3" stroke-dasharray="9 9"/>
  </svg>`
  return sharp({ create: { width: W, height: H, channels: 4, background: look.panel } })
    .composite([{ input: bg, left: PANEL, top: 0 }, { input: Buffer.from(svg), left: 0, top: 0 }])
    .png().toBuffer()
}
