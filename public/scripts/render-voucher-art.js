// Draws the gift voucher artwork into public/voucher/ (committed; run once after changing a design):
//   cd public && node scripts/render-voucher-art.js
// Each background is the owner-approved mockup (800×566 CSS px, 2026-12-20) at 1190×839 (2× A5 at
// 72 dpi, ×1.4875): the occasion's background, the Leszy watermark (logo-bez-napisu.svg as an alpha
// mask in the occasion's colour) with the occasion's overlay (voucher-art/*.svgfrag, in the logo's
// 2760×1504 viewBox) on top, then the stub panel with its dashed left border. The PDF draws the text,
// the QR code and the stub logo (stub-logo-light/dark.png, logo-z-napisem.svg in one colour).
// sharp is a devDependency: nothing here runs in the browser or on Vercel.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

const here = (p) => fileURLToPath(new URL(p, import.meta.url))
const OUT = here('../public/voucher/')
const W = 1190
const H = 839
const K = W / 800 // mockup px → image px

const OCCASIONS = {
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

const stopsSvg = (stops) => stops.map(([o, c]) => `<stop offset="${o}" stop-color="${c}"/>`).join('')

// CSS gradients in user space: linear-gradient(135deg) runs corner to corner through the centre with
// the CSS gradient-line length; radial-gradient(circle at x y) reaches the farthest corner.
function background(bg) {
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

// An SVG drawn as one colour: its alpha channel, times `opacity`, over a flat `color`.
async function tinted(svgPath, width, height, color, opacity = 1) {
  const { data, info } = await sharp(readFileSync(svgPath), { density: 300 })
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

const png = (img) => img.png({ compressionLevel: 9, effort: 10 })

async function renderBackground(name, o) {
  // The mockup's watermark box: right 192px, bottom -12px, 624×340 of 800×566.
  const box = { x: (800 - 192 - 624) * K, y: (566 + 12 - 340) * K, w: 624 * K, h: 340 * K }
  // Rendered 2× and placed at its exact (fractional) box, so it lines up with the overlay.
  const mark = await tinted(here('../public/logo-bez-napisu.svg'), Math.round(box.w * 2), Math.round(box.h * 2), o.fg, o.opacity)
  const overlay = o.overlay ? readFileSync(here(`voucher-art/${o.overlay}.svgfrag`), 'utf8') : ''
  const stubX = (800 - 232) * K
  const bw = 2 * K
  const fill = (c) => (c === 'none' ? 'none' : `${c[0]}" fill-opacity="${c[1]}`)
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`
    + background(o.bg)
    + `<image x="${box.x}" y="${box.y}" width="${box.w}" height="${box.h}" preserveAspectRatio="none" xlink:href="data:image/png;base64,${mark.toString('base64')}"/>`
    + `<svg x="${box.x}" y="${box.y}" width="${box.w}" height="${box.h}" viewBox="0 0 2760 1504" overflow="visible">${overlay}</svg>`
    + `<rect x="${stubX}" y="0" width="${W - stubX}" height="${H}" fill="${fill(o.stub)}"/>`
    + `<line x1="${stubX + bw / 2}" y1="0" x2="${stubX + bw / 2}" y2="${H}" stroke="${o.stubBorder[0]}" stroke-opacity="${o.stubBorder[1]}" stroke-width="${bw}" stroke-dasharray="${3 * bw} ${3 * bw}"/>`
    + '</svg>'
  await png(sharp(Buffer.from(svg))).toFile(`${OUT}bg-${name}.png`)
}

async function renderStubLogo(name, color) {
  const img = await tinted(here('../public/logo-z-napisem.svg'), 300, 300, color)
  await png(sharp(img)).toFile(`${OUT}stub-logo-${name}.png`)
}

mkdirSync(OUT, { recursive: true })
for (const [name, o] of Object.entries(OCCASIONS)) await renderBackground(name, o)
await renderStubLogo('light', '#E4E6D6')
await renderStubLogo('dark', '#2b1d3a')
console.log('voucher art written to', OUT)
