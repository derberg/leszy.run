// The gift voucher artwork's layers that both scripts/render-voucher-art.js (the committed PNGs) and
// the unit test (tests/unit/giftVoucherArt.test.js: no overlay piece inside ART_KEEP_OUT) draw.
// Coordinates: the overlays (voucher-art/*.svgfrag) are in the Leszy logo's 2760×1504 viewBox, placed
// on the watermark's box; `k` scales mockup px (800 wide) to the image.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const here = (p) => fileURLToPath(new URL(p, import.meta.url))

export const OCCASIONS = {
  prezent: {
    bg: { type: 'linear', stops: [[0, '#0D110C'], [1, '#1F291B']] },
    stub: 'none', stubBorder: ['#E4E6D6', 0.4], fg: '#E4E6D6', opacity: 0.16, overlay: null,
  },
  swieta: {
    bg: { type: 'radial', at: [0.25, 0.15], stops: [[0, '#1f5a30'], [0.6, '#0e3a1e'], [1, '#0a2a16']] },
    stub: ['#b8102b', 1], stubBorder: ['#ffffff', 0.5], fg: '#fff7e6', opacity: 0.22, overlay: 'swieta',
  },
  urodziny: {
    bg: { type: 'solid', color: '#fff4e0' },
    stub: ['#ffd23f', 1], stubBorder: ['#2b1d3a', 0.4], fg: '#2b1d3a', opacity: 0.13, overlay: 'urodziny',
  },
  walentynki: {
    bg: { type: 'linear', stops: [[0, '#ffe3ea'], [1, '#ffc2d1']] },
    stub: ['#ffffff', 0.45], stubBorder: ['#5a1028', 0.35], fg: '#5a1028', opacity: 0.14, overlay: 'walentynki',
  },
}

// The watermark is the logo with „LESZY.RUN” under it (logo-z-napisem.svg, drawn in the same
// 2760×1504 frame). Its drawing is centred where the mockup's was (x 308.6 of 800), the name's foot
// 18 px above the page's bottom (566), at the largest scale that keeps the tallest overlay (the
// mistletoe, 72 units above the logo) below the title's keep-out zone (y 220): 0.215 mockup px a unit.
const WM_SCALE = 0.215
const WM_CENTRE_X = 308.6
const WM_NAME_FOOT = 548

/** The watermark's frame (the logo's 2760×1504 viewBox) in mockup px of 800×566, times `k`. */
export const watermarkBox = (k = 1) => ({
  x: (WM_CENTRE_X - 1436 * WM_SCALE) * k,
  y: (WM_NAME_FOOT - 1443 * WM_SCALE) * k,
  w: 2760 * WM_SCALE * k,
  h: 1504 * WM_SCALE * k,
})

/**
 * The gap between the title's keep-out zone (ends at y 220) and the dedication's (starts at 416), as
 * wide as the left column (x 26–542), with a 6 px margin: where the watermark goes on a voucher with
 * a dedication or „Od kogo” (voucherScene.js textWatermarkBox). Mockup px of 800×566.
 */
export const ART_TEXT_GAP = { x: 26, y: 226, w: 516, h: 184 }

/** The occasion's overlay (balloons, confetti, baubles, hearts, snow) as an SVG element, '' for none. */
export function overlaySvg(name, k = 1) {
  const o = OCCASIONS[name]
  if (!o?.overlay) return ''
  const box = watermarkBox(k)
  const frag = readFileSync(here(`voucher-art/${o.overlay}.svgfrag`), 'utf8')
  return `<svg x="${box.x}" y="${box.y}" width="${box.w}" height="${box.h}" viewBox="0 0 2760 1504" overflow="visible">${frag}</svg>`
}
