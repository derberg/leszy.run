import sharp from 'sharp'
import { readFileSync } from 'fs'
import { resolve, dirname } from 'path'
import { fileURLToPath } from 'url'
import { ownPart } from '../src/lib/resultShare.js'
import { escapeXml, formatPolishDate, truncate, PALETTE } from './generate-event-og.js'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const { BG, YELLOW, GREEN, TEXT_BRIGHT, TEXT_MUTED, BORDER } = PALETTE
const RED = '#B91C1C'

// The two canvases: the 1200x630 link preview, and a 1080x1920 Instagram story
// with the same blocks at 1.8 times the type size.
const FORMATS = {
  link: { W: 1200, H: 630, k: 1 },
  story: { W: 1080, H: 1920, k: 1.8 },
}

const DISPLAY = "font-family=\"'Barlow Condensed', Arial, sans-serif\" font-weight=\"800\""
const BODY = "font-family=\"'Rajdhani', Arial, sans-serif\""

/** A font size that keeps `text` inside `width`, Barlow Condensed averaging about half its size a character. */
function fitSize(text, width, max, min) {
  return Math.max(min, Math.min(max, Math.floor(width / (Math.max(text.length, 1) * 0.62))))
}

/** Rajdhani (the body face) is wider than Barlow Condensed: about 0.5 of its size a character plus the letter spacing. */
function fitBody(text, width, max, spacing) {
  const min = Math.round(max * 0.6)
  return Math.max(min, Math.min(max, Math.floor((width / Math.max(text.length, 1) - spacing) / 0.5)))
}

/**
 * The image of one runner's result: the link preview of
 * /events/<slug>/results?nr=<bib> and, as a story, the picture a runner saves
 * and posts. It shows what the public results page shows, nothing more.
 * @param {{ name, bib, categoryName, kind: 'individual'|'team', status: 'final'|'dnf'|'dsq'|'dns',
 *   position: number|null, time: string|null, teamName?: string, laps?: number }} line
 * @param {{ name: string, date: string, location?: string }} event
 * @param {{ format?: 'link'|'story', footer?: string }} [opts]
 * @returns {Promise<Buffer>}
 */
export async function renderResultOg(line, event, { format = 'link', footer = 'leszy.run' } = {}) {
  const { W, H, k } = FORMATS[format] || FORMATS.link
  const story = format === 'story'
  const cx = W / 2
  const textW = W - 120
  const logoSvg = readFileSync(resolve(ROOT, 'public/logo-z-napisem.svg'), 'utf-8')
  const LOGO = Math.round((story ? 100 : 84) * k)

  const parts = []
  let y = 0 // the bottom of what is drawn, relative to the top of the content

  // Event and date, under the logo.
  y += LOGO + 30 * k
  const eventName = truncate((event.name || '').toUpperCase(), 52)
  const eventSize = fitSize(eventName, textW - 2 * eventName.length, Math.round(32 * k), Math.round(10 * k))
  y += eventSize
  parts.push(`<text x="${cx}" y="${y}" ${DISPLAY} font-size="${eventSize}" letter-spacing="2" text-anchor="middle" fill="${TEXT_BRIGHT}">${escapeXml(eventName)}</text>`)
  const dateLine = truncate([formatPolishDate(event.date), (event.location || '').toUpperCase()].filter(Boolean).join('  ·  '), story ? 44 : 56)
  if (dateLine) {
    const size = fitBody(dateLine, textW - 140, Math.round(22 * k), 4)
    y += size + 8 * k
    parts.push(`<text x="${cx}" y="${y}" font-family="'Barlow Condensed', Arial, sans-serif" font-weight="700" font-size="${size}" letter-spacing="4" text-anchor="middle" fill="${YELLOW}">${escapeXml(dateLine)}</text>`)
  }

  // The hero: the place with the laps beside it, or the status.
  const final = line.status === 'final'
  const team = line.kind === 'team'
  const heroSize = Math.round((story ? 150 : 104) * k)
  y += (story ? 70 : 32) * k + heroSize * 0.8
  if (final) {
    const place = line.position != null ? `${line.position}.` : ''
    const laps = team && line.laps != null ? `${line.laps} okr.` : ''
    const lapSize = Math.round(heroSize * 0.36)
    parts.push(`<text x="${cx}" y="${y}" text-anchor="middle" ${DISPLAY} font-size="${heroSize}" fill="${YELLOW}">`
      + `${escapeXml(place)}${laps ? `<tspan font-size="${lapSize}" dx="${Math.round(22 * k)}" fill="${TEXT_BRIGHT}">${escapeXml(laps)}</tspan>` : ''}</text>`)
  } else {
    const label = { dnf: 'DNF', dsq: 'DSQ', dns: 'DNS' }[line.status] || ''
    parts.push(`<text x="${cx}" y="${y}" text-anchor="middle" ${DISPLAY} font-size="${heroSize}" letter-spacing="4" fill="${line.status === 'dns' ? TEXT_MUTED : RED}">${label}</text>`)
  }

  // Who: a team's name is the main line, then the runner's own result, big.
  const who = team ? (line.teamName || line.name) : line.name
  const whoText = truncate(who || '', 40)
  const whoSize = fitSize(whoText, textW, Math.round(56 * k), Math.round(30 * k))
  y += 22 * k + whoSize
  parts.push(`<text x="${cx}" y="${y}" ${DISPLAY} font-size="${whoSize}" letter-spacing="1" text-anchor="middle" fill="${TEXT_BRIGHT}">${escapeXml(whoText)}</text>`)

  if (team && line.teamName) {
    const own = ownPart(line)
    const text = truncate(own ? `${line.name}  ·  ${own}` : line.name, 44)
    const size = fitSize(text, textW, Math.round(44 * k), Math.round(26 * k))
    y += 14 * k + size
    parts.push(`<text x="${cx}" y="${y}" ${DISPLAY} font-size="${size}" letter-spacing="1" text-anchor="middle" fill="${YELLOW}">${escapeXml(text)}</text>`)
    // The fastest lap, a relay in any order only: small label, the time prominent.
    if (line.bestLap && !line.legs) {
      const big = Math.round(40 * k)
      y += 6 * k + big * 0.8
      parts.push(`<text x="${cx}" y="${y}" text-anchor="middle"><tspan ${BODY} font-weight="600" font-size="${Math.round(22 * k)}" letter-spacing="1" fill="${TEXT_MUTED}">najszybsze okrążenie</tspan>`
        + `<tspan ${DISPLAY} dx="${Math.round(14 * k)}" font-size="${big}" letter-spacing="2" fill="${TEXT_BRIGHT}">${escapeXml(line.bestLap)}</tspan></text>`)
      y += 8 * k
    }
  }

  const sub = truncate(line.categoryName || '', 56)
  if (sub) {
    const size = fitBody(sub, textW, Math.round(28 * k), 2)
    y += 8 * k + size
    parts.push(`<text x="${cx}" y="${y}" ${BODY} font-weight="600" font-size="${size}" letter-spacing="2" text-anchor="middle" fill="${TEXT_MUTED}">${escapeXml(sub)}</text>`)
  }

  // A team that gave up keeps its place and laps, as on the card.
  if (!final && team && line.status !== 'dns' && (line.position != null || line.laps != null)) {
    const text = [line.position != null ? `${line.position}. miejsce` : null, line.laps != null ? `${line.laps} okr.` : null].filter(Boolean).join(' · ')
    const size = Math.round(40 * k)
    y += 18 * k + size * 0.9
    parts.push(`<text x="${cx}" y="${y}" ${DISPLAY} font-size="${size}" letter-spacing="3" text-anchor="middle" fill="${TEXT_BRIGHT}">${escapeXml(text)}</text>`)
  }

  if (final && line.time) {
    const size = Math.round(72 * k)
    y += 20 * k + size * 0.9
    parts.push(`<text x="${cx}" y="${y}" ${DISPLAY} font-size="${size}" letter-spacing="3" text-anchor="middle" fill="${TEXT_BRIGHT}">${escapeXml(line.time)}</text>`)
  }

  // Centre the content (logo included) between the top bar and the footer.
  const footerH = story ? 170 : 50
  const top = Math.max(0, Math.round((H - footerH - 4 - y) / 2) + 4)

  const REFERENCE = 'POMIAR CZASU I WYNIKI · LESZY.RUN'
  const footerSvg = story
    ? `<text x="${cx}" y="${H - 96}" ${BODY} font-weight="600" font-size="${fitBody(footer, W - 80, 28, 1)}" letter-spacing="1" text-anchor="middle" fill="${TEXT_MUTED}">${escapeXml(footer)}</text>
  <text x="${cx}" y="${H - 50}" ${BODY} font-weight="700" font-size="34" letter-spacing="3" text-anchor="middle" fill="${YELLOW}">${escapeXml(REFERENCE)}</text>`
    : `<line x1="0" y1="${H - 50}" x2="${W}" y2="${H - 50}" stroke="${BORDER}" stroke-width="1"/>
  <text x="60" y="${H - 20}" ${BODY} font-weight="500" font-size="16" letter-spacing="2" fill="${TEXT_MUTED}">${escapeXml(footer)}</text>
  <text x="${W - 60}" y="${H - 20}" ${BODY} font-weight="700" font-size="16" letter-spacing="3" text-anchor="end" fill="${YELLOW}">${escapeXml(REFERENCE)}</text>`

  const svg = `
<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <radialGradient id="glow" cx="50%" cy="30%" r="45%">
      <stop offset="0%" stop-color="${GREEN}" stop-opacity="0.10"/>
      <stop offset="60%" stop-color="${GREEN}" stop-opacity="0.02"/>
      <stop offset="100%" stop-color="${BG}" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="${W}" height="${H}" fill="${BG}"/>
  <rect width="${W}" height="${H}" fill="url(#glow)"/>
  <rect x="0" y="0" width="${W}" height="${Math.round(4 * k)}" fill="${YELLOW}"/>
  <g transform="translate(0 ${top})">
  ${parts.join('\n  ')}
  </g>
  ${footerSvg}
  <rect x="0" y="${H - 3}" width="${W}" height="3" fill="${YELLOW}" opacity="0.4"/>
</svg>`

  const logo = await sharp(Buffer.from(logoSvg))
    .resize({ height: LOGO, fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png().toBuffer()
  const logoW = (await sharp(logo).metadata()).width || LOGO
  const base = await sharp(Buffer.from(svg)).resize(W, H).png().toBuffer()
  return sharp(base)
    .composite([{ input: logo, left: Math.round((W - logoW) / 2), top }])
    .png({ compressionLevel: 9 })
    .toBuffer()
}
