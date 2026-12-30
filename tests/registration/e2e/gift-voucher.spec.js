import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { test, expect, ACTOR_EMAILS } from './fixtures.js'
import { opensAtTop } from './screen.js'
import { admin, sessionFor } from '../helpers/stack.js'
import { lastCodeFor, messagesTo } from '../helpers/emailCapture.js'
import { callFn, createPublishedPaidEvent } from '../helpers/registrationFixtures.js'
import { dpayRefunds, dpayReset, payMock } from '../helpers/dpayControl.js'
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

test('G-98 390 px: the price changes between the code and the order → the form comes back with the refusal on the screen', async ({ actors }) => {
  const event = await giftEvent()
  const page = await actors.runner.newPage()
  await page.setViewportSize({ width: 390, height: 700 })
  await page.route('**/auth-request-code', (r) => r.fulfill({ json: { data: { sent: true } } }))
  await page.route('**/create-voucher-order', (r) => r.fulfill({ status: 409, json: { error: 'Cena się zmieniła.', code: 'price_changed', total: 10900 } }))
  await page.goto(`/events/${event.slug}/voucher`)
  await page.locator('#gv-first').fill('Ola')
  await page.locator('#gv-last').fill('Leśna')
  await page.locator('#gv-email').fill(buyerEmail('refused'))
  await page.getByRole('checkbox', { name: /regulamin serwisu LESZY\.RUN/ }).check()
  await page.getByRole('checkbox', { name: /wygasa bez zwrotu/ }).check()
  await page.getByTestId('gv-pay').click()
  await opensAtTop(page, 'Sprawdź skrzynkę')
  await page.getByLabel('Kod (6 cyfr)').fill('123456')
  await page.getByRole('button', { name: 'Zapłać' }).click()
  await expect(page.getByTestId('gv-message')).toHaveText('Cena się zmieniła.')
  await expect(page.getByTestId('gv-message')).toBeInViewport({ ratio: 1 })
})

test.describe.serial('GV-P2 / GV-P3 buying a voucher, then redeeming its link', () => {
  let event, code, orderId
  const buyer = { first: 'Ola', last: 'Leśna', email: buyerEmail('buy') }

  test('GV-P2 the purchase page → the e-mail code → the dpay mock; after the IPN a voucher code is issued', async ({ actors }) => {
    event = await giftEvent()
    const page = await actors.runner.newPage()
    await page.setViewportSize({ width: 390, height: 700 })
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

    await opensAtTop(page, 'Sprawdź skrzynkę')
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
    await expect(stranger.getByText('Nie znaleźliśmy tego zamówienia na Twoim koncie.')).toBeVisible()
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
    // „Link do zapisu z voucherem (kod wpisany)”: the voucher link with its competition, and the plain event page beside it.
    await expect(page.getByTestId('gv-sign-up')).toHaveAttribute('href', `/events/${event.slug}?kod=${code}&k=${event.categoryIds[0]}`)
    await expect(page.getByTestId('gv-sign-up')).toHaveText('Link do zapisu z voucherem (kod wpisany)')
    await expect(page.getByTestId('order-event-link')).toHaveAttribute('href', `/events/${event.slug}`)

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

  test('GV-P3 a hand-typed /events/<slug>?kod=<code> (no k): RA1 with the strip, no redirect, check-voucher not asked; no form is pre-filled', async ({ actors }) => {
    const page = await actors.viewer.newPage()
    let checks = 0
    await page.route('**/edge/check-voucher', (route) => { checks++; return route.continue() })
    await page.goto(`/events/${event.slug}?kod=${code.toLowerCase()}`)
    // One open individual competition, and still no jump: only a link with its competition (&k=) opens a form.
    await expect(page.getByTestId('kod-strip')).toHaveText(`Masz kod: ${code} — wybierz konkurencję z vouchera.`)
    await expect(page.getByTestId('signup-panel')).toBeVisible()
    await page.waitForTimeout(500)
    await expect(page).toHaveURL(new RegExp(`/events/${event.slug}$`), 'the address bar drops the code once the tab keeps it')
    expect(checks).toBe(0)
    // „Zapisz się” carries no code. A code kept without its competition (k) pre-fills no form (final
    // review Minor 4): the runner types it, and nothing is checked on the form's load.
    await expect(page.locator('a[href*="kod="]')).toHaveCount(0)
    await page.locator(`a[href="/events/${event.slug}/zapis/${event.categoryIds[0]}"]`).first().click()
    await expect(page).toHaveURL(new RegExp(`/events/${event.slug}/zapis/${event.categoryIds[0]}$`))
    await expect(page.getByLabel('Kod rabatowy')).toHaveValue('')
    await page.waitForTimeout(500)
    expect(checks).toBe(0)
  })

  test('GV-P3 with a choice of competitions: the strip names the code only, and no „Zapisz się” carries it', async ({ actors }) => {
    const two = await createPublishedPaidEvent(owner, {
      competitions: [BIEG, { ...BIEG, name: 'Bieg 5 km', distanceLabel: '5 km' }],
    })
    const page = await actors.viewer.newPage()
    await page.goto(`/events/${two.slug}?kod=${code}`)
    await expect(page.getByTestId('kod-strip')).toHaveText(`Masz kod: ${code} — wybierz konkurencję z vouchera.`)
    for (const id of two.categoryIds) {
      await expect(page.locator(`a[href="/events/${two.slug}/zapis/${id}"]`).first()).toBeAttached()
    }
    await expect(page.locator('a[href*="kod="]')).toHaveCount(0)
    await expect(page).toHaveURL(new RegExp(`/events/${two.slug}$`))
    // The tab keeps it: the bare event address still shows it.
    await page.goto(`/events/${two.slug}`)
    await expect(page.getByTestId('kod-strip')).toContainText(code)
  })

  test('GV-P3k the voucher link with its competition (&k=) opens that form among several, code filled in, 0,00 zł', async ({ actors }) => {
    const two = await giftEvent({
      competitions: [BIEG, { ...BIEG, name: 'Bieg 5 km', distanceLabel: '5 km' }],
      prices: { 'Bieg 10 km': 9900, 'Bieg 5 km': 9900 },
    })
    const categoryId = two.categoryIds[1]
    const voucher = paidVoucherInNode(two, { categoryId, email: buyerEmail('k-link'), displayedTotal: 9900 })
    const page = await actors.viewer.newPage()
    await page.goto(`/events/${two.slug}?kod=${voucher.code}&k=${categoryId}`)
    await expect(page).toHaveURL(new RegExp(`/events/${two.slug}/zapis/${categoryId}$`))
    await expect(page.getByLabel('Kod rabatowy')).toHaveValue(voucher.code)
    await expect(page.getByTestId('voucher-ok')).toHaveText(`99,00 zł − 100% (${voucher.code}) = 0,00 zł`)
    // The link replaces itself in the history: „back” returns to where the visitor came from, not to the link.
    await page.goBack()
    await expect(page).toHaveURL('about:blank')

    // The tab keeps the code with its competition: the other competition's form is not pre-filled and
    // asks check-voucher nothing (final review Minor 4); its own form still is.
    let checks = 0
    await page.route('**/edge/check-voucher', (route) => { checks++; return route.continue() })
    await page.goto(`/events/${two.slug}/zapis/${two.categoryIds[0]}`)
    await expect(page.getByLabel('Kod rabatowy')).toHaveValue('')
    await page.waitForTimeout(500)
    expect(checks).toBe(0)
    await page.goto(`/events/${two.slug}/zapis/${categoryId}`)
    await expect(page.getByLabel('Kod rabatowy')).toHaveValue(voucher.code)

    // A `k` the page does not list (hidden, or not this event's): RA1 with the strip, no guess.
    const other = await actors.viewer.newPage()
    await other.goto(`/events/${two.slug}?kod=${voucher.code}&k=00000000-0000-4000-8000-000000000000`)
    await expect(other.getByTestId('kod-strip')).toHaveText(`Masz kod: ${voucher.code} — wybierz konkurencję z vouchera.`)
    await expect(other).toHaveURL(new RegExp(`/events/${two.slug}$`))
  })

  test('GV-P3k one open competition and an unknown k: RA1 with the strip, no guess, check-voucher not asked', async ({ actors }) => {
    const one = await giftEvent()
    const voucher = paidVoucherInNode(one, { categoryId: one.categoryIds[0], email: buyerEmail('k-unknown'), displayedTotal: 9900 })
    const page = await actors.viewer.newPage()
    let checks = 0
    await page.route('**/edge/check-voucher', (route) => { checks++; return route.continue() })
    await page.goto(`/events/${one.slug}?kod=${voucher.code}&k=00000000-0000-4000-8000-000000000000`)
    await expect(page.getByTestId('kod-strip')).toHaveText(`Masz kod: ${voucher.code} — wybierz konkurencję z vouchera.`)
    await expect(page.getByTestId('signup-panel')).toBeVisible()
    await page.waitForTimeout(500)
    await expect(page).toHaveURL(new RegExp(`/events/${one.slug}$`))
    expect(checks).toBe(0)
  })

  test('GV-P3s the code leaves the address bar once the tab keeps it; with sessionStorage off the address and the links keep it, so the form still gets it', async ({ actors }) => {
    // Kept: the form opened straight with ?kod= (an old bookmark) keeps it for the tab and drops it too.
    const page = await actors.viewer.newPage()
    await page.goto(`/events/${event.slug}/zapis/${event.categoryIds[0]}?kod=${code}&z=1`)
    await expect(page.getByLabel('Kod rabatowy')).toHaveValue(code)
    await expect(page).toHaveURL(new RegExp(`/events/${event.slug}/zapis/${event.categoryIds[0]}\\?z=1$`))
    expect(await page.evaluate((key) => window.sessionStorage.getItem(key), `leszy:kod:${event.slug}`)).toBe(code)

    // Storage off: nothing would carry the code to the form, so the address and „Zapisz się” keep it.
    const off = await actors.viewer.newPage()
    await off.addInitScript(() => {
      Storage.prototype.setItem = function setItem() { throw new Error('storage off') }
    })
    await off.goto(`/events/${event.slug}?kod=${code}`)
    await expect(off.getByTestId('kod-strip')).toHaveText(`Masz kod: ${code} — wybierz konkurencję z vouchera.`)
    await expect(off).toHaveURL(new RegExp(`/events/${event.slug}\\?kod=${code}$`))
    await off.locator(`a[href="/events/${event.slug}/zapis/${event.categoryIds[0]}?kod=${code}"]`).first().click()
    await expect(off.getByLabel('Kod rabatowy')).toHaveValue(code)
  })
})

// Task 12 fix round: the order page of a voucher whose code an unpaid entry has taken, and of an
// unpaid voucher order that ended.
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

test.describe('GV-P4 the voucher order page: code in use, ended orders', () => {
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
    await expect(page.getByTestId('gv-how-to')).toContainText('otwiera link poniżej albo kod QR z PDF-u i zapisuje się bez opłaty')
    // What create_order's redemption does while that entry waits for payment (gift-voucher-redeem GV-R2).
    const { error } = await admin().from('vouchers').update({ used: 1 }).eq('gift_order_id', orderId)
    if (error) throw error
    await page.reload()
    await expect(page.getByTestId('gv-status')).toHaveText(/Aktywny/i)
    await expect(page.getByTestId('gv-in-use')).toHaveText('Kod jest właśnie używany do zapisu.')
    await expect(page.getByTestId('gv-how-to')).toHaveCount(0)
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

/**
 * A paid gift voucher (helpers/giftVouchers.js paidVoucher: create_voucher_order, an attempt, its
 * confirmation) → the vouchers row. Run in plain Node: Playwright's loader reads the shared ESM modules
 * that helper imports as CommonJS (as cart.spec.js does for pricing.js).
 */
function paidVoucherInNode(event, opts) {
  const helper = fileURLToPath(new URL('../helpers/giftVouchers.js', import.meta.url))
  const script = `const { paidVoucher } = await import(${JSON.stringify(helper)}); const r = await paidVoucher(${JSON.stringify(event)}, ${JSON.stringify(opts)}); process.stdout.write(JSON.stringify(r.voucher)); process.exit(0)`
  return JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }))
}

// Final review #1: the voucher's held place is its holder's. A competition whose last free place a gift
// voucher holds is „Brak miejsc” for everyone else, but that voucher's link (`?kod=…&k=…`, checked by
// check-voucher, holdsPlace) opens it, and the holder registers at 0 zł into the held place.
test.describe('GV-P5 a competition full of held places', () => {
  test('capacity 1 held by a voucher: the voucher link holder registers at 0 zł; without the code, or with a hand-typed ?kod= without k, it stays full', async ({ actors }) => {
    const event = await giftEvent({ competitions: [{ ...BIEG, capacity: 1 }] })
    const [categoryId] = event.categoryIds
    const voucher = paidVoucherInNode(event, { categoryId, email: buyerEmail('held'), displayedTotal: 9900 })
    const counts = async () => {
      const { data } = await admin().from('competitions').select('taken, held').eq('category_id', categoryId).single()
      return data
    }
    expect(await counts()).toEqual({ taken: 0, held: 1 })

    // Without the code the competition is full: no link, no form.
    const plain = await actors.viewer.newPage()
    await plain.goto(`/events/${event.slug}`)
    await expect(plain.getByTestId('signup-panel')).toContainText('Brak miejsc')
    await expect(plain.locator(`a[href^="/events/${event.slug}/zapis/${categoryId}"]`)).toHaveCount(0)
    await plain.goto(`/events/${event.slug}/zapis/${categoryId}`)
    await expect(plain.getByText('Zapisy na tę konkurencję są zamknięte.')).toBeVisible()
    await expect(plain.getByTestId('registration-submit')).toBeDisabled()

    // The link with its competition (&k=) opens the held place's form too, after check-voucher.
    const withK = await actors.viewer.newPage()
    await withK.goto(`/events/${event.slug}?kod=${voucher.code}&k=${categoryId}`)
    await expect(withK).toHaveURL(new RegExp(`/events/${event.slug}/zapis/${categoryId}$`))
    // Back on the bare event page (the form's „Zawody”), the tab still knows the link's competition: its held place stays open.
    await withK.goto(`/events/${event.slug}`)
    await expect(withK.getByTestId('kod-strip')).toContainText(voucher.code)
    await expect(withK.getByTestId('signup-panel')).toContainText('Miejsce z vouchera')
    await withK.close()

    // A hand-typed ?kod= without k: the strip, the competition still „Brak miejsc”, no redirect, check-voucher not asked.
    const typed = await actors.viewer.newPage()
    let typedChecks = 0
    await typed.route('**/edge/check-voucher', (route) => { typedChecks++; return route.continue() })
    await typed.goto(`/events/${event.slug}?kod=${voucher.code}`)
    await expect(typed.getByTestId('kod-strip')).toHaveText(`Masz kod: ${voucher.code} — wybierz konkurencję z vouchera.`)
    await expect(typed.getByTestId('signup-panel')).toContainText('Brak miejsc')
    await typed.waitForTimeout(500)
    await expect(typed).toHaveURL(new RegExp(`/events/${event.slug}$`))
    expect(typedChecks).toBe(0)
    await typed.close()

    // check-voucher never answers: the placeholder shows while it waits, and after the 8 s timeout the
    // check counts as not run (like a 429), so the held place opens and create_order decides.
    const hung = await actors.viewer.newPage()
    await hung.route('**/edge/check-voucher', () => {})
    await hung.goto(`/events/${event.slug}?kod=${voucher.code}&k=${categoryId}`)
    await expect(hung.getByTestId('kod-opening-form')).toBeVisible()
    await expect(hung.getByTestId('registration-event-page')).toHaveCount(0)
    await expect(hung).toHaveURL(new RegExp(`/events/${event.slug}/zapis/${categoryId}$`), { timeout: 15_000 })
    await hung.close()

    // The holder's link goes straight to the form, the code accepted, the place open; the holder registers.
    const page = await actors.viewer.newPage()
    await page.route(/tile\.openstreetmap\.org|unpkg\.com/, (route) => route.fulfill({ status: 204, body: '' }))
    await page.goto(`/events/${event.slug}?kod=${voucher.code}&k=${categoryId}`)
    await expect(page).toHaveURL(new RegExp(`/events/${event.slug}/zapis/${categoryId}$`))
    await expect(page.getByTestId('voucher-ok')).toHaveText(`99,00 zł − 100% (${voucher.code}) = 0,00 zł`)
    await expect(page.getByText('Zapisy na tę konkurencję są zamknięte.')).toHaveCount(0)

    const email = buyerEmail('holder')
    await page.locator('#p-first').fill('Ola')
    await page.locator('#p-last').fill('Leśna')
    await page.locator('#p-birth').fill('1990-04-12')
    await page.getByRole('button', { name: 'Kobieta', exact: true }).click()
    await page.locator('#p-email').fill(email)
    await page.locator('#p-phone').fill('600100200')
    const boxes = page.getByTestId('consents').getByRole('checkbox')
    for (let i = 0; i < await boxes.count(); i++) await boxes.nth(i).check()
    await page.getByTestId('registration-submit').click()
    await expect(page.getByTestId('code-step')).toBeVisible()
    await page.getByLabel('Kod (6 cyfr)').fill(await codeFor(email))
    await page.getByRole('button', { name: 'Dalej' }).click()
    await expect(page.getByTestId('checkout')).toBeVisible()
    await expect(page.getByTestId('checkout-total')).toHaveText(/Razem\s*0,00 zł/)
    await page.getByTestId('pay').click()
    await expect(page).toHaveURL(/\/zamowienie\//)

    await expect.poll(counts, { timeout: 15_000 }).toEqual({ taken: 1, held: 0 })
    const { data: regs } = await admin().from('registrations').select('status, voucher_id').eq('email', email)
    expect(regs).toEqual([{ status: 'confirmed', voucher_id: voucher.id }])
    // The spent code is no longer kept for the tab.
    expect(await page.evaluate((key) => window.sessionStorage.getItem(key), `leszy:kod:${event.slug}`)).toBeNull()

    // Somebody without the code still finds it full.
    const later = await actors.viewer.newPage()
    await later.goto(`/events/${event.slug}`)
    await expect(later.getByTestId('signup-panel')).toContainText('Brak miejsc')
  })

  test('check-voucher throttled (429): the voucher link holder still reaches the open form and create-order decides (0 zł); once the place is taken it stays full', async ({ actors }) => {
    const event = await giftEvent({ competitions: [{ ...BIEG, capacity: 1 }] })
    const [categoryId] = event.categoryIds
    const voucher = paidVoucherInNode(event, { categoryId, email: buyerEmail('held429'), displayedTotal: 9900 })
    const counts = async () => {
      const { data } = await admin().from('competitions').select('taken, held').eq('category_id', categoryId).single()
      return data
    }
    const throttle = (route) => route.fulfill({ status: 429, contentType: 'application/json', headers: { 'retry-after': '3600' },
      body: JSON.stringify({ error: 'Zbyt wiele prób. Spróbuj ponownie później.' }) })
    let checks = 0

    const page = await actors.viewer.newPage()
    await page.route(/tile\.openstreetmap\.org|unpkg\.com/, (route) => route.fulfill({ status: 204, body: '' }))
    await page.route('**/edge/check-voucher', (route) => { checks++; return throttle(route) })
    await page.goto(`/events/${event.slug}?kod=${voucher.code}&k=${categoryId}`)
    await expect(page).toHaveURL(new RegExp(`/events/${event.slug}/zapis/${categoryId}$`))
    await expect(page.getByTestId('voucher-note')).toHaveText('Zbyt wiele prób. Spróbuj ponownie później.')
    await expect(page.getByText('Zapisy na tę konkurencję są zamknięte.')).toHaveCount(0)
    expect(checks).toBeGreaterThanOrEqual(2)

    const email = buyerEmail('holder429')
    await page.locator('#p-first').fill('Ola')
    await page.locator('#p-last').fill('Leśna')
    await page.locator('#p-birth').fill('1990-04-12')
    await page.getByRole('button', { name: 'Kobieta', exact: true }).click()
    await page.locator('#p-email').fill(email)
    await page.locator('#p-phone').fill('600100200')
    const boxes = page.getByTestId('consents').getByRole('checkbox')
    for (let i = 0; i < await boxes.count(); i++) await boxes.nth(i).check()
    await expect(page.getByTestId('registration-submit')).toBeEnabled()
    await page.getByTestId('registration-submit').click()
    await expect(page.getByTestId('code-step')).toBeVisible()
    await page.getByLabel('Kod (6 cyfr)').fill(await codeFor(email))
    await page.getByRole('button', { name: 'Dalej' }).click()
    await expect(page.getByTestId('checkout')).toBeVisible()
    // RA4 could not apply the code; create-order does and answers with its price.
    await expect(page.getByTestId('checkout-total')).toHaveText(/Razem\s*99,00 zł/)
    await page.getByTestId('pay').click()
    await expect(page.getByRole('alert')).toHaveText('Cena się zmieniła. Sprawdź podsumowanie.')
    await expect(page.getByTestId('checkout-total')).toHaveText(/Razem\s*0,00 zł/)
    await page.getByTestId('pay').click()
    await expect(page).toHaveURL(/\/zamowienie\//)
    await expect.poll(counts, { timeout: 15_000 }).toEqual({ taken: 1, held: 0 })
    const { data: regs } = await admin().from('registrations').select('status, voucher_id').eq('email', email)
    expect(regs).toEqual([{ status: 'confirmed', voucher_id: voucher.id }])

    // Genuinely full now (taken 1 of 1): the same link, still throttled, opens nothing.
    const again = await actors.viewer.newPage()
    await again.route('**/edge/check-voucher', throttle)
    await again.goto(`/events/${event.slug}?kod=${voucher.code}&k=${categoryId}`)
    await expect(again.getByTestId('signup-panel')).toContainText('Brak miejsc')
    await again.goto(`/events/${event.slug}/zapis/${categoryId}?kod=${voucher.code}`)
    await expect(again.getByText('Zapisy na tę konkurencję są zamknięte.')).toBeVisible()
    await expect(again.getByTestId('registration-submit')).toBeDisabled()
  })
})

// GV-KID2 (owner decision 2026-12-21): a voucher for a kids competition. Its link opens the kids form on
// „Nie startuję” (the guardian is the buyer and registers nobody of their own) with the code on the
// child's card, person 2; the guardian fills both and the child is registered at 0 zł into the held place.
test.describe('GV-KID2 the voucher link of a kids competition', () => {
  for (const width of [390, 1440]) {
    test(`${width} px: the form opens on the guardian with „Nie startuję”, the code on the child's card; the child is registered at 0 zł`, async ({ actors }) => {
      const event = await giftEvent({
        competitions: [BIEG, { name: 'Bieg dzieci 1 km', discipline: 'run', distanceLabel: '1 km', startTime: '09:00', capacity: 1, maxAge: 15, isKids: true }],
        prices: { 'Bieg 10 km': 9900, 'Bieg dzieci 1 km': 2500 },
      })
      const kids = event.categoryIds[1]
      const voucher = paidVoucherInNode(event, { categoryId: kids, email: buyerEmail('kids'), displayedTotal: 2500 })
      const counts = async () => (await admin().from('competitions').select('taken, held').eq('category_id', kids).single()).data
      expect(await counts()).toEqual({ taken: 0, held: 1 })

      const page = await actors.viewer.newPage()
      await page.setViewportSize({ width, height: 900 })
      await page.route(/tile\.openstreetmap\.org|unpkg\.com/, (route) => route.fulfill({ status: 204, body: '' }))
      await page.goto(`/events/${event.slug}?kod=${voucher.code}&k=${kids}`)
      await expect(page).toHaveURL(new RegExp(`/events/${event.slug}/zapis/${kids}$`))
      // Card 1 is the guardian, not a runner: no birth date, „Dalej · osoba 2”.
      await expect(page.getByTestId('not-running')).toBeChecked()
      await expect(page.locator('#p-birth')).toHaveCount(0)
      await expect(page.getByTestId('voucher-ok')).toHaveCount(0)
      await expect(page.getByTestId('person-done')).toHaveText('Dalej · osoba 2')
      const guardian = buyerEmail('guardian')
      await page.locator('#p-first').fill('Ola')
      await page.locator('#p-last').fill('Leśna')
      await page.locator('#p-email').fill(guardian)
      await page.locator('#p-phone').fill('600100200')
      await page.getByTestId('person-done').click()

      // Person 2 is the child, in the kids competition, the code applied to the held place.
      await expect(page.locator('#p2-first')).toBeFocused()
      await expect(page.locator('#p2-competition')).toHaveValue(kids)
      await expect(page.locator('#p2-voucher')).toHaveValue(voucher.code)
      await expect(page.getByTestId('voucher-ok')).toHaveText(`25,00 zł − 100% (${voucher.code}) = 0,00 zł`)
      await page.locator('#p2-first').fill('Zosia')
      await page.locator('#p2-last').fill('Leśna')
      await page.locator('#p2-birth').fill('2016-05-05')
      await expect(page.getByTestId('person-card')).toHaveAttribute('data-variant', 'minor')
      await page.locator('[aria-labelledby="p2-gender-label"]').getByRole('button', { name: 'Dziewczynka', exact: true }).click()
      await page.locator('#p2-phone').fill('600100200')
      await page.getByTestId('guardian-consent').check()
      await page.getByTestId('person-done').click()
      const boxes = page.getByTestId('consents').getByRole('checkbox')
      for (let i = 0; i < await boxes.count(); i++) await boxes.nth(i).check()
      if (width === 390) {
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
      }
      await page.getByTestId('registration-submit').click()
      await expect(page.getByTestId('code-step')).toBeVisible()
      await page.getByLabel('Kod (6 cyfr)').fill(await codeFor(guardian))
      await page.getByRole('button', { name: 'Dalej' }).click()
      await expect(page.getByTestId('checkout')).toBeVisible()
      await expect(page.getByTestId('checkout-total')).toHaveText(/Razem\s*0,00 zł/)
      await page.getByTestId('pay').click()
      await expect(page).toHaveURL(/\/zamowienie\//)

      await expect.poll(counts, { timeout: 15_000 }).toEqual({ taken: 1, held: 0 })
      const { data: regs } = await admin().from('registrations')
        .select('status, voucher_id, email, guardian_email, first_name, price').eq('event_id', event.eventId)
      expect(regs).toEqual([{ status: 'confirmed', voucher_id: voucher.id, email: null, guardian_email: guardian, first_name: 'Zosia', price: 0 }])
    })
  }
})

/** The organizer's view of a gift code PRE-XXXX-XXXX (maskGiftCode, server-side): NBK-••••-••RM. */
const masked = (code) => `${code.slice(0, 3)}-••••-••${code.slice(-2)}`

// The organizer's Płatności: the sold gift vouchers list sits inside „Vouchery na prezent”, under the
// switch, not in a card of its own below „Kody rabatowe”; it stays there after selling is switched
// off, and is absent while none is sold.
test.describe('GV-O1p Płatności: the sold vouchers inside „Vouchery na prezent”', () => {
  test('listed under the switch, kept with selling switched off, absent when none sold', async ({ actors }) => {
    const event = await giftEvent()
    const categoryId = event.categoryIds[0]
    const voucher = paidVoucherInNode(event, { categoryId, email: buyerEmail('panel'), displayedTotal: 9900 })
    const page = await actors.owner.newPage()
    await page.goto(`/klub/zatyrani-test/wydarzenia/${event.eventId}/platnosci`)
    const settings = page.getByTestId('gift-voucher-settings')
    const list = settings.getByTestId('gift-vouchers')
    await expect(list).toBeVisible()
    await expect(list.getByRole('heading', { name: 'Sprzedane vouchery' })).toBeVisible()
    await expect(list.getByTestId(/^gift-voucher-(row|card)$/).filter({ visible: true })).toContainText([masked(voucher.code)])
    await expect(page.getByTestId('gift-vouchers')).toHaveCount(1)
    await expect(page.getByTestId('vouchers').getByTestId('gift-vouchers')).toHaveCount(0)
    await expect(page.getByText('Vouchery prezentowe')).toHaveCount(0)
    // The organizer never sees the full code (owner decision 2026-12-21, masked on the server).
    await expect(page.locator('body')).not.toContainText(voucher.code)

    const { error } = await admin().from('registration_settings').update({ gift_vouchers_enabled: false }).eq('event_id', event.eventId)
    if (error) throw error
    await page.reload()
    await expect(settings.getByTestId('gift-vouchers-enabled')).not.toBeChecked()
    await expect(settings.getByTestId('gift-vouchers').getByTestId(/^gift-voucher-(row|card)$/).filter({ visible: true })).toContainText([masked(voucher.code)])

    const none = await giftEvent()
    await page.goto(`/klub/zatyrani-test/wydarzenia/${none.eventId}/platnosci`)
    await expect(page.getByTestId('gift-vouchers-enabled')).toBeChecked()
    await expect(page.getByTestId('vouchers')).toBeVisible()
    await expect(page.getByTestId('gift-vouchers')).toHaveCount(0)
  })
  test('GV-O1r ⋯ „Zwróć wpłatę” on a sold voucher: the dialog refunds it, the list reloads „zwrócony”, the notice reads', async ({ actors }) => {
    await dpayReset()
    const event = await giftEvent()
    const { orderId } = await voucherOrder(event, 'refund')
    const { data: att } = await admin().from('payment_attempts').select('dpay_transaction_id').eq('order_id', orderId)
    await payMock(att[0].dpay_transaction_id, 'paid')
    let code
    await expect.poll(async () => {
      const { data } = await admin().from('vouchers').select('code').eq('gift_order_id', orderId)
      code = data?.[0]?.code
      return Boolean(code)
    }, { timeout: 15_000 }).toBe(true)

    const page = await actors.owner.newPage()
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto(`/klub/zatyrani-test/wydarzenia/${event.eventId}/platnosci`)
    const list = page.getByTestId('gift-voucher-settings').getByTestId('gift-vouchers')
    const row = list.getByTestId('gift-voucher-row').filter({ hasText: masked(code) })
    await expect(row).toContainText(/aktywny/i)
    await row.getByTestId('gift-voucher-menu').click()
    await page.getByRole('menuitem', { name: 'Zwróć wpłatę' }).click()
    const dialog = page.getByRole('dialog', { name: 'Zwróć wpłatę' })
    await dialog.getByLabel(/^Kwota zwrotu/).fill('99,00')
    await dialog.getByRole('button', { name: /^Zwróć 99,00 zł/ }).click()
    await expect(dialog).toHaveCount(0)
    await expect(list.getByTestId('gifts-notice')).toHaveText(`Zwrócono 99,00 zł — Voucher ${masked(code)}.`)
    await expect(row).toContainText(/zwrócony/i)
    await expect(row.getByTestId('gift-voucher-menu')).toHaveCount(0)
    expect((await dpayRefunds()).map((r) => r.grosze)).toEqual([9900])
  })

  test('GV-O1m ⋯ „Wyślij przypomnienie” at 390 px: confirm, notice, the last reminder in the next confirm, 429 within 24 h', async ({ actors }) => {
    const event = await giftEvent()
    const buyer = buyerEmail('remind')
    const voucher = paidVoucherInNode(event, { categoryId: event.categoryIds[0], email: buyer, displayedTotal: 9900 })
    const page = await actors.owner.newPage()
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`/klub/zatyrani-test/wydarzenia/${event.eventId}/platnosci`)
    const list = page.getByTestId('gift-voucher-settings').getByTestId('gift-vouchers')
    const card = list.getByTestId('gift-voucher-card').filter({ hasText: masked(voucher.code) })
    await card.getByTestId('gift-voucher-menu').click()
    await expect(page.getByRole('menuitem')).toHaveText(['Wyślij przypomnienie', 'Zwróć wpłatę'])
    await page.getByRole('menuitem', { name: 'Wyślij przypomnienie' }).click()
    const dialog = page.getByRole('dialog', { name: 'Wyślij przypomnienie' })
    await expect(dialog).toContainText('Wyślij przypomnienie do kupującego?')
    await expect(dialog.getByTestId('remind-gift-last')).toHaveCount(0)
    const send = dialog.getByRole('button', { name: 'Wyślij', exact: true })
    const box = await send.boundingBox()
    expect(box.height).toBeLessThan(60) // one line
    await send.click()
    await expect(dialog).toHaveCount(0)
    await expect(list.getByTestId('gifts-notice')).toHaveText(`Wysłano przypomnienie — Voucher ${masked(voucher.code)}.`)
    await expect.poll(async () => (await messagesTo(buyer)).filter((m) => m.subject.startsWith('Przypomnienie: voucher')).length,
      { timeout: 15_000 }).toBe(1)

    // The next confirm names the day of the last one; the server refuses a second within 24 h.
    await card.getByTestId('gift-voucher-menu').click()
    await page.getByRole('menuitem', { name: 'Wyślij przypomnienie' }).click()
    await expect(dialog.getByTestId('remind-gift-last')).toHaveText(/^OSTATNIO: \d{2}\.\d{2}\.\d{4}$/)
    await dialog.getByRole('button', { name: 'Wyślij', exact: true }).click()
    await expect(dialog.getByRole('alert')).toContainText('wysłano w ciągu ostatnich 24 godzin')
  })

  test('GV-O1f an event on free pricing since (every voucher expired): the card keeps the sold list and its ⋯, without the switch', async ({ actors }) => {
    const event = await giftEvent()
    const categoryId = event.categoryIds[0]
    const voucher = paidVoucherInNode(event, { categoryId, email: buyerEmail('free'), displayedTotal: 9900 })
    // The voucher expired (the hold released, as expire_gift_vouchers does); with nothing in use,
    // registration_competition_in_use no longer locks the pricing mode, so the event may go free.
    const exp = await admin().from('vouchers').update({ holds_slot: false, expired_at: new Date().toISOString() }).eq('id', voucher.id)
    if (exp.error) throw exp.error
    const held = await admin().from('competitions').update({ held: 0 }).eq('category_id', categoryId)
    if (held.error) throw held.error
    const free = await admin().from('registration_settings').update({ pricing_mode: 'free', gift_vouchers_enabled: false }).eq('event_id', event.eventId)
    if (free.error) throw free.error

    const page = await actors.owner.newPage()
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto(`/klub/zatyrani-test/wydarzenia/${event.eventId}/platnosci`)
    const card = page.getByTestId('gift-voucher-settings')
    await expect(card.getByRole('heading', { name: 'Vouchery na prezent' })).toBeVisible()
    await expect(card.getByTestId('gift-vouchers-enabled')).toHaveCount(0)
    await expect(card.getByTestId('gift-voucher-rule')).toHaveCount(0)
    const row = card.getByTestId('gift-voucher-row').filter({ hasText: masked(voucher.code) })
    await expect(row).toContainText(/wygasły/i)
    await expect(row.getByTestId('gift-voucher-menu')).toBeVisible()
  })
})
