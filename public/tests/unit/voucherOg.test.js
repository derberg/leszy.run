import { test } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { renderGiftVoucherOg, voucherOgOccasion } from '../../scripts/generate-voucher-og.js'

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
