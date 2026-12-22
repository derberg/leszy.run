import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { PDFDocument, PDFName } from 'pdf-lib'
import fontkit from '@pdf-lib/fontkit'
import {
  buildGiftVoucherPdf, fontSafeText, giftVoucherFileName, giftVoucherUrl, layoutGiftVoucher, qrMatrix, websiteLabel,
} from '../../src/lib/giftVoucherPdf.js'
import { OCCASION_STYLES } from '../../src/lib/giftVoucherArt.js'

const file = (path) => new Uint8Array(readFileSync(new URL(`../../${path}`, import.meta.url)))
const fonts = {
  display: file('og-fonts/BarlowCondensed-ExtraBold.ttf'),
  condensed: file('og-fonts/BarlowCondensed-Bold.ttf'),
  label: file('og-fonts/Rajdhani-SemiBold.ttf'),
  body: file('og-fonts/Rajdhani-Medium.ttf'),
  italic: file('og-fonts/Lora-Italic.ttf'),
}
const artFor = (occasion) => ({
  bg: file(`public${OCCASION_STYLES[occasion].bg}`),
  stubLogo: file(`public${OCCASION_STYLES[occasion].stubLogo}`),
})

const V = {
  code: 'NBK-7Q4M-X2Z9', competition: 'Bieg 10 km', validUntil: '2027-01-19T23:00:00.000Z',
  occasion: 'prezent', dedication: 'Dla Ani — żeby w nowym sezonie biegła po swoje!', from: 'Łukasz',
}
const E = { name: 'Niebokros 2027', slug: 'niebokros-2027', eventDate: '2027-03-14', place: 'Puszcza Zielonka' }
const CAT = '0d6f1c3e-7a2b-4c1d-9e8f-123456789abc'
const U = `https://www.leszy.run/events/niebokros-2027?kod=NBK-7Q4M-X2Z9&k=${CAT}`

// Measures with the same fonts the PDF embeds.
async function measurer() {
  const doc = await PDFDocument.create()
  doc.registerFontkit(fontkit)
  const embedded = {}
  for (const [k, bytes] of Object.entries(fonts)) embedded[k] = await doc.embedFont(bytes, { subset: true })
  return (text, font, size) => embedded[font].widthOfTextAtSize(text, size)
}

for (const occasion of ['prezent', 'swieta', 'urodziny', 'walentynki']) {
  test(`builds an A5 landscape PDF for ${occasion}`, async () => {
    const bytes = await buildGiftVoucherPdf({ voucher: { ...V, occasion }, event: E, url: U, fonts, art: artFor(occasion) })
    const doc = await PDFDocument.load(bytes)
    assert.equal(doc.getPageCount(), 1)
    const { width, height } = doc.getPage(0).getSize()
    assert.ok(Math.abs(width - 595.28) < 0.5 && Math.abs(height - 419.53) < 0.5)
  })
}

test('max-length texts fit: 120-character dedication with ąćęłńóśźż, 40-character from, 80-character event name', async () => {
  const dedication = 'Zażółć gęślą jaźń, ąćęłńóśźż! '.repeat(5).slice(0, 120)
  const from = 'Łucja Żółtowska-Ćwiklińska i Mąż Grzegorz'.slice(0, 40)
  const name = 'Międzynarodowy Półmaraton Górski Śnieżnik — Łódzkie Źródła Ćwiczeń Ąę 2027 Edycja'.slice(0, 80)
  assert.equal(dedication.length, 120)
  assert.equal(from.length, 40)
  assert.equal(name.length, 80)
  const voucher = { ...V, dedication, from, competition: 'Półmaraton górski 21 km z przewyższeniem' }
  const event = { ...E, name, slug: 'miedzynarodowy-polmaraton-gorski-snieznik-2027', place: 'Szklarska Poręba, Polana Jakuszycka' }
  await buildGiftVoucherPdf({ voucher, event, url: U, fonts, art: artFor('urodziny') })

  const layout = layoutGiftVoucher({ voucher, event, url: U, measure: await measurer() })
  assert.ok(layout.lines.length > 0)
  for (const line of layout.lines) {
    assert.ok(line.width <= line.box + 1e-6, `${line.role} „${line.text}” ${line.width} > ${line.box}`)
    if (line.side === 'left') assert.ok(line.x + line.width <= layout.stubLeft, `${line.role} crosses the stub`)
  }
  assert.ok(layout.dedication.lines.length >= 1 && layout.dedication.lines.length <= 3)
  // The whole event name and the whole address: a long name wraps, a long slug gets a line of its own.
  assert.equal(layout.lines.filter(l => l.role === 'title').map(l => l.text).join(' '), name.toLocaleUpperCase('pl-PL'))
  assert.deepEqual(layout.lines.filter(l => l.role === 'site').map(l => l.text), ['leszy.run/events/', event.slug])
  // The whole dedication is kept: nothing cut with „…”.
  assert.equal(layout.dedication.lines.join(' ').replace(/^„|”$/g, ''), dedication.trim())
  // The left block does not run into the dedication.
  const top = layout.lines.filter(l => l.role === 'competition').at(-1)
  assert.ok(top.top + top.lineHeight <= layout.dedication.top)
})

test('missing dedication and from leave no gap', async () => {
  const measure = await measurer()
  const full = layoutGiftVoucher({ voucher: V, event: E, url: U, measure })
  const noDed = layoutGiftVoucher({ voucher: { ...V, dedication: null }, event: E, url: U, measure })
  const none = layoutGiftVoucher({ voucher: { ...V, dedication: '', from: '  ' }, event: E, url: U, measure })
  const fromLine = (l) => l.lines.find(x => x.role === 'from')
  assert.equal(noDed.dedication.lines.length, 0)
  // „Od kogo” moves down to where the dedication's last line was: the bottom padding.
  assert.ok(Math.abs(fromLine(noDed).top + fromLine(noDed).lineHeight - (full.height - 32)) < 1e-6)
  assert.ok(fromLine(full).top > full.dedication.top)
  assert.equal(none.lines.filter(l => l.role === 'dedication' || l.role === 'from').length, 0)
})

test('the QR encodes the voucher link: the code and its competition (?kod=…&k=…)', async () => {
  assert.equal(giftVoucherUrl('niebokros-2027', 'NBK-7Q4M-X2Z9', CAT), U)
  // Every voucher has its competition: a view without one is a bug, not a plain ?kod= link.
  assert.throws(() => giftVoucherUrl('niebokros-2027', 'NBK-7Q4M-X2Z9', null), /needs its competition/)
  const m = qrMatrix(U)
  assert.ok(m.size >= 25)
  assert.equal(m.size, m.data.length)
  const trues = m.data.flat().filter(Boolean).length
  const layout = layoutGiftVoucher({ voucher: V, event: E, url: U, measure: await measurer() })
  assert.equal(layout.qr.modules, trues)
  assert.equal(layout.qr.size, m.size)
  // Every dark module is covered by exactly one drawn rectangle.
  const covered = layout.qr.rects.reduce((s, r) => s + r.w, 0)
  assert.equal(covered, trues)
})

test('characters the fonts lack are dropped, and the PDF still builds', async () => {
  const has = new Set([...'abc ąź!'].map(c => c.codePointAt(0)))
  assert.equal(fontSafeText('ab 🎉 c❤️ ą\u0000ź!', has), 'ab c ąź!')
  const voucher = { ...V, dedication: 'Wszystkiego dobrego 🎂🎉 — biegnij ❤️ 𝓛', from: '👨‍👩‍👧 Rodzina' }
  const bytes = await buildGiftVoucherPdf({ voucher, event: { ...E, name: 'Bieg 🏃 Leszego' }, url: U, fonts, art: artFor('swieta') })
  assert.equal((await PDFDocument.load(bytes)).getPageCount(), 1)
  const layout = layoutGiftVoucher({
    voucher, event: E, url: U, measure: await measurer(),
    glyphs: { italic: new Set([...'Wszystkiego dobrego — biegnij„”'].map(c => c.codePointAt(0))), body: new Set([...'— Rodzina'].map(c => c.codePointAt(0))) },
  })
  assert.deepEqual(layout.dedication.lines, ['„Wszystkiego dobrego — biegnij”'])
  assert.equal(layout.lines.find(l => l.role === 'from').text, '— Rodzina')
})

test('metadata: the title only, nothing naming the buyer', async () => {
  const bytes = await buildGiftVoucherPdf({ voucher: V, event: E, url: U, fonts, art: artFor('prezent') })
  const doc = await PDFDocument.load(bytes, { updateMetadata: false })
  assert.equal(doc.getTitle(), 'Voucher — Niebokros 2027')
  assert.equal(doc.getAuthor(), undefined)
  assert.equal(doc.getSubject(), undefined)
  assert.equal(doc.getKeywords(), undefined)
  const info = doc.context.lookup(doc.context.trailerInfo.Info)
  assert.ok(!String(info.get(PDFName.of('Producer')) ?? '').includes('Łukasz'))
})

test('the file name is voucher-<slug>-<code>.pdf', () => {
  assert.equal(giftVoucherFileName({ code: 'NBK-7Q4M-X2Z9', event: { slug: 'niebokros-2027' } }), 'voucher-niebokros-2027-NBK-7Q4M-X2Z9.pdf')
})

const ORG = { name: 'Klub Biegowy Testowo Gmina Przykładowo Dolna', websiteUrl: 'https://www.testowo.example/', logoUrl: 'https://x.example/logo.png' }

test('the organizer under the logo: „ORGANIZATOR”, the name in at most 2 lines and the website, all inside the stub', async () => {
  const measure = await measurer()
  const layout = layoutGiftVoucher({ voucher: V, event: { ...E, organizer: ORG }, url: U, measure, logoSize: { width: 512, height: 121 } })
  const roles = layout.lines.filter(l => l.role.startsWith('organizer'))
  assert.equal(roles[0].text, 'ORGANIZATOR')
  const names = roles.filter(l => l.role === 'organizer')
  assert.ok(names.length >= 1 && names.length <= 2)
  assert.equal(names.map(l => l.text).join(' '), ORG.name)
  assert.equal(roles.at(-1).text, 'testowo.example')
  for (const l of roles) {
    assert.equal(l.side, 'stub')
    assert.ok(l.x >= layout.stubLeft && l.x + l.width <= layout.width, `${l.text} leaves the stub`)
  }
  // Logo, name, QR, code and the address in this order, none overlapping.
  const site = layout.lines.find(l => l.role === 'site')
  assert.ok(layout.logo.y + layout.logo.h < roles[0].top)
  assert.ok(roles.at(-1).top + roles.at(-1).lineHeight <= layout.qr.y)
  assert.ok(layout.qr.y + layout.qr.box <= layout.chip.y)
  assert.ok(layout.chip.y + layout.chip.h <= site.top)
  assert.ok(site.top + site.lineHeight <= layout.height - 20)
})

test('a wide organizer logo gets a low tile as wide as the column; no logo keeps the square Leszy logo', async () => {
  const measure = await measurer()
  const wide = layoutGiftVoucher({ voucher: V, event: { ...E, organizer: ORG }, url: U, measure, logoSize: { width: 512, height: 121 } })
  assert.equal(wide.logo.tile, true)
  assert.ok(Math.abs(wide.logo.w - (232 - 36)) < 1e-6, 'as wide as the column')
  assert.ok(wide.logo.h < 80, 'low')
  assert.ok(wide.logo.x >= wide.stubLeft)
  const tall = layoutGiftVoucher({ voucher: V, event: { ...E, organizer: ORG }, url: U, measure, logoSize: { width: 300, height: 600 } })
  assert.ok(Math.abs(tall.logo.h - 130) < 1e-6 && tall.logo.w < 130, 'a tall logo is 130 high at most')
  const leszy = layoutGiftVoucher({ voucher: V, event: E, url: U, measure })
  assert.deepEqual([leszy.logo.w, leszy.logo.h, leszy.logo.tile], [150, 150, false])
  assert.equal(leszy.lines.filter(l => l.role.startsWith('organizer')).length, 0)
})

test('the PDF builds with an organizer logo (PNG and JPEG) and falls back to the Leszy logo on bytes that are no image', async () => {
  const png = file('public/voucher/stub-logo-dark.png')
  const sharp = (await import('sharp')).default
  const jpg = new Uint8Array(await sharp(Buffer.from(png)).flatten({ background: '#ffffff' }).jpeg().toBuffer())
  // A logo of a size no other image has (64×16), to tell it apart from the Leszy logo (300×300).
  const club = new Uint8Array(await sharp({ create: { width: 64, height: 16, channels: 3, background: '#c00000' } }).png().toBuffer())
  const clubJpg = new Uint8Array(await sharp(Buffer.from(club)).jpeg().toBuffer())
  const imageSizes = async (bytes) => {
    const doc = await PDFDocument.load(bytes)
    const sizes = []
    for (const [, obj] of doc.context.enumerateIndirectObjects()) {
      const dict = obj?.dict
      if (dict?.get(PDFName.of('Subtype'))?.toString() === '/Image') {
        sizes.push(`${dict.get(PDFName.of('Width'))}x${dict.get(PDFName.of('Height'))}`)
      }
    }
    return sizes
  }
  for (const [organizerLogo, clubDrawn] of [[club, true], [clubJpg, true], [png, false], [new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]), false], [null, false]]) {
    const bytes = await buildGiftVoucherPdf({
      voucher: { ...V, occasion: 'swieta' }, event: { ...E, organizer: ORG }, url: U, fonts, art: { ...artFor('swieta'), organizerLogo },
    })
    const sizes = await imageSizes(bytes)
    assert.equal(sizes.includes('64x16'), clubDrawn, `club logo drawn: ${sizes}`)
    // The Leszy logo only when the club's is not drawn: one replaces the other.
    assert.equal(sizes.includes('300x300'), !clubDrawn || organizerLogo === png, `Leszy logo: ${sizes}`)
  }
})

test('with a dedication the drawing (scene PNG) is embedded on the plain background, also when no text line remains', async () => {
  const { voucherArt } = await import('../../src/lib/giftVoucherArt.js')
  for (const occasion of Object.keys(OCCASION_STYLES)) {
    const st = OCCASION_STYLES[occasion]
    for (const voucher of [{ ...V, occasion }, { ...V, occasion, dedication: '🎉🎉', from: '' }]) {
      const art = voucherArt(st, voucher)
      assert.ok(art.scene)
      const bytes = await buildGiftVoucherPdf({ voucher, event: E, url: U, fonts, art: { bg: file(`public${art.bg}`), scene: file(`public${art.scene}`), stubLogo: file(`public${st.stubLogo}`) } })
      const doc = await PDFDocument.load(bytes)
      assert.equal(doc.getPageCount(), 1)
    }
  }
  const measure = await measurer()
  const sceneSize = { width: 1000, height: 939 }
  const emoji = layoutGiftVoucher({ voucher: { ...V, dedication: '🎉🎉', from: '' }, event: E, url: U, measure, sceneSize, glyphs: { italic: new Set(), body: new Set() } })
  assert.ok(emoji.scene && emoji.scene.h > 200, 'the drawing still placed when the dedication draws no line')
})

test('websiteLabel: host and path without the scheme, www and a trailing slash; anything else is empty', () => {
  assert.equal(websiteLabel('https://www.zatyrani.pl/'), 'zatyrani.pl')
  assert.equal(websiteLabel('http://Klub.Example/biegi/'), 'klub.example/biegi')
  assert.equal(websiteLabel('https://klub.example/a?b=1#c'), 'klub.example/a')
  assert.equal(websiteLabel('javascript:alert(1)'), '')
  assert.equal(websiteLabel(null), '')
})
