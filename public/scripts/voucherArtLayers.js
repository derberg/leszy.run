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

/** The mockup's watermark box (right 192 px, bottom −12 px, 624×340 of 800×566), times `k`. */
export const watermarkBox = (k = 1) => ({ x: (800 - 192 - 624) * k, y: (566 + 12 - 340) * k, w: 624 * k, h: 340 * k })

/** The occasion's overlay (balloons, confetti, baubles, hearts, snow) as an SVG element, '' for none. */
export function overlaySvg(name, k = 1) {
  const o = OCCASIONS[name]
  if (!o?.overlay) return ''
  const box = watermarkBox(k)
  const frag = readFileSync(here(`voucher-art/${o.overlay}.svgfrag`), 'utf8')
  return `<svg x="${box.x}" y="${box.y}" width="${box.w}" height="${box.h}" viewBox="0 0 2760 1504" overflow="visible">${frag}</svg>`
}
