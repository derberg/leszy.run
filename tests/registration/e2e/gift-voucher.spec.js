import crypto from 'node:crypto'
import { test, expect, ACTOR_EMAILS } from './fixtures.js'
import { admin, sessionFor } from '../helpers/stack.js'
import { lastCodeFor } from '../helpers/emailCapture.js'
import { callFn, createPublishedPaidEvent } from '../helpers/registrationFixtures.js'
import { dpayReset, payMock } from '../helpers/dpayControl.js'
import { DPAY_MOCK_PORT } from '../helpers/dpayMock.js'
import { withoutMoneyFeatures } from '../../../public/src/lib/moneyFeatures.js'

// Task 11 of the gift voucher plan: „Kup voucher w prezencie” on RA1 (GV-P1), buying through the
// purchase page /events/<slug>/voucher (GV-P2), and the `?kod=` link a voucher's QR carries (GV-P3).
// The Vite dev server starts the sale at VITE_GIFT_VOUCHERS_FROM_TEST (playwright.config.js); one tab
// moves it with sessionStorage['leszy:gift-from-test'] (giftSaleFrom, dev builds only).

const ZT = '00000000-0000-4000-8000-0000000000c1'
const BIEG = { name: 'Bieg 10 km', discipline: 'run', distanceLabel: '10 km', startTime: '10:00', capacity: 50 }
const PAY_PAGE = new RegExp(`localhost:${DPAY_MOCK_PORT}\\/pay\\/`)
// GV-C1 (gift-voucher-confirm.test.js): a 3-consonant event prefix and two groups of four.
const CODE_RE = /^[B-DF-HJ-NP-TV-XZ]{3}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/
const BUTTON = { name: 'Kup voucher w prezencie' }
const DAY_MS = 24 * 3600 * 1000
const isoDay = (offsetDays) => new Date(Date.now() + offsetDays * DAY_MS).toISOString().slice(0, 10)
const buyerEmail = (tag) => `gift-${tag}-${crypto.randomBytes(4).toString('hex')}@test.local`

let owner

async function enableGiftVouchers(eventId, days = 30) {
  const { error } = await admin().from('registration_settings')
    .update({ gift_vouchers_enabled: true, gift_voucher_days: days }).eq('event_id', eventId)
  if (error) throw error
}

async function giftEvent(options = {}) {
  const event = await createPublishedPaidEvent(owner, { competitions: [BIEG], prices: { 'Bieg 10 km': 9900 }, ...options })
  await enableGiftVouchers(event.eventId)
  return event
}

async function codeFor(email) {
  for (let i = 0; i < 40; i++) {
    const code = await lastCodeFor(email)
    if (code) return code
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error(`no code e-mail for ${email}`)
}

test.beforeAll(async () => {
  owner = await sessionFor(ACTOR_EMAILS.owner)
  const status = await callFn('organizer-status', owner, { clubId: ZT })
  if (!status.body.data.agreementAccepted) {
    await callFn('accept-organizer-agreement', owner, { clubId: ZT, version: status.body.data.version })
  }
  await dpayReset()
})

test.describe('GV-P1 „Kup voucher w prezencie” on RA1', () => {
  test('shown on an enabled event, and it opens the purchase page', async ({ actors }) => {
    const event = await giftEvent()
    const page = await actors.viewer.newPage()
    await page.goto(`/events/${event.slug}`)
    await expect(page.getByTestId('signup-panel')).toBeVisible()
    await page.getByRole('button', BUTTON).click()
    await expect(page).toHaveURL(new RegExp(`/events/${event.slug}/voucher$`))
    await expect(page.getByRole('heading', { name: 'Voucher w prezencie' })).toBeVisible()
    await expect(page.getByTestId('gv-price')).toHaveText('99,00 zł')
    await expect(page.getByTestId('gv-valid-until')).toHaveText(/^Ważny do \d\d\.\d\d\.\d{4}$/)
  })

  test('absent with the money features off', async ({ actors }) => {
    const event = await giftEvent()
    const page = await actors.viewer.newPage()
    // /api/event as it answers with the kill switch on (withoutMoneyFeatures), since the flag itself is true.
    await page.route(/\/api\/event\?/, async (route) => {
      const res = await route.fetch()
      return route.fulfill({ response: res, json: withoutMoneyFeatures(await res.json()) })
    })
    await page.goto(`/events/${event.slug}`)
    await expect(page.getByTestId('signup-panel')).toBeVisible()
    await expect(page.getByRole('button', BUTTON)).toHaveCount(0)
    await page.goto(`/events/${event.slug}/voucher`)
    await expect(page.getByTestId('voucher-closed')).toContainText('Ten organizator nie sprzedaje voucherów.')
  })

  test('absent 6 days before the registration closes', async ({ actors }) => {
    const event = await giftEvent({ closesOn: isoDay(5) })
    const page = await actors.viewer.newPage()
    await page.goto(`/events/${event.slug}`)
    await expect(page.getByTestId('signup-panel')).toBeVisible()
    await expect(page.getByRole('button', BUTTON)).toHaveCount(0)
    await page.goto(`/events/${event.slug}/voucher`)
    await expect(page.getByTestId('voucher-closed')).toContainText('Sprzedaż voucherów jest zamknięta.')
    await expect(page.getByRole('link', { name: 'Wróć do wydarzenia' })).toHaveAttribute('href', `/events/${event.slug}`)
  })

  test('absent while the sale starts tomorrow', async ({ actors }) => {
    const event = await giftEvent()
    const page = await actors.viewer.newPage()
    const tomorrow = new Date(Date.now() + DAY_MS).toISOString()
    await page.addInitScript((from) => sessionStorage.setItem('leszy:gift-from-test', from), tomorrow)
    await page.goto(`/events/${event.slug}`)
    await expect(page.getByTestId('signup-panel')).toBeVisible()
    await expect(page.getByRole('button', BUTTON)).toHaveCount(0)
    await page.goto(`/events/${event.slug}/voucher`)
    await expect(page.getByTestId('voucher-closed')).toContainText('Sprzedaż voucherów jeszcze się nie rozpoczęła.')
  })
})

test.describe.serial('GV-P2 / GV-P3 buying a voucher, then redeeming its link', () => {
  let event, code, orderId
  const buyer = { first: 'Ola', last: 'Leśna', email: buyerEmail('buy') }

  test('GV-P2 the purchase page → the e-mail code → the dpay mock; after the IPN a voucher code is issued', async ({ actors }) => {
    event = await giftEvent()
    const page = await actors.runner.newPage()
    await page.goto(`/events/${event.slug}/voucher`)
    await expect(page.getByTestId('gv-price')).toHaveText('99,00 zł')
    const shown = (await page.getByTestId('gv-valid-until').textContent()).replace('Ważny do ', '')

    await page.getByRole('radio', { name: 'Urodziny' }).check({ force: true })
    await page.locator('#gv-dedication').fill('Sto lat, biegnij po swoje!')
    await expect(page.getByTestId('gv-dedication-count')).toHaveText('26/120')
    await page.locator('#gv-from').fill('Łukasz')
    await expect(page.getByTestId('gv-from-count')).toHaveText('6/40')
    await page.locator('#gv-first').fill(buyer.first)
    await page.locator('#gv-last').fill(buyer.last)
    await page.locator('#gv-email').fill(buyer.email)

    // Without the ticks nothing is sent.
    await page.getByTestId('gv-pay').click()
    await expect(page.getByTestId('gv-message')).toHaveText('Zaznacz wymagane zgody.')
    await page.getByRole('checkbox', { name: /regulamin serwisu LESZY\.RUN/ }).check()
    await expect(page.getByTestId('gv-forfeit')).toBeVisible()
    await page.getByRole('checkbox', { name: `Voucher ważny do ${shown}. Niewykorzystany wygasa bez zwrotu.` }).check()
    await page.getByTestId('gv-pay').click()

    await expect(page.getByTestId('code-step')).toBeVisible()
    await page.getByLabel('Kod (6 cyfr)').fill(await codeFor(buyer.email))
    await page.getByRole('button', { name: 'Zapłać' }).click()
    await expect(page).toHaveURL(PAY_PAGE)
    await expect(page.getByTestId('amount')).toHaveText('99.00')

    const { data: orders } = await admin().from('orders').select('*').eq('buyer_email', buyer.email)
    expect(orders).toHaveLength(1)
    const order = orders[0]
    orderId = order.id
    expect(order).toMatchObject({ kind: 'voucher', total: 9900, gift_occasion: 'urodziny', gift_dedication: 'Sto lat, biegnij po swoje!', gift_from: 'Łukasz' })
    const { data: acc } = await admin().from('order_acceptances').select('kind, detail').eq('order_id', orderId)
    expect(acc.map((a) => a.kind).sort()).toEqual(['gift_voucher_forfeit', 'service_regulamin'])
    // The date the buyer ticked is the one stored as the evidence.
    const ticked = acc.find((a) => a.kind === 'gift_voucher_forfeit').detail.validUntil
    const day = new Intl.DateTimeFormat('pl-PL', { timeZone: 'Europe/Warsaw', day: '2-digit', month: '2-digit', year: 'numeric' })
      .format(new Date(Date.parse(ticked) - 1))
    expect(day).toBe(shown)

    const { data: att } = await admin().from('payment_attempts').select('dpay_transaction_id, created_at')
      .eq('order_id', orderId).order('created_at', { ascending: false }).limit(1)
    await payMock(att[0].dpay_transaction_id, 'paid')
    await expect.poll(async () => {
      const { data } = await admin().from('vouchers').select('code').eq('gift_order_id', orderId)
      return data?.[0]?.code ?? null
    }, { timeout: 15_000 }).toMatch(CODE_RE)
    const { data: v } = await admin().from('vouchers').select('code').eq('gift_order_id', orderId)
    code = v[0].code
  })

  // The order page's voucher block (Task 12): the code, „Ważny do” and the gift texts, which the buyer
  // can change while the voucher is unused.
  test('GV-P2 the order page shows the code and „Ważny do”, and the dedication can be changed', async ({ browser, actors }) => {
    // Somebody else's session gets nothing of the order (order-status 404).
    const stranger = await actors.runner.newPage()
    await stranger.goto(`/zamowienie/${orderId}`)
    await expect(stranger.getByText('Nie znaleźliśmy tego zgłoszenia na Twoim koncie.')).toBeVisible()
    await expect(stranger.getByText(CODE_RE)).toHaveCount(0)

    // The buyer (the address the purchase logged in).
    const context = await browser.newContext()
    const { token } = await sessionFor(buyer.email)
    await context.addCookies([{ name: 'leszy_session', value: token, domain: 'localhost', path: '/', httpOnly: true, secure: false, sameSite: 'Lax' }])
    const page = await context.newPage()
    await page.goto(`/zamowienie/${orderId}`)
    await expect(page.getByTestId('gv-code')).toHaveText(code)
    await expect(page.getByText(CODE_RE)).toBeVisible()
    await expect(page.getByText(/Ważny do \d\d\.\d\d\.\d{4}/)).toBeVisible()
    await expect(page.getByTestId('gv-status')).toHaveText(/Aktywny/i)
    await expect(page.getByTestId('gv-dedication')).toHaveText('Sto lat, biegnij po swoje!')

    await page.getByTestId('gv-edit').click()
    await page.getByRole('radio', { name: 'Święta' }).check({ force: true })
    await page.locator('#gve-dedication').fill('Wesołych Świąt!')
    await page.locator('#gve-from').fill('')
    await page.getByTestId('gve-save').click()
    await expect(page.getByTestId('gv-dedication')).toHaveText('Wesołych Świąt!')
    await expect(page.getByTestId('gv-occasion')).toHaveText('Święta')
    await expect(page.getByTestId('gv-from')).toHaveCount(0)
    const { data } = await admin().from('orders').select('gift_occasion, gift_dedication, gift_from').eq('id', orderId)
    expect(data[0]).toEqual({ gift_occasion: 'swieta', gift_dedication: 'Wesołych Świąt!', gift_from: null })

    // „Pobierz PDF” (Task 14): built in the browser, one A5 landscape page, named after the event and code.
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('gv-pdf').click()])
    expect(download.suggestedFilename()).toBe(`voucher-${event.slug}-${code}.pdf`)
    const { readFile } = await import('node:fs/promises')
    const { PDFDocument } = await import('pdf-lib')
    const bytes = await readFile(await download.path())
    const pdf = await PDFDocument.load(bytes)
    expect(pdf.getPageCount()).toBe(1)
    const { width, height } = pdf.getPage(0).getSize()
    expect([Math.round(width), Math.round(height)]).toEqual([595, 420])
    expect(pdf.getTitle()).toMatch(/^Voucher — /)
    await expect(page.getByTestId('gv-pdf-error')).toHaveCount(0)
    await context.close()
  })

  test('GV-P3 /events/<slug>?kod=<code> opens the form with the code checked and a 0,00 zł total', async ({ actors }) => {
    const page = await actors.viewer.newPage()
    await page.goto(`/events/${event.slug}?kod=${code.toLowerCase()}`)
    // One open individual competition: straight to its form, the code carried along.
    await expect(page).toHaveURL(new RegExp(`/events/${event.slug}/zapis/${event.categoryIds[0]}\\?kod=${code}$`))
    await expect(page.getByLabel('Kod rabatowy')).toHaveValue(code)
    await expect(page.getByTestId('voucher-ok')).toHaveText(`99,00 zł − 100% (${code}) = 0,00 zł`)
  })

  test('GV-P3 with a choice of competitions: the strip names the code only, and every „Zapisz się” carries it', async ({ actors }) => {
    const two = await createPublishedPaidEvent(owner, {
      competitions: [BIEG, { ...BIEG, name: 'Bieg 5 km', distanceLabel: '5 km' }],
    })
    const page = await actors.viewer.newPage()
    await page.goto(`/events/${two.slug}?kod=${code}`)
    await expect(page.getByTestId('kod-strip')).toHaveText(`Masz kod: ${code} — wybierz konkurencję z vouchera.`)
    for (const id of two.categoryIds) {
      await expect(page.locator(`a[href="/events/${two.slug}/zapis/${id}?kod=${code}"]`).first()).toBeAttached()
    }
    // The tab keeps it: the bare event address still shows it.
    await page.goto(`/events/${two.slug}`)
    await expect(page.getByTestId('kod-strip')).toContainText(code)
  })
})

// Task 12 fix round: the order page of a voucher whose code an unpaid entry has taken, and of an
// unpaid voucher order that ended.
test.describe('GV-P4 the voucher order page: code in use, ended orders', () => {
  /** A voucher order bought through create-voucher-order by a fresh account → { orderId, session, email }. */
  async function voucherOrder(event, tag) {
    const email = buyerEmail(tag)
    const session = await sessionFor(email)
    const body = {
      slug: event.slug, categoryId: event.categoryIds[0], occasion: 'prezent',
      buyer: { firstName: 'Ola', lastName: 'Leśna', email }, serviceRegulamin: true, forfeit: true,
      displayedTotal: 9900, shownValidUntil: 'x',
    }
    // The server names its own date first (409 valid_until_changed), as the page does after a stale tick.
    const first = await callFn('create-voucher-order', session, body)
    expect(first.body.code).toBe('valid_until_changed')
    const r = await callFn('create-voucher-order', session, { ...body, shownValidUntil: first.body.validUntil })
    expect(r.status).toBe(201)
    return { orderId: r.body.data.orderId, session, email }
  }
  async function pageAs(browser, session) {
    const context = await browser.newContext()
    await context.addCookies([{ name: 'leszy_session', value: session.token, domain: 'localhost', path: '/', httpOnly: true, secure: false, sameSite: 'Lax' }])
    return { context, page: await context.newPage() }
  }

  test('a code taken by an entry awaiting payment: „Kod jest właśnie używany do zapisu.” and no edit control', async ({ browser }) => {
    const event = await giftEvent()
    const { orderId, session } = await voucherOrder(event, 'inuse')
    const { data: att } = await admin().from('payment_attempts').select('dpay_transaction_id').eq('order_id', orderId)
    await payMock(att[0].dpay_transaction_id, 'paid')
    await expect.poll(async () => {
      const { data } = await admin().from('vouchers').select('id').eq('gift_order_id', orderId)
      return data?.length ?? 0
    }, { timeout: 15_000 }).toBe(1)

    const { context, page } = await pageAs(browser, session)
    await page.goto(`/zamowienie/${orderId}`)
    await expect(page.getByTestId('gv-edit')).toBeVisible()
    // What create_order's redemption does while that entry waits for payment (gift-voucher-redeem GV-R2).
    const { error } = await admin().from('vouchers').update({ used: 1 }).eq('gift_order_id', orderId)
    if (error) throw error
    await page.reload()
    await expect(page.getByTestId('gv-status')).toHaveText(/Aktywny/i)
    await expect(page.getByTestId('gv-in-use')).toHaveText('Kod jest właśnie używany do zapisu.')
    await expect(page.getByTestId('gv-edit')).toHaveCount(0)
    // Still „aktywny”: the PDF can be downloaded. Once it is no longer active, no „Pobierz PDF”.
    await expect(page.getByTestId('gv-pdf')).toHaveText('Pobierz PDF')
    const expired = await admin().from('vouchers').update({ used: 0, holds_slot: false, expired_at: new Date().toISOString() }).eq('gift_order_id', orderId)
    if (expired.error) throw expired.error
    await page.reload()
    await expect(page.getByTestId('gv-status')).toHaveText(/Wygasły/i)
    await expect(page.getByTestId('gv-pdf')).toHaveCount(0)
    await context.close()
  })

  test('an expired voucher order on an event still selling: „Kup voucher ponownie” → the purchase page, no „Zapisz się ponownie”', async ({ browser }) => {
    const event = await giftEvent()
    const { orderId, session } = await voucherOrder(event, 'expired')
    const { error } = await admin().from('orders').update({ status: 'expired' }).eq('id', orderId)
    if (error) throw error
    const { context, page } = await pageAs(browser, session)
    await page.goto(`/zamowienie/${orderId}`)
    await expect(page.getByTestId('order-voucher-ended')).toContainText('Zamówienie wygasło')
    await expect(page.getByTestId('order-again')).toHaveCount(0)
    await expect(page.getByTestId('order-voucher-again')).toHaveAttribute('href', `/events/${event.slug}/voucher`)
    await page.getByTestId('order-voucher-again').click()
    await expect(page).toHaveURL(new RegExp(`/events/${event.slug}/voucher$`))
    await context.close()
  })

  test('a cancelled voucher order on an event no longer selling vouchers: no action at all', async ({ browser }) => {
    const event = await giftEvent()
    const { orderId, session } = await voucherOrder(event, 'cancelled')
    const cancelled = await callFn('cancel-my-order', session, { orderId })
    expect(cancelled.status).toBe(200)
    const { error } = await admin().from('registration_settings').update({ gift_vouchers_enabled: false }).eq('event_id', event.eventId)
    if (error) throw error
    const { context, page } = await pageAs(browser, session)
    await page.goto(`/zamowienie/${orderId}`)
    await expect(page.getByTestId('order-voucher-ended')).toContainText('Anulowano zamówienie vouchera na Twoją prośbę.')
    await expect(page.getByTestId('order-voucher-ended').locator('a')).toHaveCount(0)
    await expect(page.getByTestId('order-again')).toHaveCount(0)
    await context.close()
  })
})
