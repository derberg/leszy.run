// Draws the gift voucher artwork into public/voucher/ (committed; run once after changing a design):
//   cd public && node scripts/render-voucher-art.js
// Each background is the owner-approved mockup (800×566 CSS px, 2026-12-20) at 1190×839 (2× A5 at
// 72 dpi, ×1.4875): the occasion's background, the Leszy watermark (logo-z-napisem.svg, with „LESZY.RUN”, as an alpha
// mask in the occasion's colour) with the occasion's overlay (voucher-art/*.svgfrag, in the logo's
// 2760×1504 viewBox) on top, then the stub panel with its dashed left border. bg-<occasion>.png has
// the large watermark. A voucher with a dedication or „Od kogo” gets bg-<occasion>-tlo.png (no drawing)
// and scene-<occasion>.png (the drawing alone, transparent), which the PDF places between the title
// and those texts as large as fits (giftVoucherPdf.js layoutGiftVoucher). The PDF draws the text,
// the QR code and the stub logo (stub-logo-light/dark.png, logo-z-napisem.svg in one colour).
// The layers are drawn by voucherScene.js, which the share images (generate-voucher-og.js) use too.
import { readFileSync, mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'
import { OCCASIONS, watermarkBox } from './voucherArtLayers.js'
import { renderDrawing, renderScene, tinted } from './voucherScene.js'

const here = (p) => fileURLToPath(new URL(p, import.meta.url))
const OUT = here('../public/voucher/')
const W = 1190
const H = 839
const K = W / 800 // mockup px → image px
// The drawing's width: about 2× the widest it is drawn in the PDF (500 pt of a 595 pt page, 1190 px).
const SCENE_W = 1000

const png = (img) => img.png({ compressionLevel: 9, effort: 10 })

async function renderBackground(name, o) {
  const stubX = (800 - 232) * K
  const bw = 2 * K
  const fill = (c) => (c === 'none' ? 'none' : `${c[0]}" fill-opacity="${c[1]}`)
  const stub = `<rect x="${stubX}" y="0" width="${W - stubX}" height="${H}" fill="${fill(o.stub)}"/>`
    + `<line x1="${stubX + bw / 2}" y1="0" x2="${stubX + bw / 2}" y2="${H}" stroke="${o.stubBorder[0]}" stroke-opacity="${o.stubBorder[1]}" stroke-width="${bw}" stroke-dasharray="${3 * bw} ${3 * bw}"/>`
  await png(await renderScene(name, W, H, watermarkBox(K), { logo: 'named', extra: stub })).toFile(`${OUT}bg-${name}.png`)
  // With a dedication or „Od kogo”: the background without the drawing, and the drawing on its own.
  await png(await renderScene(name, W, H, watermarkBox(K), { logo: 'named', extra: stub, drawing: false })).toFile(`${OUT}bg-${name}-tlo.png`)
  await png(await renderDrawing(name, SCENE_W)).toFile(`${OUT}scene-${name}.png`)
}

async function renderStubLogo(name, color) {
  const img = await tinted(readFileSync(here('../public/logo-z-napisem.svg')), 300, 300, color)
  await png(sharp(img)).toFile(`${OUT}stub-logo-${name}.png`)
}

mkdirSync(OUT, { recursive: true })
for (const [name, o] of Object.entries(OCCASIONS)) await renderBackground(name, o)
await renderStubLogo('light', '#E4E6D6')
await renderStubLogo('dark', '#2b1d3a')
console.log('voucher art written to', OUT)
