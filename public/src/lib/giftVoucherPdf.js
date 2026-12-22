// The gift voucher („Voucher w prezencie”) as a one-page A5 landscape PDF, drawn in the browser with
// pdf-lib from the order page's voucher (order-status kind 'voucher'). The look is the owner-approved
// 800×566 px mockup (2026-12-20), scaled by K: the occasion's background PNG (gradient, Leszy
// watermark, stub panel; scripts/render-voucher-art.js), the texts on the left, and on the stub the
// organizer's logo on a white tile (the Leszy logo when it has none) with „Organizator”, its name and
// website under it, a QR of the voucher link (`?kod=…&k=…`), the code, „Ważny do” and the event's address.
// pdf-lib, fontkit, the fonts and the PNGs are loaded on demand (downloadGiftVoucherPdf), as
// resultsPdf.js does, so the order page carries none of them until somebody downloads.
// The dedication and „Od kogo” are the buyer's text: drawn as plain text only, and a character the
// font has no glyph for (an emoji) is dropped, never drawn as a box or allowed to fail the build.
import { encode } from 'uqr'
import { giftValidUntilLabel, giftVoucherLink } from '../../../supabase/functions/_shared/registration/giftVouchers.js'
import { OCCASION_STYLES, voucherArt } from './giftVoucherArt.js'
import { SITE } from './eventShareMeta.js'

const PAGE_W = 595.28
const PAGE_H = 419.53
/** Mockup px → PDF pt. */
const K = 0.7441
const ART_W = 800
const ART_H = PAGE_H / K
const STUB_W = 232
const STUB_LEFT = ART_W - STUB_W
const PAD_X = 34
const PAD_Y = 32
const LEFT_BOX = STUB_LEFT - 2 * PAD_X
const DEDICATION_BOX = 330
// The drawing between the title and the dedication: this far from either, and never taller than the
// large watermark of bg-<occasion>.png draws it (1515 viewBox units at 0.215 px each).
const SCENE_GAP = 14
const SCENE_MAX_H = 326

// Ascent and descent per em of each font (fontkit, no line gap): place the baseline inside a CSS
// line box, and the CSS `line-height: normal` of a font is their sum.
const METRICS = {
  display: [1, 0.2], condensed: [1, 0.2], label: [0.93, 0.346], body: [0.93, 0.346], italic: [1.006, 0.274],
}
const normal = (font, size) => (METRICS[font][0] + METRICS[font][1]) * size
const baselineOf = (font, size, top, lineHeight) =>
  top + (lineHeight - normal(font, size)) / 2 + METRICS[font][0] * size

/**
 * The link the QR carries: the event page with the code and the voucher's competition, which RA1
 * opens straight on that competition's form with the code filled in (giftVoucherLink). The printed
 * address under it stays the short event address: the code is printed on its own.
 */
export const giftVoucherUrl = (slug, code, categoryId) => giftVoucherLink(SITE, slug, code, categoryId)

/** The downloaded file's name. */
export const giftVoucherFileName = (view) => `voucher-${view.event?.slug ?? 'leszy-run'}-${view.code}.pdf`

/** The QR modules of `url` (error correction M, no quiet zone: the white square is the margin). */
export function qrMatrix(url) {
  const { size, data } = encode(url, { ecc: 'M', border: 0 })
  return { size, data }
}

/**
 * `text` with only what a font can draw: whitespace runs become one space, control characters and
 * code points outside `glyphs` (a Set of code points; none given = keep all) are dropped.
 */
export function fontSafeText(text, glyphs) {
  if (text == null) return ''
  const out = []
  for (const ch of String(text).normalize('NFC').replace(/\s+/g, ' ')) {
    const cp = ch.codePointAt(0)
    if (ch === ' ') { out.push(ch); continue }
    if (cp < 0x20 || (cp >= 0x7f && cp < 0xa0)) continue
    if (glyphs && !glyphs.has(cp)) continue
    out.push(ch)
  }
  return out.join('').replace(/ {2,}/g, ' ').trim()
}

/** 'https://www.zatyrani.pl/' → 'zatyrani.pl'; anything that is not an http(s) address → ''. */
export function websiteLabel(url) {
  const m = /^https?:\/\/([^/?#\s]+)([^?#\s]*)/i.exec(String(url ?? '').trim())
  if (!m) return ''
  const host = m[1].toLowerCase().replace(/^www\./, '')
  const path = m[2].replace(/\/+$/, '')
  return `${host}${path}`
}

const plDate = (iso) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? '')
  return m ? `${m[3]}.${m[2]}.${m[1]}` : ''
}

/**
 * Lays the voucher out in mockup px (origin top left, page ART_W × ART_H). Pure: `measure(text, font,
 * size)` gives a width in px, with `font` one of display | condensed | label | body | italic.
 * @param {{ voucher: object, event: object, url: string, measure: Function, glyphs?: object }} p
 *   glyphs: optional { [font]: Set<codePoint> }, the characters each font can draw.
 *   logoSize: the organizer logo's { width, height } in pixels, or null for the Leszy logo.
 *   sceneSize: the drawing's { width, height } in pixels (scene-<occasion>.png): with a dedication or
 *   „Od kogo” the drawing is placed between the title and those texts (`scene`), else null.
 */
export function layoutGiftVoucher({ voucher, event, url, measure, glyphs = {}, logoSize = null, sceneSize = null }) {
  const style = OCCASION_STYLES[voucher.occasion] ?? OCCASION_STYLES.prezent
  const safe = (text, font) => fontSafeText(text, glyphs[font])
  const tracked = (text, font, size, tracking) =>
    measure(text, font, size) + [...text].length * tracking * size
  const width = (text, font, size, tracking = 0) => (tracking ? tracked(text, font, size, tracking) : measure(text, font, size))

  // Words into at most `max` lines no wider than `box`, or null when they do not fit.
  const wrap = (text, font, size, box, max) => {
    const lines = []
    let cur = ''
    for (const w of text.split(' ').filter(Boolean)) {
      if (width(w, font, size) > box) return null
      const next = cur ? `${cur} ${w}` : w
      if (width(next, font, size) <= box) { cur = next; continue }
      lines.push(cur)
      cur = w
    }
    if (cur) lines.push(cur)
    return lines.length <= max ? lines : null
  }
  // The last resort: `max` lines at `size`, the last one cut with „…”.
  const cut = (text, font, size, box, max, tracking = 0) => {
    const words = text.split(' ').filter(Boolean)
    const lines = []
    let cur = ''
    for (const w of words) {
      const next = cur ? `${cur} ${w}` : w
      if (width(next, font, size, tracking) <= box || !cur) { cur = next; continue }
      lines.push(cur)
      cur = w
    }
    if (cur) lines.push(cur)
    const kept = lines.slice(0, max)
    const lastIdx = kept.length - 1
    let last = lines.length > max ? `${kept[lastIdx]}…` : kept[lastIdx]
    while (last.length > 1 && width(last, font, size, tracking) > box) last = `${last.slice(0, -2).trimEnd()}…`
    kept[lastIdx] = last
    return kept.map(l => (width(l, font, size, tracking) > box ? fitChars(l, font, size, box, tracking) : l))
  }
  const fitChars = (s, font, size, box, tracking) => {
    let t = s
    while (t.length > 1 && width(`${t}…`, font, size, tracking) > box) t = t.slice(0, -1)
    return `${t}…`
  }
  // One line from `from` down to `to` px, else cut at `to`.
  const fitLine = (text, font, from, to, box, tracking = 0) => {
    for (let s = from; s >= to; s -= 1) if (width(text, font, s, tracking) <= box) return { size: s, text }
    return { size: to, text: cut(text, font, to, box, 1, tracking)[0] }
  }

  const lines = []
  const push = (role, side, { text, font, size, x, top, lineHeight, box, color, tracking = 0, align = 'left', segments }) => {
    const w = segments
      ? segments.reduce((s, g) => s + width(g.text, g.font, size), 0)
      : width(text, font, size, tracking)
    const lx = align === 'center' ? x + (box - w) / 2 : x
    lines.push({
      role, side, text, font, size, x: lx, top, lineHeight, width: w, box, color, tracking, segments,
      baseline: baselineOf(segments ? segments[0].font : font, size, top, lineHeight),
    })
  }

  // ---------------------------------------------------------------- left block, from the top
  let y = PAD_Y
  const kicker = safe(style.kicker.toLocaleUpperCase('pl-PL'), 'label')
  const k = fitLine(kicker, 'label', 15, 10, LEFT_BOX, 0.22)
  push('kicker', 'left', { text: k.text, font: 'label', size: k.size, x: PAD_X, top: y, lineHeight: normal('label', 15), box: LEFT_BOX, color: style.fg, tracking: 0.22 })
  y += normal('label', 15) + 8

  const name = safe((event.name ?? '').toLocaleUpperCase('pl-PL'), 'display')
  let title = null
  for (let s = 64; s >= 36 && !title; s -= 1) if (width(name, 'display', s) <= LEFT_BOX) title = { size: s, lines: [name] }
  // Too long for one line at 36 px: two lines (down to 24 px), then three; only then cut.
  for (const max of [2, 3]) {
    for (let s = 36; s >= 24 && !title; s -= 1) {
      const w = wrap(name, 'display', s, LEFT_BOX, max)
      if (w) title = { size: s, lines: w }
    }
  }
  if (!title) title = { size: 24, lines: cut(name, 'display', 24, LEFT_BOX, 3) }
  for (const t of title.lines) {
    const lh = title.size * 0.92
    push('title', 'left', { text: t, font: 'display', size: title.size, x: PAD_X, top: y, lineHeight: lh, box: LEFT_BOX, color: style.title })
    y += lh
  }
  y += 4

  const facts = safe([voucher.competition, plDate(event.eventDate), event.place]
    .map(s => fontSafeText(s)).filter(Boolean).join(' · '), 'condensed')
  if (facts) {
    let f = null
    for (let s = 22; s >= 16 && !f; s -= 1) if (width(facts, 'condensed', s) <= LEFT_BOX) f = { size: s, lines: [facts] }
    if (!f) f = { size: 16, lines: wrap(facts, 'condensed', 16, LEFT_BOX, 2) ?? cut(facts, 'condensed', 16, LEFT_BOX, 2) }
    for (const t of f.lines) {
      const lh = normal('condensed', f.size)
      push('competition', 'left', { text: t, font: 'condensed', size: f.size, x: PAD_X, top: y, lineHeight: lh, box: LEFT_BOX, color: style.fg })
      y += lh
    }
  }

  // ---------------------------------------------------------------- left block, from the bottom
  let bottom = ART_H - PAD_Y
  const from = safe(voucher.from, 'body')
  if (from) {
    const fr = fitLine(`— ${from}`, 'body', 16, 12, LEFT_BOX)
    const lh = normal('body', 16)
    push('from', 'left', { text: fr.text, font: 'body', size: fr.size, x: PAD_X, top: bottom - lh, lineHeight: lh, box: LEFT_BOX, color: style.fg })
    bottom -= lh + 6
  }
  const dedicationText = safe(voucher.dedication, 'italic')
  const dedication = { lines: [], top: bottom, size: 0 }
  if (dedicationText) {
    const quoted = `„${dedicationText}”`
    let d = null
    for (let s = 20; s >= 14 && !d; s -= 1) {
      const w = wrap(quoted, 'italic', s, DEDICATION_BOX, 3)
      if (w) d = { size: s, lines: w }
    }
    if (!d) d = { size: 14, lines: cut(quoted, 'italic', 14, DEDICATION_BOX, 3) }
    const lh = d.size * 1.35
    dedication.size = d.size
    dedication.lines = d.lines
    dedication.top = bottom - d.lines.length * lh
    d.lines.forEach((t, i) => push('dedication', 'left', {
      text: t, font: 'italic', size: d.size, x: PAD_X, top: dedication.top + i * lh, lineHeight: lh, box: DEDICATION_BOX, color: style.fg,
    }))
  }

  // ---------------------------------------------------------------- stub: a centred column, space-between
  const stubInner = STUB_W - 2 * 18
  const chipText = safe(voucher.code, 'label')
  const chip = fitLine(chipText, 'label', 19, 12, stubInner - 20, 0.06)
  const chipH = normal('label', 19) + 12
  const textLH = 16 * 1.25
  // The event's address on one line down to 12 px; a long slug goes to a line of its own.
  const address = `leszy.run/events/${safe(event.slug, 'body')}`
  const one = fitLine(address, 'body', 16, 12, stubInner)
  const siteLines = width(address, 'body', 12) <= stubInner
    ? [one]
    : [{ size: 16, text: 'leszy.run/events/' }, fitLine(safe(event.slug, 'body'), 'body', 16, 9, stubInner)]
  // The organizer under the logo: „ORGANIZATOR”, its name (up to 2 lines) and its website.
  const org = event.organizer ?? null
  const orgName = safe(org?.name, 'body')
  const orgSite = safe(websiteLabel(org?.websiteUrl), 'label')
  const orgLH = 14 * 1.2
  const orgLines = []
  if (orgName) {
    orgLines.push({ role: 'organizer-label', text: 'ORGANIZATOR', font: 'label', size: 11, tracking: 0.18 })
    let n = null
    for (let s = 15; s >= 12 && !n; s -= 1) {
      const w = wrap(orgName, 'body', s, stubInner, 2)
      if (w) n = { size: s, lines: w }
    }
    if (!n) n = { size: 12, lines: cut(orgName, 'body', 12, stubInner, 2) }
    for (const t of n.lines) orgLines.push({ role: 'organizer', text: t, font: 'body', size: n.size })
    if (orgSite) {
      const f = fitLine(orgSite, 'label', 15, 10, stubInner)
      orgLines.push({ role: 'organizer-site', text: f.text, font: 'label', size: f.size })
    }
  }
  // The organizer's logo on a white tile as wide as the column at most and 130 px high at most, its
  // shape following the logo's (a wide logo gets a low tile); else the Leszy logo, square.
  let logoBox
  if (logoSize?.width > 0 && logoSize?.height > 0) {
    const pad = 12
    const scale = Math.min((stubInner - 2 * pad) / logoSize.width, (130 - 2 * pad) / logoSize.height)
    const [iw, ih] = [logoSize.width * scale, logoSize.height * scale]
    logoBox = { w: iw + 2 * pad, h: ih + 2 * pad, tile: true, image: { w: iw, h: ih } }
  } else {
    const side = orgLines.length ? 130 : 150
    logoBox = { w: side, h: side, tile: false }
  }
  // The name sits 10 px under the logo it belongs to: logo and name are one block of the column.
  const head = logoBox.h + (orgLines.length ? 10 + orgLines.length * orgLH : 0)
  const heights = [head, 110, chipH, (1 + siteLines.length) * textLH]
  const gap = (ART_H - 2 * 22 - heights.reduce((s, h) => s + h, 0)) / (heights.length - 1)
  const tops = []
  heights.reduce((top, h) => { tops.push(top); return top + h + gap }, 22)
  const [logoTop, qrTop, chipTop, textTop] = tops
  const orgTop = logoTop + logoBox.h + 10
  const centre = (w) => STUB_LEFT + (STUB_W - w) / 2

  const logo = { ...logoBox, x: centre(logoBox.w), y: logoTop }
  orgLines.forEach((l, i) => push(l.role, 'stub', {
    text: l.text, font: l.font, size: l.size, x: STUB_LEFT + 18, top: orgTop + i * orgLH, lineHeight: orgLH,
    box: stubInner, color: style.stubFg, align: 'center', tracking: l.tracking ?? 0,
  }))

  const m = qrMatrix(url)
  const cell = 96 / m.size
  const rects = []
  m.data.forEach((row, r) => {
    let c = 0
    while (c < m.size) {
      if (!row[c]) { c += 1; continue }
      const start = c
      while (c < m.size && row[c]) c += 1
      rects.push({ col: start, row: r, w: c - start })
    }
  })
  const qr = {
    x: centre(110), y: qrTop, box: 110, pad: 7, radius: 6, cell, size: m.size,
    modules: m.data.flat().filter(Boolean).length, rects,
  }

  const chipW = width(chip.text, 'label', chip.size, 0.06) + 20
  const chipBox = { x: centre(chipW), y: chipTop, w: chipW, h: chipH, radius: 6, color: style.codeBg }
  push('code', 'stub', {
    text: chip.text, font: 'label', size: chip.size, x: chipBox.x + 10, top: chipTop + 6, lineHeight: normal('label', 19),
    box: stubInner - 20, color: style.codeFg, tracking: 0.06,
  })
  // push() measured the chip text from x; it is drawn at chipBox.x + 10 whatever its box.
  lines[lines.length - 1].x = chipBox.x + 10

  const valid = giftValidUntilLabel(voucher.validUntil)
  push('valid', 'stub', {
    font: 'body', size: 16, x: STUB_LEFT + 18, top: textTop, lineHeight: textLH, box: stubInner, color: style.stubFg, align: 'center',
    text: `Ważny do ${valid}`, segments: [{ text: 'Ważny do ', font: 'body' }, { text: valid, font: 'label' }],
  })
  siteLines.forEach((site, i) => push('site', 'stub', {
    text: site.text, font: 'body', size: site.size, x: STUB_LEFT + 18, top: textTop + (i + 1) * textLH, lineHeight: textLH, box: stubInner, color: style.stubFg, align: 'center',
  }))

  // ---------------------------------------------------------------- the drawing between the texts
  // With a dedication or „Od kogo” the background has no drawing (bgPlain): the Leszy with the
  // occasion's ornaments is drawn here, as large as fits between the title block and those texts.
  // A dedication made only of characters the fonts lack draws no line: then the drawing takes the
  // space down to the bottom margin, so the plain background never goes out without it.
  const below = lines.filter((l) => l.role === 'dedication' || l.role === 'from')
  let scene = null
  if (sceneSize) {
    const top = Math.max(...lines.filter((l) => ['kicker', 'title', 'competition'].includes(l.role)).map((l) => l.top + l.lineHeight)) + SCENE_GAP
    const bottomEdge = below.length ? Math.min(...below.map((l) => l.top)) - SCENE_GAP : ART_H - PAD_Y
    const aspect = sceneSize.width / sceneSize.height
    const h = Math.min(bottomEdge - top, LEFT_BOX / aspect, SCENE_MAX_H)
    if (h > 40) {
      const w = h * aspect
      scene = { x: PAD_X + (LEFT_BOX - w) / 2, y: top + (bottomEdge - top - h) / 2, w, h }
    }
  }

  return { width: ART_W, height: ART_H, stubLeft: STUB_LEFT, style, lines, dedication, logo, qr, chip: chipBox, scene }
}

/** The organizer's logo as a pdf-lib image, or null (none, not a PNG or JPEG, or unreadable). */
async function embedLogo(doc, bytes) {
  if (!bytes || bytes.length < 8) return null
  try {
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return await doc.embedPng(bytes)
    if (bytes[0] === 0xff && bytes[1] === 0xd8) return await doc.embedJpg(bytes)
  } catch {
    return null
  }
  return null
}

const hex = (rgb, c) => {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(c)
  return rgb(parseInt(m[1], 16) / 255, parseInt(m[2], 16) / 255, parseInt(m[3], 16) / 255)
}
const roundedRect = (w, h, r) =>
  `M ${r} 0 H ${w - r} A ${r} ${r} 0 0 1 ${w} ${r} V ${h - r} A ${r} ${r} 0 0 1 ${w - r} ${h} H ${r} A ${r} ${r} 0 0 1 0 ${h - r} V ${r} A ${r} ${r} 0 0 1 ${r} 0 Z`

/**
 * @param {{ voucher: { code: string, competition?: string|null, validUntil: string, occasion: string,
 *   dedication?: string|null, from?: string|null }, event: { name: string, slug?: string, eventDate?: string|null,
 *   place?: string|null }, url: string, fonts: Record<'display'|'condensed'|'label'|'body'|'italic', Uint8Array>,
 *   art: { bg: Uint8Array, stubLogo: Uint8Array, organizerLogo?: Uint8Array|null, scene?: Uint8Array|null } }} p
 *   bg is bgPlain (no drawing) with `scene`, the drawing to place between the texts (voucherArt).
 *   event.organizer: { name, websiteUrl, logoUrl } | null. organizerLogo: its logo's bytes; the
 *   Leszy logo stands in when there is none.
 * @returns {Promise<Uint8Array>}
 */
export async function buildGiftVoucherPdf({ voucher, event, url, fonts, art }) {
  const [{ PDFDocument, rgb }, fontkitMod] = await Promise.all([import('pdf-lib'), import('@pdf-lib/fontkit')])
  const doc = await PDFDocument.create()
  doc.registerFontkit(fontkitMod.default ?? fontkitMod)
  const embedded = {}
  const glyphs = {}
  for (const key of Object.keys(METRICS)) {
    embedded[key] = await doc.embedFont(fonts[key], { subset: true })
    glyphs[key] = new Set(embedded[key].getCharacterSet())
  }
  // Title only: nothing that names the buyer (no author, subject or keywords).
  doc.setTitle(`Voucher — ${fontSafeText(event.name)}`)

  const clubLogo = await embedLogo(doc, art.organizerLogo)
  const sceneImage = art.scene ? await doc.embedPng(art.scene) : null
  const layout = layoutGiftVoucher({
    sceneSize: sceneImage ? { width: sceneImage.width, height: sceneImage.height } : null,
    voucher, event, url, glyphs, measure: (text, font, size) => embedded[font].widthOfTextAtSize(text, size),
    logoSize: clubLogo ? { width: clubLogo.width, height: clubLogo.height } : null,
  })
  const page = doc.addPage([PAGE_W, PAGE_H])
  const X = (px) => px * K
  const Y = (px) => PAGE_H - px * K

  const bg = await doc.embedPng(art.bg)
  page.drawImage(bg, { x: 0, y: 0, width: PAGE_W, height: PAGE_H })
  const { scene } = layout
  if (sceneImage && scene) page.drawImage(sceneImage, { x: X(scene.x), y: Y(scene.y + scene.h), width: X(scene.w), height: X(scene.h) })
  const box = layout.logo
  if (clubLogo && box.tile) {
    // The organizer's logo, whole, on a white tile (as ClubLogoTile shows it on the site).
    page.drawSvgPath(roundedRect(X(box.w), X(box.h), X(8)), { x: X(box.x), y: Y(box.y), color: rgb(1, 1, 1) })
    const { w, h } = box.image
    page.drawImage(clubLogo, { x: X(box.x + (box.w - w) / 2), y: Y(box.y + (box.h + h) / 2), width: X(w), height: X(h) })
  } else {
    const logo = await doc.embedPng(art.stubLogo)
    page.drawImage(logo, { x: X(box.x), y: Y(box.y + box.h), width: X(box.w), height: X(box.h) })
  }

  const { qr } = layout
  page.drawSvgPath(roundedRect(X(qr.box), X(qr.box), X(qr.radius)), { x: X(qr.x), y: Y(qr.y), color: rgb(1, 1, 1) })
  const black = rgb(0, 0, 0)
  for (const r of qr.rects) {
    const top = qr.y + qr.pad + r.row * qr.cell
    page.drawRectangle({
      x: X(qr.x + qr.pad + r.col * qr.cell), y: Y(top + qr.cell), width: X(r.w * qr.cell), height: X(qr.cell), color: black,
    })
  }
  const { chip } = layout
  page.drawSvgPath(roundedRect(X(chip.w), X(chip.h), X(chip.radius)), { x: X(chip.x), y: Y(chip.y), color: hex(rgb, chip.color) })

  for (const l of layout.lines) {
    const color = hex(rgb, l.color)
    const size = X(l.size)
    if (l.segments) {
      let x = l.x
      for (const g of l.segments) {
        page.drawText(g.text, { x: X(x), y: Y(l.baseline), size, font: embedded[g.font], color })
        x += embedded[g.font].widthOfTextAtSize(g.text, l.size)
      }
    } else if (l.tracking) {
      let x = l.x
      for (const ch of l.text) {
        page.drawText(ch, { x: X(x), y: Y(l.baseline), size, font: embedded[l.font], color })
        x += embedded[l.font].widthOfTextAtSize(ch, l.size) + l.tracking * l.size
      }
    } else {
      page.drawText(l.text, { x: X(l.x), y: Y(l.baseline), size, font: embedded[l.font], color })
    }
  }
  return doc.save()
}

const FONT_FILES = {
  display: () => import('../../og-fonts/BarlowCondensed-ExtraBold.ttf?url'),
  condensed: () => import('../../og-fonts/BarlowCondensed-Bold.ttf?url'),
  label: () => import('../../og-fonts/Rajdhani-SemiBold.ttf?url'),
  body: () => import('../../og-fonts/Rajdhani-Medium.ttf?url'),
  italic: () => import('../../og-fonts/Lora-Italic.ttf?url'),
}

/**
 * Builds the voucher's PDF and saves it. `view` is order-status's `voucher` (with any texts just
 * saved): { code, categoryId, competition, validUntil, occasion, dedication, from,
 * event: { name, slug, eventDate, place, organizer: { name, websiteUrl, logoUrl } | null } }.
 */
export async function downloadGiftVoucherPdf(view) {
  const load = async (url, opts) => {
    const res = await fetch(url, opts)
    if (!res.ok) throw new Error('Nie udało się przygotować pliku PDF.')
    return new Uint8Array(await res.arrayBuffer())
  }
  const style = OCCASION_STYLES[view.occasion] ?? OCCASION_STYLES.prezent
  const keys = Object.keys(FONT_FILES)
  const urls = await Promise.all(keys.map(k => FONT_FILES[k]().then(m => m.default)))
  // The organizer's logo is optional: a failed download leaves the Leszy logo, never fails the PDF.
  const logoUrl = view.event?.organizer?.logoUrl
  const art = voucherArt(style, view)
  const [fontBytes, bg, scene, stubLogo, organizerLogo] = await Promise.all([
    Promise.all(urls.map((u) => load(u))), load(art.bg), art.scene ? load(art.scene) : null, load(style.stubLogo),
    /^https:\/\//.test(logoUrl ?? '') ? load(logoUrl, { signal: AbortSignal.timeout(8000) }).catch(() => null) : null,
  ])
  const fonts = Object.fromEntries(keys.map((k, i) => [k, fontBytes[i]]))
  const { event, ...voucher } = view
  const bytes = await buildGiftVoucherPdf({
    voucher, event, url: giftVoucherUrl(event.slug, view.code, view.categoryId), fonts, art: { bg, scene, stubLogo, organizerLogo },
  })
  const href = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }))
  const link = document.createElement('a')
  link.href = href
  link.download = giftVoucherFileName(view)
  link.style.display = 'none'
  document.body.appendChild(link)
  try {
    link.click()
  } finally {
    link.remove()
    // As resultsPdf.js: revoking at once can cancel the download in Safari.
    setTimeout(() => URL.revokeObjectURL(href), 1000)
  }
}
