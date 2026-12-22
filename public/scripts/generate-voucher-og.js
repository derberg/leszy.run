// The share image of an event's gift voucher page (/events/<slug>/voucher): the voucher's scene (the
// occasion's background, the Leszy logo with „LESZY.RUN” and the occasion's overlay, drawn by
// scripts/voucherScene.js) with „PODARUJ START” and the event. Everything is centred, whatever the name:
//   link   1200×630, the Open Graph image (api/event-og.js, &v=voucher): the stub panel on the left
//          with the texts centred in it, the scene centred on the right;
//   square 1080×1080, for a social media post: the texts and the scene as one block centred above a
//          band in the stub's colour at the bottom.
// The occasion follows the calendar (voucherOgOccasion): Christmas in December, Valentine's Day in
// early February, the plain gift otherwise. Drawn with sharp like generate-event-og.js; api/event-og.js
// points fontconfig at og-fonts/ first.
import sharp from 'sharp'
import { escapeXml, formatPolishDate, truncate } from './generate-event-og.js'

import { OCCASIONS } from './voucherArtLayers.js'
import { frameFor, renderScene } from './voucherScene.js'
import { OCCASION_STYLES } from '../src/lib/giftVoucherArt.js'

export { voucherOgOccasion } from '../src/lib/eventShareMeta.js'

// Per occasion: the panel (the voucher's stub colour, opaque), its text colours and the accent.
const LOOKS = {
  swieta: { panel: '#b8102b', fg: '#ffffff', accent: '#ffd76a', muted: '#ffe3e3', border: '#ffffff', kicker: 'WESOŁYCH ŚWIĄT!' },
  prezent: { panel: '#141b12', fg: '#E4E6D6', accent: '#C2DB55', muted: '#b8bdaa', border: '#E4E6D6', kicker: 'VOUCHER W PREZENCIE' },
  urodziny: { panel: '#ffd23f', fg: '#2b1d3a', accent: '#c8283f', muted: '#4a3a5c', border: '#2b1d3a', kicker: 'WSZYSTKIEGO NAJLEPSZEGO!' },
  walentynki: { panel: '#b0154f', fg: '#ffffff', accent: '#ffd1de', muted: '#ffe3ea', border: '#ffffff', kicker: 'DLA CIEBIE, Z MIŁOŚCIĄ' },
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

// The size that fits the longest of `lines` into `width` px, at most `size`. A glyph is about `k` of
// the font size wide (0.44 in Barlow Condensed upper case and in Rajdhani), M and W about 0.64 and
// I, J, 1, dots and spaces about 0.24, plus `spacing` px each.
const em = (ch, k) => (/[MWmw]/.test(ch) ? 0.64 : /[IJ1il.,·:'\s]/.test(ch) ? 0.24 : k)
const fitSize = (lines, size, width, { k = 0.44, spacing = 0 } = {}) => Math.min(size, ...lines.map((l) => {
  const n = Math.max(1, l.length)
  const ems = [...l].reduce((sum, ch) => sum + em(ch, k), 0) || k
  return Math.floor((width - spacing * n) / ems)
}))

// The footer address, or the bare domain when the address would need a font under 18 px (a long slug).
const fit = (footer, size, width) => (fitSize([footer], size, width, { spacing: 2 }) >= 18 ? footer : footer.split('/')[0])

const text = (x, y, size, fill, body, { font = 'Barlow Condensed', weight = 800, anchor = 'start', spacing = 0 } = {}) =>
  `<text x="${x}" y="${y}" font-family="'${font}', Arial, sans-serif" font-weight="${weight}" font-size="${size}"`
  + ` letter-spacing="${spacing}" text-anchor="${anchor}" fill="${fill}">${escapeXml(body)}</text>`

/** The scene as a PNG of width×height with its content centred in `area` (default: all of it). */
async function scene(occasion, width, height, area = { x: 0, y: 0, w: width, h: height }, fill = 0.86) {
  const frame = frameFor(occasion, area, { logo: 'named', fill })
  return (await renderScene(occasion, width, height, frame, { logo: 'named' })).png().toBuffer()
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
    const M = 56
    const GAP = 40
    // On the scene's own background: the voucher's colours (OCCASION_STYLES), not the stub's.
    const fg = OCCASIONS[art].fg
    const title = OCCASION_STYLES[art].title
    const nameLines = wrap(name, 22, 2)
    // The text block: kicker, „PODARUJ START”, the name; the scene below it; both centred together.
    const textH = 238 + (nameLines.length - 1) * 64
    const sceneH = H - BAND - 2 * M - textH - GAP
    const top = M
    const bg = await scene(art, W, H, { x: 0, y: top + textH + GAP, w: W, h: sceneH }, 1)
    const parts = [
      text(W / 2, top + 28, 34, fg, look.kicker, { font: 'Rajdhani', weight: 600, anchor: 'middle', spacing: 8 }),
      text(W / 2, top + 152, 128, title, 'PODARUJ START', { anchor: 'middle', spacing: 2 }),
      ...nameLines.map((l, i) => text(W / 2, top + 234 + i * 64, fitSize(nameLines, 60, W - 2 * M, { spacing: 1 }), fg, l, { weight: 700, anchor: 'middle', spacing: 1 })),
    ]
    const svg = `<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">
      ${parts.join('\n')}
      <rect x="0" y="${H - BAND}" width="${W}" height="${BAND}" fill="${look.panel}"/>
      <line x1="0" y1="${H - BAND}" x2="${W}" y2="${H - BAND}" stroke="${look.border}" stroke-opacity="0.5" stroke-width="3" stroke-dasharray="9 9"/>
      ${facts ? text(W / 2, H - BAND + 62, fitSize([facts], 40, W - 2 * M, { spacing: 3 }), look.fg, facts, { weight: 700, anchor: 'middle', spacing: 3 }) : ''}
      ${text(W / 2, H - BAND + (facts ? 112 : 88), fitSize([fit(footer, 30, W - 2 * M)], 30, W - 2 * M, { spacing: 2 }), look.accent, fit(footer, 30, W - 2 * M), { font: 'Rajdhani', weight: 600, anchor: 'middle', spacing: 2 })}
    </svg>`
    return sharp(bg).composite([{ input: Buffer.from(svg) }]).png().toBuffer()
  }

  const W = 1200
  const H = 630
  const PANEL = 566
  const FOOTER = 72
  const bg = await scene(art, W - PANEL, H)
  const nameLines = wrap(name, 24, 2)
  const cx = PANEL / 2
  // The block centred in the panel above the footer: kicker, „PODARUJ START”, the name, the facts.
  // Heights from the first baseline's top (the kicker's cap height, 20 px) to the last baseline.
  const blockH = 20 + 92 + 66 + (nameLines.length - 1) * 58 + (facts ? 52 : 0)
  let y = Math.round((H - FOOTER - blockH) / 2) + 20
  const parts = [text(cx, y, 26, look.fg, look.kicker, { font: 'Rajdhani', weight: 600, spacing: 6, anchor: 'middle' })]
  y += 92
  // Barlow Condensed ExtraBold at 78 px: „PODARUJ START” is about 465 px, inside the 566 px panel.
  parts.push(text(cx, y, 78, look.accent, 'PODARUJ START', { spacing: 1, anchor: 'middle' }))
  y += 66
  const nameSize = fitSize(nameLines, 52, PANEL - 72, { spacing: 1 })
  nameLines.forEach((l, i) => { if (i) y += 58; parts.push(text(cx, y, nameSize, look.fg, l, { weight: 700, spacing: 1, anchor: 'middle' })) })
  if (facts) { y += 52; const f = truncate(facts, 40); parts.push(text(cx, y, fitSize([f], 28, PANEL - 72, { spacing: 2 }), look.muted, f, { weight: 700, spacing: 2, anchor: 'middle' })) }
  const svg = `<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">
    <rect width="${PANEL}" height="${H}" fill="${look.panel}"/>
    ${parts.join('\n')}
    ${text(cx, H - 40, fitSize([fit(footer, 24, PANEL - 48)], 24, PANEL - 48, { spacing: 2 }), look.fg, fit(footer, 24, PANEL - 48), { font: 'Rajdhani', weight: 600, spacing: 2, anchor: 'middle' })}
    <line x1="${PANEL - 1.5}" y1="0" x2="${PANEL - 1.5}" y2="${H}" stroke="${look.border}" stroke-opacity="0.5" stroke-width="3" stroke-dasharray="9 9"/>
  </svg>`
  return sharp({ create: { width: W, height: H, channels: 4, background: look.panel } })
    .composite([{ input: bg, left: PANEL, top: 0 }, { input: Buffer.from(svg), left: 0, top: 0 }])
    .png().toBuffer()
}
