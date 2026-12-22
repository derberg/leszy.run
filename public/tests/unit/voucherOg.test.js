import { test } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { renderGiftVoucherOg, voucherOgOccasion } from '../../scripts/generate-voucher-og.js'
import { useBundledFonts } from '../../src/lib/ogFonts.js'

// The fonts the function bundles, before anything draws text (fontconfig reads them once). On macOS
// pango asks CoreText unless told to use fontconfig, and Arial is wider than Barlow Condensed.
process.env.PANGOCAIRO_BACKEND = 'fc'
useBundledFonts()

test('the occasion follows the Warsaw calendar', () => {
  assert.equal(voucherOgOccasion(new Date('2026-12-22T10:00:00Z')), 'swieta')
  assert.equal(voucherOgOccasion(new Date('2026-12-26T22:59:00Z')), 'swieta')
  // 27 December 00:30 in Warsaw is still the 26th in UTC.
  assert.equal(voucherOgOccasion(new Date('2026-12-26T23:30:00Z')), 'prezent')
  assert.equal(voucherOgOccasion(new Date('2027-02-14T12:00:00Z')), 'walentynki')
  assert.equal(voucherOgOccasion(new Date('2027-02-15T12:00:00Z')), 'prezent')
  assert.equal(voucherOgOccasion(new Date('2027-07-01T12:00:00Z')), 'prezent')
})

for (const [format, w, h] of [['link', 1200, 630], ['square', 1080, 1080]]) {
  test(`renders a ${w}×${h} PNG (${format}) for every occasion, a long name and an unknown occasion`, async () => {
    const event = { name: 'Międzynarodowy Półmaraton Górski Śnieżnik — Łódzkie Źródła 2027 Edycja Jubileuszowa', date: '2027-04-18', location: 'Szklarska Poręba' }
    for (const occasion of ['swieta', 'prezent', 'urodziny', 'walentynki', 'nieznana']) {
      const png = await renderGiftVoucherOg(event, { occasion, format, footer: 'leszy.run/events/x/voucher' })
      const m = await sharp(png).metadata()
      assert.equal(m.format, 'png')
      assert.equal(m.width, w)
      assert.equal(m.height, h)
    }
  })
}

// Measured alpha bounding box (viewBox units) of an SVG drawn in the 2760×1504 frame, at 1/2 scale.
async function measure(svg, { xRange } = {}) {
  const { data, info } = await sharp(Buffer.from(svg)).ensureAlpha().extractChannel(3).raw().toBuffer({ resolveWithObject: true })
  let [x0, y0, x1, y1] = [Infinity, Infinity, -1, -1]
  for (let y = 0; y < info.height; y++) {
    for (let x = 0; x < info.width; x++) {
      const ux = x * 2 - 600
      if (xRange && (ux < xRange[0] || ux > xRange[1])) continue
      if (data[y * info.width + x] > 20) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y) }
    }
  }
  return { x0: x0 * 2 - 600, y0: y0 * 2 - 600, x1: x1 * 2 - 600, y1: y1 * 2 - 600 }
}
const framed = (inner) => `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="1980" height="1352" viewBox="-600 -600 3960 2704" overflow="visible">${inner}</svg>`
const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what}: measured ${a}, constant ${b}`)

test('the scene constants match the logo files and the overlays', async () => {
  const { LOGO_CONTENT, LOGO_FILES, OVERLAY_EXTENT } = await import('../../scripts/voucherScene.js')
  const { readFileSync } = await import('node:fs')
  for (const logo of ['plain', 'named']) {
    const svg = readFileSync(LOGO_FILES[logo], 'utf8').replace(/<svg\b[^>]*>/, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2760 1504" width="2760" height="1504">')
    const href = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`
    const m = await measure(framed(`<image x="0" y="0" width="2760" height="1504" xlink:href="${href}"/>`))
    for (const k of ['x0', 'y0', 'x1', 'y1']) near(m[k], LOGO_CONTENT[logo][k], 6, `${logo} ${k}`)
  }
  for (const [name, e] of Object.entries(OVERLAY_EXTENT)) {
    const frag = readFileSync(new URL(`../../scripts/voucher-art/${name}.svgfrag`, import.meta.url), 'utf8')
    const m = await measure(framed(frag), { xRange: [LOGO_CONTENT.plain.x0, LOGO_CONTENT.plain.x1] })
    near(m.y0, e.y0, 6, `${name} top`)
  }
  // The hearts have no scattered pieces, so their whole width counts (the left one reaches past the logo).
  const hearts = await measure(framed(readFileSync(new URL('../../scripts/voucher-art/walentynki.svgfrag', import.meta.url), 'utf8')))
  near(hearts.x0, OVERLAY_EXTENT.walentynki.x0, 6, 'walentynki left')
})

test('the scene is centred in the space it is given', async () => {
  const { frameFor, sceneContent } = await import('../../scripts/voucherScene.js')
  for (const name of ['swieta', 'prezent', 'urodziny', 'walentynki']) {
    for (const area of [{ x: 0, y: 0, w: 634, h: 630 }, { x: 0, y: 330, w: 1080, h: 500 }]) {
      const f = frameFor(name, area, { logo: 'named' })
      const c = sceneContent(name, 'named')
      const s = f.w / 2760
      near(f.x + ((c.x0 + c.x1) / 2) * s, area.x + area.w / 2, 0.01, `${name} centre x`)
      near(f.y + ((c.y0 + c.y1) / 2) * s, area.y + area.h / 2, 0.01, `${name} centre y`)
      assert.ok(f.x + c.x0 * s >= area.x && f.x + c.x1 * s <= area.x + area.w, `${name} fits across`)
      assert.ok(f.y + c.y0 * s >= area.y && f.y + c.y1 * s <= area.y + area.h, `${name} fits down`)
    }
  }
})

test('the link image centres its texts in the panel, a long name and address included', async () => {
  const event = { name: 'Międzynarodowy Półmaraton Górski Śnieżnik Jubileuszowy', date: '2027-04-18', location: 'Szklarska Poręba Dolna' }
  for (const occasion of ['swieta', 'prezent', 'urodziny', 'walentynki']) {
    const png = await renderGiftVoucherOg(event, { occasion, format: 'link', footer: 'leszy.run/events/miedzynarodowy-polmaraton-gorski-snieznik-2027/voucher' })
    const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true })
    const at = (x, y) => data.subarray((y * info.width + x) * info.channels, (y * info.width + x) * info.channels + 3)
    const panel = at(2, 2)
    const ink = (x, y) => { const p = at(x, y); return Math.abs(p[0] - panel[0]) + Math.abs(p[1] - panel[1]) + Math.abs(p[2] - panel[2]) > 60 }
    // The block above the footer (y < 558) and the footer, each: inside the panel, centred across it.
    for (const [ya, yb] of [[0, 558], [558, 630]]) {
      let [x0, y0, x1, y1] = [Infinity, Infinity, -1, -1]
      for (let y = ya; y < yb; y++) for (let x = 0; x < 560; x++) if (ink(x, y)) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y) }
      assert.ok(x0 >= 12 && x1 <= 552, `${occasion} ${ya}: ink from ${x0} to ${x1}`)
      near((x0 + x1) / 2, 283, 8, `${occasion} ${ya} centre x`)
      if (ya === 0) near((y0 + y1) / 2, 279, 14, `${occasion} block centre y`)
    }
  }
})

test('the widest letters still fit the panel, and a long address falls back to the domain', async () => {
  const event = { name: 'WWW MMMMMMMMMMMMMMMMMMM WWWWWWWWWWWWWWWWWWWW', date: '2027-04-18', location: 'MMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMM' }
  const png = await renderGiftVoucherOg(event, { occasion: 'swieta', format: 'link', footer: `leszy.run/events/${'m'.repeat(80)}/voucher` })
  const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true })
  const at = (x, y) => data.subarray((y * info.width + x) * info.channels, (y * info.width + x) * info.channels + 3)
  const panel = at(2, 2)
  let [x0, x1] = [Infinity, -1]
  for (let y = 0; y < 630; y++) {
    for (let x = 0; x < 560; x++) {
      const p = at(x, y)
      if (Math.abs(p[0] - panel[0]) + Math.abs(p[1] - panel[1]) + Math.abs(p[2] - panel[2]) > 60) { x0 = Math.min(x0, x); x1 = Math.max(x1, x) }
    }
  }
  assert.ok(x0 >= 8 && x1 <= 556, `ink from ${x0} to ${x1}`)
})
