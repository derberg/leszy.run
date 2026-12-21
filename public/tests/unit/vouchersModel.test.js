import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { refundCancelsEntry } from '../../src/lib/entriesModel.js'
import { giftRefundRow, giftVoucherView, voucherRequest, voucherView } from '../../src/lib/vouchersModel.js'

// Płatności „Kody rabatowe” (A6, Plan 7 task 9b): one row of organizer-vouchers' list as the table
// shows it, and the form as the request organizer-vouchers takes.

const voucher = (over = {}) => ({
  id: 'v', code: 'BIEGACZ15', percent: 15, used: 3, maxUses: 50, validUntil: '2027-11-30',
  partner: { id: 'p', name: 'Sklep Biegacz' }, categoryIds: [], note: null, disabled: false, ...over,
})

describe('voucherView', () => {
  const today = '2027-11-01'
  it('Rabat, Użycia, Partner and Ważny do as the columns show them', () => {
    assert.deepEqual(voucherView(voucher(), { today }), {
      id: 'v', code: 'BIEGACZ15', discount: '−15%', uses: '3 / 50', partner: 'Sklep Biegacz', validUntil: '30.11.2027',
      state: null, canDisable: true, canDelete: false,
    })
  })
  it('no partner and no end date read „—”; an unused code can be deleted', () => {
    const v = voucherView(voucher({ partner: null, validUntil: null, used: 0 }), { today })
    assert.deepEqual([v.partner, v.validUntil, v.canDelete], ['—', '—', true])
  })
  it('the state of a code nobody can use any more', () => {
    assert.equal(voucherView(voucher({ disabled: true }), { today }).state, 'WYŁĄCZONY')
    assert.equal(voucherView(voucher({ disabled: true }), { today }).canDisable, false)
    assert.equal(voucherView(voucher({ used: 50 }), { today }).state, 'WYKORZYSTANY')
    assert.equal(voucherView(voucher({ validUntil: '2027-10-31' }), { today }).state, 'WYGASŁ')
    assert.equal(voucherView(voucher({ validUntil: today }), { today }).state, null, 'valid through the whole day')
  })
})

describe('voucherRequest', () => {
  it('„+ Kod”: numbers as numbers, blanks as null, the code as typed (the server normalizes it)', () => {
    assert.deepEqual(voucherRequest({ code: ' biegacz15 ', percent: '15', maxUses: '50', validUntil: '', partnerId: '', categoryIds: [] }), {
      code: 'biegacz15', percent: 15, maxUses: 50, validUntil: null, partnerId: null, categoryIds: [],
    })
  })
  it('an empty code is left out, so the server generates one', () => {
    assert.ok(!('code' in voucherRequest({ code: '', percent: '10', maxUses: '1' })))
  })
  it('a value that is not a whole number goes as typed, so the server names the field', () => {
    assert.equal(voucherRequest({ percent: '12,5', maxUses: '1' }).percent, '12,5')
  })
  it('„Wygeneruj kody”: n and the prefix; no code and no limit (generated codes are single-use)', () => {
    assert.deepEqual(voucherRequest({ n: '20', prefix: 'radio', percent: '10', validUntil: '2027-11-30', partnerId: 'p', categoryIds: ['c'] }, { generate: true }), {
      n: 20, prefix: 'radio', percent: 10, validUntil: '2027-11-30', partnerId: 'p', categoryIds: ['c'],
    })
  })
})

describe('giftVoucherView', () => {
  const gift = (over = {}) => ({
    id: 'g', code: 'ABCD2345', competition: 'Bieg 9 km', buyerName: 'Ola Leśna', paid: 9900,
    paidAt: '2027-01-11T23:30:00.000Z', validUntil: '2027-02-10', status: 'aktywny', lineId: 'l', refunded: 0, refundable: true, ...over,
  })

  it('the row as the list shows it: amount in złoty, dates DD.MM.RRRR (payment on its Warsaw day)', () => {
    assert.deepEqual(giftVoucherView(gift()), {
      id: 'g', code: 'ABCD2345', competition: 'Bieg 9 km', buyer: 'Ola Leśna', paid: '99,00 zł',
      paidAt: '12.01.2027', validUntil: '10.02.2027', status: 'AKTYWNY', active: true, refundable: true,
      remindable: false, lastReminder: null,
    })
  })
  it('„Wyślij przypomnienie”: only when the server says remindable; the last reminder on its Warsaw day', () => {
    const v = giftVoucherView(gift({ remindable: true, lastReminderAt: '2027-01-20T23:30:00.000Z' }))
    assert.deepEqual([v.remindable, v.lastReminder], [true, '21.01.2027'])
    assert.equal(giftVoucherView(gift({ remindable: 'yes' })).remindable, false)
  })
  it('maps every status word', () => {
    const words = ['aktywny', 'wykorzystany', 'wygasły', 'zwrócony'].map((status) => giftVoucherView(gift({ status })))
    assert.deepEqual(words.map((w) => w.status), ['AKTYWNY', 'WYKORZYSTANY', 'WYGASŁY', 'ZWRÓCONY'])
    assert.deepEqual(words.map((w) => w.active), [true, false, false, false])
  })
  it('an erased buyer name and a missing date read „—”; refundable only with a line', () => {
    const v = giftVoucherView(gift({ buyerName: null, paidAt: null, lineId: null }))
    assert.deepEqual([v.buyer, v.paidAt, v.refundable], ['—', '—', false])
  })
  it('the refund dialog\'s row: the voucher line only, refunded to the buyer; no entry to cancel unless redeemed', () => {
    assert.deepEqual(giftRefundRow(gift({ refunded: 1000 })), {
      id: null, name: 'Voucher ABCD2345', competition: 'Bieg 9 km', paidAmount: 9900, refundUnconfirmed: 0,
      lines: [{ id: 'l', kind: 'voucher', amount: 9900, refunded: 1000, gift: false }],
    })
    assert.equal(giftRefundRow(gift({ status: 'wykorzystany', refunded: 0 })).lines[0].gift, false, 'no entry known: no cancel')
  })
  it('a redeemed voucher: „i anuluj zgłoszenie” only when the entry\'s paid surcharge is back too', () => {
    const redeemed = (entryLines) => gift({ status: 'wykorzystany', entryLines, entryRefundUnconfirmed: 0 })
    const full = { l: 9900 } // the whole voucher line
    const withSurcharge = giftRefundRow(redeemed([
      { id: 'e', kind: 'entry', amount: 0, refunded: 0 }, { id: 's', kind: 'surcharge', amount: 2000, refunded: 0 },
    ]))
    assert.equal(refundCancelsEntry(withSurcharge, full), false)
    const plain = giftRefundRow(redeemed([{ id: 'e', kind: 'entry', amount: 0, refunded: 0 }]))
    assert.equal(refundCancelsEntry(plain, full), true)
  })
})
