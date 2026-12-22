// The gift voucher's scene drawn at any size: the occasion's background, the Leszy logo as a
// one-colour watermark and the occasion's overlay (voucher-art/*.svgfrag, in the logo's 2760×1504
// viewBox) on it. scripts/render-voucher-art.js draws the voucher PNGs with it, and
// generate-voucher-og.js the share images, where the scene is centred in the space it is given.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'
import { OCCASIONS } from './voucherArtLayers.js'

const here = (p) => fileURLToPath(new URL(p, import.meta.url))

export const LOGO_VIEWBOX = { w: 2760, h: 1504 }

/**
 * The logo files. Both are drawn in the same 2760×1504 frame, so the overlays fit either:
 * logo-z-napisem.svg is the same drawing (its own viewBox starts at x 587) with „LESZY.RUN” under it.
 */
export const LOGO_FILES = {
  plain: here('../public/logo-bez-napisu.svg'),
  named: here('../public/logo-z-napisem.svg'),
}

/**
 * What is drawn, in viewBox units: the logo (x 630–2243; y 23–1287, with the name down to 1443), and
 * where an overlay reaches past it: the mistletoe's ribbon and the hearts above it, the birthday
 * balloons beside it (the outer balloons' ellipses, cx ∓ rx, in urodziny.svgfrag), the left heart. Scattered snow and
 * confetti are left out, so the drawing itself is what gets centred.
 * tests/unit/voucherOg.test.js measures the logo and the overlays' tops from the files.
 */
export const LOGO_CONTENT = { plain: { x0: 630, y0: 23, x1: 2243, y1: 1287 }, named: { x0: 630, y0: 23, x1: 2243, y1: 1443 } }
export const OVERLAY_EXTENT = { swieta: { y0: -72 }, urodziny: { x0: 240, x1: 2520, y0: -24 }, walentynki: { x0: 580, y0: 5 } }

/** The content box of an occasion's scene in viewBox units. */
export function sceneContent(name, logo = 'plain') {
  const c = { ...LOGO_CONTENT[logo] }
  const e = OVERLAY_EXTENT[OCCASIONS[name]?.overlay] ?? {}
  return { x0: Math.min(c.x0, e.x0 ?? c.x0), y0: Math.min(c.y0, e.y0 ?? c.y0), x1: Math.max(c.x1, e.x1 ?? c.x1), y1: c.y1 }
}

/** The logo file with its viewBox set to the shared 2760×1504 frame. */
function logoSvg(logo) {
  const svg = readFileSync(LOGO_FILES[logo], 'utf8')
  return Buffer.from(svg.replace(/<svg\b[^>]*>/, (tag) => tag
    .replace(/viewBox="[^"]*"/, `viewBox="0 0 ${LOGO_VIEWBOX.w} ${LOGO_VIEWBOX.h}"`)
    .replace(/width="[^"]*"/, `width="${LOGO_VIEWBOX.w}"`)
    .replace(/height="[^"]*"/, `height="${LOGO_VIEWBOX.h}"`)))
}

const stopsSvg = (stops) => stops.map(([o, c]) => `<stop offset="${o}" stop-color="${c}"/>`).join('')

/**
 * The background as SVG elements for a W×H image. CSS gradients in user space:
 * linear-gradient(135deg) runs corner to corner through the centre with the CSS gradient-line length;
 * radial-gradient(circle at x y) reaches the farthest corner.
 */
export function backgroundSvg(bg, W, H) {
  if (bg.type === 'solid') return `<rect width="${W}" height="${H}" fill="${bg.color}"/>`
  if (bg.type === 'linear') {
    const half = ((W + H) * Math.SQRT1_2) / 2
    const d = half * Math.SQRT1_2
    const [cx, cy] = [W / 2, H / 2]
    return `<defs><linearGradient id="bg" gradientUnits="userSpaceOnUse" x1="${cx - d}" y1="${cy - d}" x2="${cx + d}" y2="${cy + d}">${stopsSvg(bg.stops)}</linearGradient></defs>`
      + `<rect width="${W}" height="${H}" fill="url(#bg)"/>`
  }
  const [cx, cy] = [W * bg.at[0], H * bg.at[1]]
  const r = Math.max(...[[0, 0], [W, 0], [0, H], [W, H]].map(([x, y]) => Math.hypot(x - cx, y - cy)))
  return `<defs><radialGradient id="bg" gradientUnits="userSpaceOnUse" cx="${cx}" cy="${cy}" r="${r}">${stopsSvg(bg.stops)}</radialGradient></defs>`
    + `<rect width="${W}" height="${H}" fill="url(#bg)"/>`
}

/** An SVG drawn as one colour: its alpha channel, times `opacity`, over a flat `color`. */
export async function tinted(svg, width, height, color, opacity = 1) {
  const { data, info } = await sharp(svg, { density: 300 })
    .resize(width, height, { fit: 'fill' }).ensureAlpha().extractChannel(3).raw()
    .toBuffer({ resolveWithObject: true })
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16))
  const rgba = Buffer.alloc(info.width * info.height * 4)
  for (let i = 0; i < data.length; i++) {
    rgba[i * 4] = r; rgba[i * 4 + 1] = g; rgba[i * 4 + 2] = b
    rgba[i * 4 + 3] = Math.round(data[i] * opacity)
  }
  return sharp(rgba, { raw: { width: info.width, height: info.height, channels: 4 } }).png().toBuffer()
}

/** The overlay as an SVG element on the logo frame placed at `box` (x, y, w, h in image px). */
export function overlayAt(name, box) {
  const o = OCCASIONS[name]
  if (!o?.overlay) return ''
  const frag = readFileSync(here(`voucher-art/${o.overlay}.svgfrag`), 'utf8')
  return `<svg x="${box.x}" y="${box.y}" width="${box.w}" height="${box.h}" viewBox="0 0 ${LOGO_VIEWBOX.w} ${LOGO_VIEWBOX.h}" overflow="visible">${frag}</svg>`
}

/** The logo frame (x, y, w, h in px) that puts the scene's content box at the centre of `area`, as large as `fill` of it allows. */
export function frameFor(name, area, { logo = 'plain', fill = 0.86 } = {}) {
  const c = sceneContent(name, logo)
  const s = Math.min((area.w * fill) / (c.x1 - c.x0), (area.h * fill) / (c.y1 - c.y0))
  const cx = area.x + area.w / 2
  const cy = area.y + area.h / 2
  return { x: cx - ((c.x0 + c.x1) / 2) * s, y: cy - ((c.y0 + c.y1) / 2) * s, w: LOGO_VIEWBOX.w * s, h: LOGO_VIEWBOX.h * s }
}

/**
 * The scene as a W×H PNG with the logo frame at `frame` (from frameFor, or the voucher's fixed box).
 * `extra` is SVG drawn on top (the voucher's stub). `background: false` leaves it transparent;
 * `drawing: false` draws no logo and no overlay (the voucher's bg-<occasion>-tlo.png).
 */
export async function renderScene(name, W, H, frame, { logo = 'plain', extra = '', background = true, drawing = true } = {}) {
  const o = OCCASIONS[name] ?? OCCASIONS.prezent
  // Rendered 2× and placed at its exact (fractional) frame, so it lines up with the overlay.
  const mark = drawing ? await tinted(logoSvg(logo), Math.round(frame.w * 2), Math.round(frame.h * 2), o.fg, o.opacity) : null
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`
    + (background ? backgroundSvg(o.bg, W, H) : '')
    + (mark ? `<image x="${frame.x}" y="${frame.y}" width="${frame.w}" height="${frame.h}" preserveAspectRatio="none" xlink:href="data:image/png;base64,${mark.toString('base64')}"/>` : '')
    + (drawing ? overlayAt(name, frame) : '')
    + extra
    + '</svg>'
  return sharp(Buffer.from(svg))
}

export const DRAWING_MARGIN = 30

/**
 * The drawing alone (logo with „LESZY.RUN” and the occasion's overlay), transparent, cut to its
 * content box and `width` px wide: the PDF places it between a voucher's title and its dedication.
 */
export async function renderDrawing(name, width) {
  // The content box is measured at the letters' baseline; round letters (S, U) and antialiasing reach
  // a little past it, so the cut keeps DRAWING_MARGIN viewBox units on every side.
  const b = sceneContent(name, 'named')
  const c = { x0: b.x0 - DRAWING_MARGIN, y0: b.y0 - DRAWING_MARGIN, x1: b.x1 + DRAWING_MARGIN, y1: b.y1 + DRAWING_MARGIN }
  const s = width / (c.x1 - c.x0)
  const height = Math.round((c.y1 - c.y0) * s)
  const frame = { x: -c.x0 * s, y: -c.y0 * s, w: 2760 * s, h: 1504 * s }
  return renderScene(name, width, height, frame, { logo: 'named', background: false })
}
