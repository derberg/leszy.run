import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { ART_KEEP_OUT, OCCASION_STYLES } from '../../src/lib/giftVoucherArt.js'
import { GIFT_OCCASIONS } from '../../../supabase/functions/_shared/registration/giftVouchers.js'

const PUBLIC_DIR = fileURLToPath(new URL('../../public/', import.meta.url))
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

// Width and height from the IHDR chunk, which always follows the 8-byte signature.
function pngSize(path) {
  const buf = readFileSync(PUBLIC_DIR + path.replace(/^\//, ''))
  assert.ok(buf.subarray(0, 8).equals(PNG_MAGIC), `${path} is not a PNG`)
  assert.equal(buf.toString('ascii', 12, 16), 'IHDR')
  return [buf.readUInt32BE(16), buf.readUInt32BE(20)]
}

describe('OCCASION_STYLES', () => {
  it('has exactly the gift occasions', () => {
    assert.deepEqual(Object.keys(OCCASION_STYLES).sort(), [...GIFT_OCCASIONS].sort())
  })

  for (const occasion of GIFT_OCCASIONS) {
    it(`${occasion}: the background is a 1190×839 PNG and the stub logo a 300×300 PNG`, () => {
      const s = OCCASION_STYLES[occasion]
      assert.deepEqual(pngSize(s.bg), [1190, 839])
      assert.deepEqual(pngSize(s.stubLogo), [300, 300])
    })
  }
})

// ---------------------------------------------------------------- the overlays keep off the text
// (coordinator 2026-12-21: confetti was drawn over the dedication and „Od kogo”)

const inside = (r, z) => r.x >= z.x && r.y >= z.y && r.x + r.w <= z.x + z.w && r.y + r.h <= z.y + z.h

async function measurer() {
  const { PDFDocument } = await import('pdf-lib')
  const fontkit = (await import('@pdf-lib/fontkit')).default
  const doc = await PDFDocument.create()
  doc.registerFontkit(fontkit)
  const font = (f) => new Uint8Array(readFileSync(new URL(`../../og-fonts/${f}`, import.meta.url)))
  const files = { display: 'BarlowCondensed-ExtraBold.ttf', condensed: 'BarlowCondensed-Bold.ttf', label: 'Rajdhani-SemiBold.ttf', body: 'Rajdhani-Medium.ttf', italic: 'Lora-Italic.ttf' }
  const embedded = {}
  for (const [k, f] of Object.entries(files)) embedded[k] = await doc.embedFont(font(f), { subset: true })
  return (text, f, size) => embedded[f].widthOfTextAtSize(text, size)
}

// Texts of every length up to the limits, narrow and wide letters, short and long words.
function samples(max, words) {
  const out = []
  for (const w of words) {
    let s = ''
    while (s.length < max) {
      s = s ? `${s} ${w}` : w
      out.push(s.slice(0, max).trim())
    }
  }
  return [...new Set(out)].filter(Boolean)
}

describe('ART_KEEP_OUT: where the PDF draws text, the code panel and the QR', () => {
  it('holds every text line, for every length of dedication, „Od kogo”, event name and facts', async () => {
    const { layoutGiftVoucher } = await import('../../src/lib/giftVoucherPdf.js')
    const measure = await measurer()
    const ZONE_OF = { kicker: 'title', title: 'title', competition: 'title', dedication: 'dedication', from: 'from' }
    const zone = (role) => ART_KEEP_OUT.find((z) => z.name === (ZONE_OF[role] ?? 'stub'))
    const dedications = samples(120, ['Sto lat!', 'WWW MMM', 'ił', 'Zażółć gęślą jaźń', 'Najserdeczniejszegożyczeniabiegowe'])
    const froms = samples(40, ['Ola', 'WWMMWWMM', 'Łucja Żółtowska-Ćwiklińska'])
    const names = samples(80, ['Bieg', 'WMWMWMWM', 'Międzynarodowy Półmaraton'])
    const facts = ['Bieg dzieci 1 km', 'Półmaraton górski 21 km z przewyższeniem i podbiegami na szczyt']
    let checked = 0
    const check = (voucher, event) => {
      const layout = layoutGiftVoucher({ voucher, event, url: 'https://www.leszy.run/events/x?kod=NBK-7Q4M-X2Z9', measure })
      for (const l of layout.lines) {
        const r = { x: l.x, y: l.top, w: l.side === 'left' ? l.box : l.width, h: l.lineHeight }
        assert.ok(inside(r, zone(l.role)), `${l.role} „${l.text}” ${JSON.stringify(r)} outside ${zone(l.role).name}`)
        checked++
      }
      for (const r of [layout.logo, { x: layout.qr.x, y: layout.qr.y, w: layout.qr.box, h: layout.qr.box }, layout.chip]) {
        assert.ok(inside({ x: r.x, y: r.y, w: r.w, h: r.h }, zone('stub')), JSON.stringify(r))
      }
    }
    const base = { code: 'NBK-7Q4M-X2Z9', competition: 'Bieg 10 km', validUntil: '2027-01-19T23:00:00.000Z', occasion: 'urodziny' }
    const ev = { name: 'Niebokros 2027', slug: 'niebokros-2027', eventDate: '2027-03-14', place: 'Puszcza Zielonka' }
    for (const d of dedications) for (const f of [froms[0], froms.at(-1)]) check({ ...base, dedication: d, from: f }, ev)
    for (const f of froms) check({ ...base, dedication: dedications.at(-1), from: f }, ev)
    for (const n of names) for (const c of facts) check({ ...base, competition: c }, { ...ev, name: n, place: 'Szklarska Poręba, Polana Jakuszycka' })
    assert.ok(checked > 1000)
  })

  // The large watermark (bg-<occasion>.png) is used only without a dedication and „Od kogo”, the
  // small one (bg-<occasion>-tekst.png) with them: its overlay must keep out of every zone.
  for (const occasion of GIFT_OCCASIONS) {
    for (const variant of ['large', 'small']) {
      it(`${occasion} (${variant} watermark): no piece of the overlay paints inside a keep-out zone`, async () => {
        const sharp = (await import('sharp')).default
        const { overlaySvg } = await import('../../scripts/voucherArtLayers.js')
        const { overlayAt, textWatermarkBox } = await import('../../scripts/voucherScene.js')
        const W = 800
        const H = 564
        const overlay = variant === 'large' ? overlaySvg(occasion, 1) : overlayAt(occasion, textWatermarkBox(occasion, 1))
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${overlay}</svg>`
        const { data, info } = await sharp(Buffer.from(svg)).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
        const zones = variant === 'large' ? ART_KEEP_OUT.filter((z) => z.name === 'title' || z.name === 'stub') : ART_KEEP_OUT
        const hits = []
        for (const z of zones) {
          for (let y = Math.max(0, Math.floor(z.y)); y < Math.min(info.height, Math.ceil(z.y + z.h)); y++) {
            for (let x = Math.max(0, Math.floor(z.x)); x < Math.min(info.width, Math.ceil(z.x + z.w)); x++) {
              if (data[(y * info.width + x) * 4 + 3] > 0) { hits.push(`${z.name} at ${x},${y}`); break }
            }
            if (hits.length > 20) break
          }
        }
        assert.deepEqual(hits, [])
      })
    }
  }

  it('the small watermark\'s drawing lies between the title and the dedication, under no text', async () => {
    const { sceneContent, textWatermarkBox } = await import('../../scripts/voucherScene.js')
    for (const occasion of GIFT_OCCASIONS) {
      const f = textWatermarkBox(occasion, 1)
      const c = sceneContent(occasion, 'named')
      const s = f.w / 2760
      const box = { x: f.x + c.x0 * s, y: f.y + c.y0 * s, w: (c.x1 - c.x0) * s, h: (c.y1 - c.y0) * s }
      for (const z of ART_KEEP_OUT) {
        const apart = box.x + box.w <= z.x || z.x + z.w <= box.x || box.y + box.h <= z.y || z.y + z.h <= box.y
        assert.ok(apart, `${occasion}: ${JSON.stringify(box)} overlaps ${z.name}`)
      }
    }
  })

  it('the PDF takes the small watermark when the voucher has a dedication or „Od kogo”', async () => {
    const { voucherBackground } = await import('../../src/lib/giftVoucherArt.js')
    const st = OCCASION_STYLES.swieta
    assert.equal(voucherBackground(st, { dedication: '', from: '  ' }), st.bg)
    assert.equal(voucherBackground(st, {}), st.bg)
    assert.equal(voucherBackground(st, { dedication: 'Sto lat!' }), st.bgText)
    assert.equal(voucherBackground(st, { from: 'Ania' }), st.bgText)
    for (const o of Object.values(OCCASION_STYLES)) {
      for (const path of [o.bg, o.bgText]) assert.ok(readFileSync(PUBLIC_DIR + path.slice(1)).length > 0, path)
    }
  })
})
