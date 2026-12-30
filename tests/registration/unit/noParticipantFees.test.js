// G-76. Legal decision of 2026-10-31: nothing is payable to LESZY.RUN by a runner. A runner pays
// the organizer's price and nothing else, and LESZY.RUN invoices the organizer afterwards.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { orderAmounts } from '../../../supabase/functions/_shared/registration/money.js'
import { orderConfirmationEmail } from '../../../supabase/functions/_shared/registration/emails.js'
import { checkoutModel } from '../../../public/src/lib/checkout.js'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const RUNNER_FACING = [
  'public/src/pages/zapisy',
  'public/src/components/registration',
  'public/src/lib/checkout.js',
  'public/src/lib/eventPageModel.js',
  'public/src/lib/giftVoucherPage.js',
  'public/src/lib/shopPage.js',
  'public/src/lib/shopOrder.js',
  'public/src/lib/eventShareMeta.js',
  'public/src/lib/giftVoucherPdf.js',
  'public/src/lib/giftVoucherArt.js',
  'public/scripts/generate-voucher-og.js',
  'public/src/lib/groupDraft.js',
  'public/src/legal/runnerDataInfo.js',
  'public/src/legal/organizerAgreement.js',
  'public/src/pages/Regulamin.jsx',
  'supabase/functions/_shared/registration/emails.js',
  'supabase/functions/create-order/index.js',
  'supabase/functions/create-voucher-order/index.js',
  'supabase/functions/_shared/registration/giftVouchers.js',
  'supabase/functions/_shared/registration/giftVoucherMail.js',
  'supabase/functions/_shared/registration/shop.js',
  'supabase/functions/_shared/registration/shopMail.js',
  'supabase/functions/create-shop-order/index.js',
  'supabase/functions/_shared/registration/shopWithdrawal.js',
  'supabase/functions/withdraw-shop-order/index.js',
  'public/src/components/registration/ShopWithdrawal.jsx',
  'supabase/functions/_shared/registration/refundNotice.js',
  'supabase/functions/_shared/registration/orderFlow.js',
  'supabase/functions/_shared/registration/registrationRequest.js',
  'supabase/functions/_shared/registration/competitionChange.js',
  'supabase/functions/_shared/registration/changeCompetitionFlow.js',
  'supabase/functions/_shared/registration/moneyLive.js',
  'supabase/functions/update-voucher-gift/index.js',
  'supabase/functions/register-team/index.js',
  'supabase/functions/team-squad/index.js',
  'supabase/functions/order-status/index.js',
  'supabase/functions/_shared/registration/transferEmails.js',
  'supabase/functions/transfer-invite/index.js',
  'supabase/functions/transfer-accept/index.js',
]
const FORBIDDEN = /wspieram|nie tym razem|wesprzesz|wspierasz|wsparci|obsługa płatności|opłat\p{L}* za obsług|doliczamy/iu

function filesUnder(path) {
  if (statSync(path).isFile()) return [path]
  return readdirSync(path).flatMap((name) => filesUnder(join(path, name)))
}

test('G-76 the guard itself catches every form of the wording, in any case', () => {
  for (const s of ['Wspieram', 'WSPIERAM', 'nie tym razem', 'Obsługa płatności dpay', 'obsługa płatności',
    'Opłata za obsługę płatności', 'opłaty za obsługę', 'Wsparcie LESZY.RUN', 'wsparcie', 'dobrowolnym wsparciu', 'Do płatności doliczamy']) {
    assert.match(s, FORBIDDEN, s)
  }
  assert.doesNotMatch('Płatność obsługuje dpay', FORBIDDEN)
})

test('G-76 no runner-facing page, e-mail or refusal words a charge payable to LESZY.RUN', () => {
  const hits = RUNNER_FACING.flatMap((p) => filesUnder(join(ROOT, p)))
    .filter((f) => FORBIDDEN.test(readFileSync(f, 'utf8')))
    .map((f) => relative(ROOT, f))
  assert.deepEqual(hits, [])
})

test('G-76 the total is the sum of the entry prices, for one person, a family and a free entry', () => {
  for (const entryPrices of [[6000], [6000, 4000, 2000], [0], [0, 3333], [1], [99_999_998, 1]]) {
    const sum = entryPrices.reduce((a, b) => a + b, 0)
    assert.deepEqual(orderAmounts({ entryPrices }), { entryTotal: sum, extrasTotal: 0, donation: 0, total: sum })
    const m = checkoutModel({ entryPrices })
    assert.equal(m.displayedTotal, sum)
    assert.equal(m.payDisabled, false)
  }
})

test('G-76 extras and a donation are the only things added to the entries', () => {
  assert.equal(orderAmounts({ entryPrices: [6000, 2000], extrasTotal: 500, donation: 2000 }).total, 10500)
})

test('G-76 a stale client sending supportChoice changes nothing', () => {
  const a = orderAmounts({ entryPrices: [6000] })
  assert.deepEqual(orderAmounts({ entryPrices: [6000], supportChoice: true }), a)
  assert.deepEqual(orderAmounts({ entryPrices: [6000], supportChoice: null }), a)
})

test('G-76 the payment e-mail has the entry fees and the total, and no other amount', () => {
  const mail = orderConfirmationEmail({
    event: { name: 'Bieg', slug: 'bieg', eventDate: '2027-05-01', place: 'Las' },
    order: { id: 'o1', entryTotal: 8000, total: 8000, paidTransactionId: 't1', paidAt: '2027-01-01T10:00:00Z' },
    lines: [],
    organizer: { name: 'Klub' },
    orderUrl: null,
  })
  assert.deepEqual(mail.text.match(/\d+,\d\d zł/g), ['80,00 zł', '80,00 zł']) // the entries, then „Razem”
})
