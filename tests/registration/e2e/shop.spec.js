import crypto from 'node:crypto'
import { test, expect, ACTOR_EMAILS } from './fixtures.js'
import { opensAtTop } from './screen.js'
import { png } from './png.js'
import { admin, resetThrottle, sessionFor } from '../helpers/stack.js'
import { lastCodeFor, messagesTo } from '../helpers/emailCapture.js'
import { callFn, createPublishedPaidEvent } from '../helpers/registrationFixtures.js'
import { dpayMode, dpayReset, payMock } from '../helpers/dpayControl.js'
import { DPAY_MOCK_PORT } from '../helpers/dpayMock.js'
import { expireNow, minutesFromNow, one, orderOf, rows, rpc, runnerEmail, setSettings } from '../helpers/orders.js'

// The extras shop's page /events/<slug>/sklep and its link on the race page. What matters most: a buyer
// sees before choosing and before paying that the order is picked up on site and nothing is shipped.
// The shop is live here through the local test switch. Playwright loads the Deno-side modules as
// CommonJS, so nothing here imports supabase/functions/_shared.

const ZT = '00000000-0000-4000-8000-0000000000c1'
const PAY_PAGE = new RegExp(`localhost:${DPAY_MOCK_PORT}\\/pay\\/`)
const LINK = 'Kup koszulkę lub gadżet bez zapisu (odbiór na miejscu)'
const EMPTY = 'W sklepiku nie ma teraz nic do kupienia.'
const PRODUCER = { producer_name: 'Szwalnia Sp. z o.o.', producer_address: 'ul. Krawiecka 1, 44-100 Gliwice', producer_email: 'gpsr@szwalnia.example' }

const db = () => admin()
/** A Warsaw calendar day `days` from today, as YYYY-MM-DD. */
const day = (days) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Warsaw' }).format(new Date(minutesFromNow(days * 1440)))
const longDay = (iso) => new Intl.DateTimeFormat('pl-PL', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(`${iso}T12:00:00Z`))
const dotted = (iso) => iso.split('-').reverse().join('.')

let owner

test.beforeAll(async () => {
  owner = await sessionFor(ACTOR_EMAILS.owner)
  const status = await callFn('organizer-status', owner, { clubId: ZT })
  if (!status.body.data.agreementAccepted) {
    await callFn('accept-organizer-agreement', owner, { clubId: ZT, version: status.body.data.version })
  }
  await dpayReset()
})
test.beforeEach(() => resetThrottle())

/** One extra on sale in the shop, with a picture → { id, variants: { [label]: id } }. */
async function product(event, { name = 'Koszulka 2027', price = 8000, stock = { S: 0, M: 3, L: 20 }, ...over } = {}) {
  const image = await callFn('upload-registration-file', owner, {
    eventId: event.eventId, kind: 'extra', dataUrl: `data:image/png;base64,${png().toString('base64')}`, fileName: 'produkt.png',
  })
  expect(image.status, JSON.stringify(image.body)).toBe(201)
  const { data } = await db().from('extras').insert({
    event_id: event.eventId, name, price, order_until: day(20), description: 'Bawełna organiczna, krój prosty.',
    image_upload_id: image.body.data.uploadId, shop_enabled: true, ...PRODUCER, ...over,
  }).select('id').single().throwOnError()
  const variants = {}
  for (const [i, [label, n]] of Object.entries(stock).entries()) {
    const v = await db().from('extra_variants').insert({ extra_id: data.id, label, stock: n, sort_order: i }).select('id').single().throwOnError()
    variants[label] = v.data.id
  }
  return { id: data.id, variants }
}

/** A race whose sign-up opens tomorrow (the shop does not wait for it), with a shirt and a mug in the shop. */
async function shopRace(options = {}) {
  const event = await createPublishedPaidEvent(owner, {
    opensOn: day(1), office: { sameAsEvent: true, hours: [{ date: day(29), from: '17:00', to: '20:00' }, { date: day(30), from: '07:00', to: '09:30' }] }, ...options,
  })
  const shirt = await product(event)
  const mug = await product(event, { name: 'Kubek', price: 3500, stock: { Kubek: 5 }, sort_order: 2 })
  return { ...event, shirt, mug, shop: `/events/${event.slug}/sklep` }
}

async function contextFor(browser, email, options = {}) {
  const context = await browser.newContext(options)
  const { token } = await sessionFor(email)
  await context.addCookies([{ name: 'leszy_session', value: token, domain: 'localhost', path: '/', httpOnly: true, secure: false, sameSite: 'Lax' }])
  return context
}

const card = (page, name) => page.getByTestId('shop-product').filter({ has: page.getByRole('heading', { name }) })
const more = (page, name) => page.getByRole('button', { name: `Więcej sztuk: ${name}`, exact: true })
const less = (page, name) => page.getByRole('button', { name: `Mniej sztuk: ${name}`, exact: true })
const pickupTick = (page) => page.getByRole('checkbox', { name: /^Rozumiem, że zamówienie odbiorę tylko na miejscu/ })
const serviceTick = (page) => page.getByRole('checkbox', { name: /Regulamin serwisu/ })
const pay = (page) => page.getByTestId('shop-pay')

async function fillBuyer(page, email, { first = 'Ola', last = 'Leśna' } = {}) {
  await page.getByLabel('Imię').fill(first)
  await page.getByLabel('Nazwisko').fill(last)
  await page.getByLabel('E-mail').fill(email)
}

/** No sideways scroll, and no button whose label wraps or overflows. */
async function fits(page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0)
  expect(await page.locator('main button:visible').evaluateAll((els) => els.filter((e) => {
    const range = document.createRange()
    range.selectNodeContents(e)
    return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size > 1 || e.scrollWidth > e.clientWidth + 1
  }).map((e) => e.textContent))).toEqual([])
}

for (const [width, height] of [[390, 844], [1280, 800]]) {
  test(`SH-89 ${width} px: „Tylko odbiór na miejscu”, „Nie wysyłamy zamówień.”, the place, days and hours on the first screen, above the first product`, async ({ actors }) => {
    const race = await shopRace()
    const page = await actors.viewer.newPage()
    await page.setViewportSize({ width, height })
    await page.goto(`/events/${race.slug}`)
    await page.getByRole('link', { name: LINK }).click()
    await expect(page).toHaveURL(new RegExp(`${race.shop}$`))

    const box = page.getByTestId('pickup-box')
    await expect(box).toBeInViewport({ ratio: 1 })
    await expect(box.getByRole('heading', { name: 'Tylko odbiór na miejscu' })).toBeInViewport({ ratio: 1 })
    const never = box.getByText('Nie wysyłamy zamówień.', { exact: true })
    await expect(never).toBeInViewport({ ratio: 1 })
    expect(await never.evaluate((e) => Number.parseFloat(getComputedStyle(e).fontSize))).toBeGreaterThanOrEqual(16)
    const place = 'Nieborowice'
    for (const text of [place, `${longDay(day(29))}, 17:00–20:00`, `${longDay(day(30))}, 07:00–09:30`]) await expect(box).toContainText(text)
    // The products start on the first screen, below the box.
    const first = page.getByTestId('shop-product').first()
    await expect(first).toBeInViewport()
    const [b, p] = [await box.boundingBox(), await first.boundingBox()]
    expect(b.y + b.height).toBeLessThanOrEqual(p.y)
    expect(await page.evaluate(() => window.scrollY)).toBe(0)

    // The same words beside the total, and the tick names the place and the date.
    const summary = page.getByTestId('shop-summary')
    await expect(summary).toContainText('Tylko odbiór na miejscu. Nie wysyłamy zamówień.')
    await expect(summary.getByTestId('pickup-details')).toHaveText(await box.getByTestId('pickup-details').textContent())
    await expect(page.getByText(`Rozumiem, że zamówienie odbiorę tylko na miejscu (${place}, ${dotted(race.eventDate)}) i że nie będzie wysłane.`)).toBeVisible()

    await expect(page).toHaveTitle(/^Sklepik — /)
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', 'noindex, follow')
    await fits(page)
  })
}

test('SH-90 390 px, no session: two sizes and a mug → the code step → dpay → the order page; the ticks and the pickup shown are stored', async ({ browser }) => {
  const race = await shopRace()
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } })
  const page = await context.newPage()
  await page.goto(race.shop)
  await expect(pay(page)).toBeDisabled()
  await expect(pickupTick(page)).not.toBeChecked()
  await expect(serviceTick(page)).not.toBeChecked()

  // „Producent i bezpieczeństwo” folds open.
  const shirt = card(page, 'Koszulka 2027')
  await expect(shirt.getByText('ul. Krawiecka 1, 44-100 Gliwice')).toBeHidden()
  await shirt.getByText('Producent i bezpieczeństwo').click()
  await expect(shirt.getByText('ul. Krawiecka 1, 44-100 Gliwice')).toBeVisible()

  await more(page, 'Koszulka 2027, M').click()
  await shirt.getByRole('button', { name: 'Dodaj inny wariant' }).click()
  await expect(shirt.getByTestId('shop-row')).toHaveCount(2)
  await more(page, 'Koszulka 2027, L').click()
  await more(page, 'Kubek').click()
  await expect(page.getByTestId('shop-lines').getByRole('listitem')).toHaveText([/Koszulka 2027, M × 1\s*80,00 zł/, /Koszulka 2027, L × 2\s*160,00 zł/, /Kubek × 1\s*35,00 zł/])
  await expect(page.getByTestId('shop-total')).toHaveText('275,00 zł')
  await expect(pay(page)).toHaveText('Zamawiam i płacę 275,00 zł')
  const email = runnerEmail('sklep')
  await fillBuyer(page, email)
  await pickupTick(page).check()
  await serviceTick(page).check()
  await fits(page)
  await pay(page).click()

  await opensAtTop(page, 'Sprawdź skrzynkę')
  await expect(page.getByTestId('shop-code-pickup')).toHaveText('Tylko odbiór na miejscu. Nie wysyłamy zamówień.')
  await expect(page.getByTestId('code-step')).not.toContainText(/zgłoszeni|zapisu/)
  await fits(page)
  let code = null
  await expect.poll(async () => { code = await lastCodeFor(email); return code }, { timeout: 15_000 }).toBeTruthy()
  await page.getByLabel('Kod (6 cyfr)').fill(code)
  await page.getByRole('button', { name: 'Zamawiam i płacę 275,00 zł' }).click()
  await expect(page).toHaveURL(PAY_PAGE)
  await expect(page.getByTestId('amount')).toHaveText('275.00')

  const [order] = await rows('orders', { buyer_email: email })
  expect(order).toMatchObject({ kind: 'shop', total: 27500, entry_total: 0, buyer_name: 'Ola Leśna' })
  expect((await rows('order_lines', { order_id: order.id })).map((l) => [l.extra_variant_id, l.qty]).sort()).toEqual([
    [race.shirt.variants.M, 1], [race.shirt.variants.L, 2], [race.mug.variants.Kubek, 1]].sort())
  const acceptances = await rows('order_acceptances', { order_id: order.id })
  expect(acceptances.map((a) => a.kind).sort()).toEqual(['pickup_only', 'service_regulamin'])
  const { detail } = acceptances.find((a) => a.kind === 'pickup_only')
  expect(detail).toMatchObject({ place: 'Nieborowice', date: race.eventDate })
  expect(detail.hours).toHaveLength(2)
  expect(await rows('registrations', { event_id: race.eventId })).toHaveLength(0)

  // Leaving dpay's page unpaid, and paying: the order page opens either way.
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goBack()
  await expect(page).toHaveURL(new RegExp(`/zamowienie/${order.id}$`))
  await expect(page.getByTestId('shop-order-pending')).toContainText('275,00 zł')
  await payMock((await one('payment_attempts', { order_id: order.id })).dpay_transaction_id, 'paid')
  await expect.poll(async () => (await orderOf(order.id)).status, { timeout: 15_000 }).toBe('paid')
  await page.goto(`/zamowienie/${order.id}`)
  await expect(page.getByTestId('shop-order-paid')).toContainText('275,00 zł')
  expect(errors).toEqual([])
  await expect.poll(async () => (await messagesTo(email)).filter((m) => JSON.stringify(m).includes('Odbiór na miejscu — ')).length, { timeout: 15_000 }).toBe(1)
  await context.close()
})

test('SH-91 390 px: nothing is sent without the pickup tick, the regulamin or the buyer, and the first error is on the screen', async ({ browser }) => {
  const race = await shopRace()
  const email = runnerEmail('sklep')
  const context = await contextFor(browser, email, { viewport: { width: 390, height: 844 } })
  const page = await context.newPage()
  let sent = 0
  await page.route(/\/edge\/(create-shop-order|auth-request-code)/, (r) => { sent++; return r.abort() })
  await page.goto(race.shop)
  // The session's address is filled in.
  await expect(page.getByLabel('E-mail')).toHaveValue(email)
  await more(page, 'Kubek').click()
  await pay(page).click()
  await expect(page.getByTestId('shop-first-error')).toBeInViewport({ ratio: 1 })
  await expect(page.getByLabel('Imię')).toBeFocused()

  await fillBuyer(page, email)
  await serviceTick(page).check()
  await pay(page).click()
  await expect(page.getByTestId('shop-pickup-tick-error')).toHaveText('Zaznacz, że odbierzesz zamówienie na miejscu.')
  await expect(page.getByTestId('shop-pickup-tick-error')).toBeInViewport({ ratio: 1 })
  await expect(pickupTick(page)).toBeFocused()
  await expect(pickupTick(page)).toHaveAccessibleDescription('Zaznacz, że odbierzesz zamówienie na miejscu.')

  await pickupTick(page).check()
  await expect(page.getByTestId('shop-pickup-tick-error')).toHaveCount(0)
  await serviceTick(page).uncheck()
  await pay(page).click()
  await expect(page.getByTestId('shop-service-tick-error')).toBeInViewport({ ratio: 1 })
  expect(sent).toBe(0)
  await context.close()
})

test('SH-92 the club changes the price, then the pickup, while the shop is open: the new value is shown, the tick is empty again, the cart stays', async ({ browser }) => {
  const race = await shopRace()
  const email = runnerEmail('sklep')
  const context = await contextFor(browser, email, { viewport: { width: 390, height: 844 } })
  const page = await context.newPage()
  await page.goto(race.shop)
  await more(page, 'Koszulka 2027, M').click()
  await more(page, 'Koszulka 2027, M').click()
  await fillBuyer(page, email)
  await pickupTick(page).check()
  await serviceTick(page).check()

  await db().from('extras').update({ price: 9000 }).eq('id', race.shirt.id).throwOnError()
  await pay(page).click()
  const message = page.getByTestId('shop-message')
  await expect(message).toHaveText('Cena się zmieniła. Sprawdź podsumowanie.')
  await expect(message).toBeInViewport({ ratio: 1 })
  await expect(page.getByTestId('shop-total')).toHaveText('180,00 zł')
  await expect(pay(page)).toHaveText('Zamawiam i płacę 180,00 zł')
  await expect(card(page, 'Koszulka 2027').getByTestId('shop-price')).toHaveText('90,00 zł')
  await expect(card(page, 'Koszulka 2027').getByTestId('shop-qty')).toHaveText('2')
  await expect(pickupTick(page)).not.toBeChecked()
  await expect(serviceTick(page)).toBeChecked()

  await db().from('registration_settings').update({ office_same_as_event: false, office_address: 'Hala Sportowa, ul. Długa 5, Zabrze' })
    .eq('event_id', race.eventId).throwOnError()
  await pickupTick(page).check()
  await pay(page).click()
  await expect(message).toHaveText('Miejsce, godziny lub data odbioru się zmieniły. Sprawdź je i zaznacz pole jeszcze raz.')
  await expect(message).toBeInViewport({ ratio: 1 })
  for (const id of ['pickup-box', 'shop-summary']) await expect(page.getByTestId(id)).toContainText('Hala Sportowa, ul. Długa 5, Zabrze')
  await expect(page.getByText(/odbiorę tylko na miejscu \(Hala Sportowa, ul\. Długa 5, Zabrze, /)).toBeInViewport({ ratio: 1 })
  await expect(pickupTick(page)).not.toBeChecked()
  await expect(card(page, 'Koszulka 2027').getByTestId('shop-qty')).toHaveText('2')
  expect(await rows('orders', { buyer_email: email })).toHaveLength(0)

  await pay(page).click()
  await expect(page.getByTestId('shop-pickup-tick-error')).toBeVisible()
  await pickupTick(page).check()
  await pay(page).click()
  await expect(page).toHaveURL(PAY_PAGE)
  await expect(page.getByTestId('amount')).toHaveText('180.00')
  const [order] = await rows('orders', { buyer_email: email })
  expect((await one('order_acceptances', { order_id: order.id, kind: 'pickup_only' })).detail.place).toBe('Hala Sportowa, ul. Długa 5, Zabrze')
  await context.close()
})

test('SH-92 the pickup changes between the code and the order: the form comes back with the message on the screen, and no second code is asked', async ({ browser }) => {
  const race = await shopRace()
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } })
  const page = await context.newPage()
  const email = runnerEmail('sklep')
  await page.goto(race.shop)
  await more(page, 'Kubek').click()
  await fillBuyer(page, email)
  await pickupTick(page).check()
  await serviceTick(page).check()
  await pay(page).click()
  await opensAtTop(page, 'Sprawdź skrzynkę')
  await db().from('office_hours').delete().eq('event_id', race.eventId).throwOnError()
  await db().from('office_hours').insert({ event_id: race.eventId, starts_at: `${day(30)}T06:00:00Z`, ends_at: `${day(30)}T07:00:00Z` }).throwOnError()
  let code = null
  await expect.poll(async () => { code = await lastCodeFor(email); return code }, { timeout: 15_000 }).toBeTruthy()
  await page.getByLabel('Kod (6 cyfr)').fill(code)
  await page.getByRole('button', { name: /^Zamawiam i płacę/ }).click()
  await expect(page.getByTestId('shop-message')).toBeInViewport({ ratio: 1 })
  await expect(page.getByTestId('pickup-box').getByRole('listitem')).toHaveCount(1)
  await expect(pickupTick(page)).not.toBeChecked()
  await pickupTick(page).check()
  await pay(page).click()
  await expect(page).toHaveURL(PAY_PAGE)
  await context.close()
})

test('SH-93 sold out: a variant cannot be picked, a product says „Wyprzedane”; stock gone while choosing is shown on its row', async ({ browser }) => {
  const race = await shopRace()
  await product(race, { name: 'Czapka', price: 4000, stock: { Czapka: 0 }, sort_order: 3 })
  const email = runnerEmail('sklep')
  const context = await contextFor(browser, email, { viewport: { width: 390, height: 844 } })
  const page = await context.newPage()
  await page.goto(race.shop)
  await expect(card(page, 'Czapka').getByTestId('shop-sold-out')).toHaveText('Wyprzedane')
  await expect(card(page, 'Czapka').getByRole('button')).toHaveCount(0)
  const shirt = card(page, 'Koszulka 2027')
  await expect(shirt.getByLabel('Wariant').locator('option').first()).toHaveText('S · wyprzedane')
  await expect(shirt.getByLabel('Wariant').locator('option').first()).toBeDisabled()
  for (let i = 0; i < 3; i++) await more(page, 'Koszulka 2027, M').click()
  await expect(more(page, 'Koszulka 2027, M')).toBeDisabled()
  await expect(shirt.getByTestId('shop-row-hint')).toHaveText('Zostało tylko 3 szt.')

  await db().from('extra_variants').update({ stock: 1 }).eq('id', race.shirt.variants.M).throwOnError()
  await fillBuyer(page, email)
  await pickupTick(page).check()
  await serviceTick(page).check()
  await pay(page).click()
  await expect(page.getByTestId('shop-message')).toHaveText('Wyprzedane: nie ma już tylu sztuk produktu „Koszulka 2027, M”.')
  await expect(shirt.getByTestId('shop-row-hint')).toHaveText('Zostało tylko 1 szt.')
  // Paying again leads to the row, not to the server.
  await pickupTick(page).check()
  await pay(page).click()
  await expect(shirt.getByTestId('shop-row-hint')).toBeInViewport({ ratio: 1 })
  await less(page, 'Koszulka 2027, M').click()
  await expect(shirt.getByTestId('shop-qty')).toHaveText('1')
  await expect(page.getByTestId('shop-total')).toHaveText('80,00 zł')
  await pay(page).click()
  await expect(page).toHaveURL(PAY_PAGE)

  // Everything sold out: the products stay to be read, there is nothing to order.
  await db().from('extra_variants').update({ stock: 0 }).in('id', [race.shirt.variants.L, race.mug.variants.Kubek]).throwOnError()
  await page.goto(race.shop)
  await expect(page.getByTestId('shop-sold-out')).toHaveCount(3)
  await expect(pay(page)).toHaveCount(0)
  // The race page stops leading here.
  await page.goto(`/events/${race.slug}`)
  await expect(page.getByTestId('registration-event-page')).toBeVisible()
  await expect(page.getByTestId('shop-link')).toHaveCount(0)
  await context.close()
})

test('SH-133 390 px: a product goes off the shop, then another sells out, before the order: the message names it, however long its name', async ({ browser }) => {
  const race = await shopRace()
  const long = `Koszulkabardzodługiejnazwy${'y'.repeat(50)}`
  const bag = await product(race, { name: long, price: 2000, stock: { Worek: 5 }, sort_order: 3 })
  const email = runnerEmail('sklep')
  const context = await contextFor(browser, email, { viewport: { width: 390, height: 844 } })
  const page = await context.newPage()
  await page.goto(race.shop)
  await more(page, 'Koszulka 2027, M').click()
  await more(page, 'Kubek').click()
  await more(page, long).click()
  await fillBuyer(page, email)
  await pickupTick(page).check()
  await serviceTick(page).check()

  await db().from('extras').update({ shop_enabled: false }).eq('id', race.mug.id).throwOnError()
  await pay(page).click()
  const message = page.getByTestId('shop-message')
  await expect(message).toHaveText('Produktu „Kubek” nie można już kupić.')
  await expect(message).toBeInViewport({ ratio: 1 })

  await db().from('extra_variants').update({ stock: 0 }).eq('id', bag.variants.Worek).throwOnError()
  // The page may still show the products as they were; the server's answer is what counts.
  if (await card(page, 'Kubek').count()) await less(page, 'Kubek').click()
  await pay(page).click()
  await expect(message).toHaveText(`Wyprzedane: nie ma już tylu sztuk produktu „${long}, Worek”.`)
  await fits(page)
  await context.close()
})

test('SH-94 nothing on sale, its last day over, or a closed race: the empty shop leads to the race, which has no shop link', async ({ actors }) => {
  const race = await shopRace()
  const page = await actors.viewer.newPage()
  const empty = async () => {
    await page.goto(race.shop)
    await expect(page.getByTestId('shop-empty')).toContainText(EMPTY)
    await expect(page.getByTestId('pickup-box')).toHaveCount(0)
    await expect(page.getByRole('link', { name: 'Strona zawodów' })).toHaveAttribute('href', `/events/${race.slug}`)
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', 'noindex, follow')
    await expect(page).not.toHaveTitle(/Sklepik/)
    await page.goto(`/events/${race.slug}`)
    await expect(page.getByTestId('registration-event-page')).toBeVisible()
    await expect(page.getByTestId('shop-link')).toHaveCount(0)
  }
  const extras = (values) => db().from('extras').update(values).eq('event_id', race.eventId).throwOnError()
  await extras({ order_until: day(-1) })
  await empty()
  await extras({ order_until: day(20), shop_enabled: false })
  await empty()
  await extras({ shop_enabled: true })
  await page.goto(`/events/${race.slug}`)
  await expect(page.getByTestId('shop-link')).toHaveText(LINK)
  await db().from('registration_settings').update({ state: 'closed' }).eq('event_id', race.eventId).throwOnError()
  await empty()
})

test('SH-95 the keyboard alone buys, and a long name, place and note fit 390 px', async ({ browser }) => {
  const race = await shopRace({ name: `Międzynarodowy Półmaraton Konstantynopolitańczykiewiczowski ${crypto.randomBytes(3).toString('hex')}` })
  await db().from('extras').update({ name: 'Koszulka okolicznościowa Konstantynopolitańczykowianeczka' }).eq('id', race.shirt.id).throwOnError()
  await db().from('extra_variants').update({ label: 'Damska, rozmiar XXL, wariant długi z kapturem' }).eq('id', race.shirt.variants.M).throwOnError()
  await db().from('registration_settings').update({
    office_same_as_event: false, office_address: 'Konstantynopolitańczykowianeczkowskokonstantynopolitańska 123, Pilchowice',
  }).eq('event_id', race.eventId).throwOnError()
  const email = runnerEmail('sklep')
  const context = await contextFor(browser, email, { viewport: { width: 390, height: 844 } })
  const page = await context.newPage()
  await page.goto(race.shop)
  await expect(page.getByTestId('shop-form')).toBeVisible()
  await fits(page)

  await more(page, 'Kubek').focus()
  for (let i = 0; i < 6; i++) await page.keyboard.press('Enter')
  await expect(card(page, 'Kubek').getByTestId('shop-qty')).toHaveText('5')
  // The button that can do no more keeps the focus.
  await expect(more(page, 'Kubek')).toBeFocused()
  const type = async (target, text) => {
    await page.keyboard.press('Tab')
    await expect(target).toBeFocused()
    await page.keyboard.type(text)
  }
  await type(page.getByLabel('Imię'), 'Ola')
  await type(page.getByLabel('Nazwisko'), 'Leśna')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  await expect(pickupTick(page)).toBeFocused()
  await page.keyboard.press('Space')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Space')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  await expect(pay(page)).toBeFocused()
  await fits(page)
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(PAY_PAGE)
  await expect(page.getByTestId('amount')).toHaveText('175.00')
  await context.close()
})

/** The form of a signed-in buyer at 390 px, one mug in the cart and everything ticked. */
async function readyToPay(browser, race) {
  const email = runnerEmail('sklep')
  const context = await contextFor(browser, email, { viewport: { width: 390, height: 844 } })
  const page = await context.newPage()
  await page.goto(race.shop)
  await more(page, 'Kubek').click()
  await fillBuyer(page, email)
  await pickupTick(page).check()
  await serviceTick(page).check()
  return { context, page, email }
}

test('SH-96 dpay refuses the payment: the buyer lands on the order, with the reason and „Zapłać”', async ({ browser }) => {
  const { context, page, email } = await readyToPay(browser, await shopRace())
  await dpayMode({ registerFails: true })
  try {
    await pay(page).click()
    await expect(page).toHaveURL(/\/zamowienie\/[0-9a-f-]{36}$/)
  } finally {
    await dpayMode({ registerFails: false })
  }
  const [order] = await rows('orders', { buyer_email: email })
  expect(page.url()).toContain(order.id)
  expect(order.status).toBe('pending')
  await expect(page.getByRole('alert')).toBeVisible()
  await page.getByTestId('order-pay').click()
  await expect(page).toHaveURL(PAY_PAGE)
  await context.close()
})

test('SH-97 a third unpaid order: refused on the screen with a link to „Moje zapisy”, the cart kept', async ({ browser }) => {
  const race = await shopRace()
  const { context, page, email } = await readyToPay(browser, race)
  const session = await sessionFor(email)
  const { data: raw } = await db().rpc('registration_raw', { p_event_id: race.eventId }).throwOnError()
  for (let i = 0; i < 2; i++) {
    const r = await callFn('create-shop-order', session, {
      slug: race.slug, items: [{ variantId: race.shirt.variants.L, qty: 1 }], buyer: { firstName: 'Ola', lastName: 'Leśna', email },
      serviceRegulamin: true, pickupOnly: true, shownPickup: raw.shopPickup, displayedTotal: 8000,
    })
    expect(r.status, JSON.stringify(r.body)).toBe(201)
  }
  await pay(page).click()
  const message = page.getByTestId('shop-message')
  await expect(message).toContainText('Masz już dwa nieopłacone zamówienia ze sklepiku na te zawody.')
  await expect(message).toBeInViewport({ ratio: 1 })
  await expect(message.getByRole('link', { name: 'Moje zapisy' })).toHaveAttribute('href', '/profil/zapisy')
  await expect(card(page, 'Kubek').getByTestId('shop-qty')).toHaveText('1')
  expect(await rows('orders', { buyer_email: email })).toHaveLength(2)
  await context.close()
})

test('SH-98 the answer is lost after the order was made: the message says so and leads to „Moje zapisy”, on the form and on the code step', async ({ browser }) => {
  const LOST = 'Zamówienie mogło już powstać.'
  const race = await shopRace()
  const { context, page, email } = await readyToPay(browser, race)
  // The request reaches the server; its answer never reaches the browser.
  const lose = (p) => p.route('**/edge/create-shop-order', async (route) => { await route.fetch(); await route.abort() })
  await lose(page)
  await pay(page).click()
  const message = page.getByTestId('shop-message')
  await expect(message).toContainText(LOST)
  await expect(message).toBeInViewport({ ratio: 1 })
  await expect(message.getByRole('link', { name: 'Moje zapisy' })).toHaveAttribute('href', '/profil/zapisy')
  expect(await rows('orders', { buyer_email: email })).toHaveLength(1)
  await fits(page)
  await context.close()

  const visitor = await browser.newContext({ viewport: { width: 390, height: 844 } })
  const other = await visitor.newPage()
  const address = runnerEmail('sklep')
  await lose(other)
  await other.goto(race.shop)
  await more(other, 'Kubek').click()
  await fillBuyer(other, address)
  await pickupTick(other).check()
  await serviceTick(other).check()
  await pay(other).click()
  let code = null
  await expect.poll(async () => { code = await lastCodeFor(address); return code }, { timeout: 15_000 }).toBeTruthy()
  await other.getByLabel('Kod (6 cyfr)').fill(code)
  await other.getByRole('button', { name: /^Zamawiam i płacę/ }).click()
  await expect(other.getByTestId('code-error')).toContainText(LOST)
  await expect(other.getByTestId('code-error').getByRole('link', { name: 'Moje zapisy' })).toBeInViewport({ ratio: 1 })
  await visitor.close()
})

// ---------------------------------------------------------------- the order page and „Moje zapisy”

const ASK = 'Zapytaj organizatora o miejsce i godziny odbioru.'
const PHONE = { width: 390, height: 844 }

/** A signed-in buyer's order of two shirts (L) and a mug, unpaid → { orderId, email, session, lines }. */
async function placed(race, { email = runnerEmail('sklep'), shirtOnly = false } = {}) {
  const session = await sessionFor(email)
  const { data: raw } = await db().rpc('registration_raw', { p_event_id: race.eventId }).throwOnError()
  const r = await callFn('create-shop-order', session, {
    slug: race.slug, items: [{ variantId: race.shirt.variants.L, qty: 2 }, { variantId: race.mug.variants.Kubek, qty: 1 }].slice(0, shirtOnly ? 1 : 2),
    buyer: { firstName: 'Ola', lastName: 'Leśna', email }, serviceRegulamin: true, pickupOnly: true, shownPickup: raw.shopPickup, displayedTotal: shirtOnly ? 16000 : 19500,
  })
  expect(r.status, JSON.stringify(r.body)).toBe(201)
  const { orderId } = r.body.data
  const lines = await rows('order_lines', { order_id: orderId })
  const line = (id) => lines.find((l) => l.extra_variant_id === id).id
  return { orderId, email, session, shirt: line(race.shirt.variants.L), mug: shirtOnly ? null : line(race.mug.variants.Kubek) }
}

const payNow = async (orderId) => {
  await payMock((await one('payment_attempts', { order_id: orderId })).dpay_transaction_id, 'paid')
  await expect.poll(async () => (await orderOf(orderId)).status, { timeout: 15_000 }).toBe('paid')
}
const refund = async (lineId, grosze) => {
  const r = await callFn('organizer-refund', owner, { lineId, grosze, requestKey: crypto.randomUUID() })
  expect(r.status, JSON.stringify(r.body)).toBe(200)
}

/** The buyer's page of the order at 390 px. */
async function orderPage(browser, order) {
  const context = await contextFor(browser, order.email, { viewport: PHONE })
  const page = await context.newPage()
  await page.goto(`/zamowienie/${order.orderId}`)
  return { context, page }
}

/** Nothing of an entry on a purchase's page (the club's own address left out), and it fits 390 px. */
async function shopWords(page) {
  const text = (await page.locator('main').innerText()).replaceAll('zapisy@klub.example', '')
  expect(text).not.toMatch(/zgłoszeni|zapis|konkurencj|numer start|list[aęyi] startow|gwiazdk|obserwuj|undefined|null/i)
  await fits(page)
}

/** The pickup box is on the first screen, above everything the page says of the order. */
async function pickupFirst(page, headline) {
  await opensAtTop(page, 'Nie wysyłamy zamówień.')
  const box = page.getByTestId('pickup-box')
  await expect(box).toBeInViewport({ ratio: 1 })
  const head = page.getByRole('heading', { name: headline })
  await expect(head).toBeInViewport({ ratio: 1 })
  const [b, h] = [await box.boundingBox(), await head.boundingBox()]
  expect(b.y + b.height).toBeLessThanOrEqual(h.y)
}

test('SH-103 390 px, unpaid: the pickup first, the products and the deadline; payable after registration closed; the buyer cancels', async ({ browser }) => {
  const race = await shopRace()
  const order = await placed(race)
  await setSettings(race.eventId, { opens_at: minutesFromNow(-3 * 1440), closes_at: minutesFromNow(-60) })
  const { context, page } = await orderPage(browser, order)
  await pickupFirst(page, 'Zamówienie czeka na wpłatę')
  for (const text of ['Nieborowice', `${longDay(day(29))}, 17:00–20:00`]) await expect(page.getByTestId('pickup-box')).toContainText(text)
  await expect(page.getByTestId('order-deadline')).toHaveText(/^Opłać do \d+\.\d+\.\d{4}, \d{2}:\d{2}$/)
  await expect(page.getByTestId('shop-order-item')).toHaveText([/Koszulka 2027, L × 2\s*160,00 zł/, /Kubek × 1\s*35,00 zł/])
  await expect(page.getByTestId('shop-order-total')).toHaveText('195,00 zł')
  await shopWords(page)
  await page.getByTestId('order-pay').click()
  await expect(page).toHaveURL(PAY_PAGE)
  await expect(page.getByTestId('amount')).toHaveText('195.00')

  await page.goto(`/zamowienie/${order.orderId}`)
  await page.getByRole('button', { name: 'Anuluj zamówienie' }).click()
  await shopWords(page)
  await page.getByRole('button', { name: 'Tak, anuluj' }).click()
  await opensAtTop(page, 'Zamówienie anulowane')
  await expect(page.getByTestId('shop-order-ended')).toContainText('na Twoją prośbę')
  await expect(page.getByTestId('pickup-box')).toHaveCount(0)
  await shopWords(page)
  expect((await orderOf(order.orderId)).cancelled_reason).toBe('buyer_cancelled')
  await page.getByRole('link', { name: 'Wróć do sklepiku' }).click()
  await expect(page.getByTestId('shop-form')).toBeVisible()
  await context.close()
})

const CHANGED = 'Zmieniło się miejsce lub czas odbioru.'
const TICK_ERROR = 'Zaznacz, że odbierzesz zamówienie na miejscu.'
const pickupTicks = async (orderId) => (await rows('order_acceptances', { order_id: orderId, kind: 'pickup_only' }))
  .sort((a, b) => a.accepted_at.localeCompare(b.accepted_at)).map((t) => t.detail.place)
const attemptsOf = async (orderId) => (await rows('payment_attempts', { order_id: orderId })).length
const movePlace = (race, place) => setSettings(race.eventId, { place_details: place })

for (const viewport of [PHONE, { width: 1280, height: 800 }]) {
  test(`SH-142 ${viewport.width} px, unpaid, the club changed the pickup: the page says so and shows the new one; no payment without the new tick`, async ({ browser }) => {
    const race = await shopRace()
    const order = await placed(race)
    await movePlace(race, 'Hala Sportowa')
    const context = await contextFor(browser, order.email, { viewport })
    const page = await context.newPage()
    await page.goto('/profil/zapisy')
    await page.getByTestId('zapisy-purchase').getByRole('link', { name: 'Zapłać' }).click()
    await expect(page).toHaveURL(new RegExp(`/zamowienie/${order.orderId}$`))
    const changed = page.getByTestId('order-pickup-changed')
    await expect(changed).toContainText(CHANGED)
    await expect(changed).toContainText('Nieborowice, Hala Sportowa')
    await expect(page.getByTestId('pickup-box')).toContainText('Nieborowice, Hala Sportowa')
    await expect(pickupTick(page)).not.toBeChecked()
    await expect(page.getByText(`Rozumiem, że zamówienie odbiorę tylko na miejscu (Nieborowice, Hala Sportowa, ${dotted(race.eventDate)}) i że nie będzie wysłane.`)).toBeVisible()
    await shopWords(page)

    await page.getByTestId('order-pay').click()
    await expect(page.getByText(TICK_ERROR)).toBeInViewport({ ratio: 1 })
    await expect(pickupTick(page)).toHaveAttribute('aria-invalid', 'true')
    await shopWords(page)
    expect(await attemptsOf(order.orderId)).toBe(1)

    await pickupTick(page).check()
    await expect(page.getByText(TICK_ERROR)).toHaveCount(0)
    await page.getByTestId('order-pay').click()
    await expect(page).toHaveURL(PAY_PAGE)
    expect(await pickupTicks(order.orderId)).toEqual(['Nieborowice', 'Nieborowice, Hala Sportowa'])

    // Ticked now: back on the order's page nothing is asked again.
    await page.goto(`/zamowienie/${order.orderId}`)
    await expect(page.getByTestId('order-pay')).toBeVisible()
    await expect(changed).toHaveCount(0)
    await expect(pickupTick(page)).toHaveCount(0)
    await page.getByTestId('order-pay').click()
    await expect(page).toHaveURL(PAY_PAGE)
    expect(await pickupTicks(order.orderId)).toHaveLength(2)
    await context.close()
  })
}

test('SH-143 390 px, unpaid, the club removed the pickup: no „Zapłać”, the contact; the buyer cancels', async ({ browser }) => {
  const race = await shopRace()
  const order = await placed(race)
  await db().from('office_hours').delete().eq('event_id', race.eventId).throwOnError()
  const { context, page } = await orderPage(browser, order)
  await expect(page.getByTestId('order-no-pickup')).toHaveText('Organizator nie podał teraz miejsca odbioru, więc zamówienia nie można opłacić.')
  await expect(page.getByTestId('order-pay')).toHaveCount(0)
  await expect(pickupTick(page)).toHaveCount(0)
  await expect(page.getByTestId('pickup-box').getByRole('link', { name: 'zapisy@klub.example' })).toBeInViewport({ ratio: 1 })
  await expect(page.locator('main')).not.toContainText('Nieborowice')
  await shopWords(page)
  await page.goto('/profil/zapisy')
  await expect(page.getByTestId('zapisy-purchase').getByRole('link', { name: 'Zapłać' })).toHaveCount(0)
  await page.getByTestId('zapisy-purchase').getByRole('link', { name: 'Zamówienie' }).click()
  await page.getByRole('button', { name: 'Anuluj zamówienie' }).click()
  await expect(page.getByTestId('order-cancel-confirm')).toContainText('Zamówione sztuki wrócą do sprzedaży. Jeśli wpłata jest w drodze, zwrócimy ją w całości.')
  await expect(page.getByTestId('order-cancel-confirm')).not.toContainText('Nie pobraliśmy')
  await page.getByRole('button', { name: 'Tak, anuluj' }).click()
  await opensAtTop(page, 'Zamówienie anulowane')
  await context.close()
})

test('SH-144 390 px, a page left open: the old pickup is refused, the new one is shown for a tick, a second change empties it, a removed one ends the payment', async ({ browser }) => {
  const race = await shopRace()
  const order = await placed(race)
  const { context, page } = await orderPage(browser, order)
  const payButton = page.getByTestId('order-pay')
  const changed = page.getByTestId('order-pickup-changed')
  await expect(payButton).toBeVisible()
  await expect(changed).toHaveCount(0)

  await movePlace(race, 'Hala')
  await payButton.click()
  await expect(changed).toContainText('Nieborowice, Hala')
  await expect(changed.getByText(CHANGED)).toBeInViewport({ ratio: 1 })
  await expect(pickupTick(page)).not.toBeChecked()
  await pickupTick(page).check()

  // Changed again after the tick, before the click.
  await movePlace(race, 'Szkoła')
  await payButton.click()
  await expect(changed).toContainText('Nieborowice, Szkoła')
  await expect(pickupTick(page)).not.toBeChecked()
  expect(await attemptsOf(order.orderId)).toBe(1)
  expect(await pickupTicks(order.orderId)).toEqual(['Nieborowice'])
  await shopWords(page)

  await pickupTick(page).check()
  await db().from('office_hours').delete().eq('event_id', race.eventId).throwOnError()
  await payButton.click()
  await expect(page.getByTestId('order-no-pickup')).toBeInViewport({ ratio: 1 })
  await expect(payButton).toHaveCount(0)
  expect(await attemptsOf(order.orderId)).toBe(1)
  await shopWords(page)
  await context.close()
})

test('SH-104 390 px: the buyer leaves dpay and comes back tomorrow: expired, nothing paid, back to the shop; just past the deadline there is no „Zapłać”', async ({ browser }) => {
  const race = await shopRace()
  const order = await placed(race)
  await db().from('orders').update({ expires_at: minutesFromNow(-1) }).eq('id', order.orderId).throwOnError()
  const { context, page } = await orderPage(browser, order)
  // The expiry job has not run yet.
  await expect(page.getByRole('heading', { name: 'Czas na wpłatę minął' })).toBeInViewport({ ratio: 1 })
  await expect(page.getByTestId('order-pay')).toHaveCount(0)
  await expect(page.getByTestId('order-cancel')).toHaveCount(0)
  await shopWords(page)

  await expireNow(order.orderId)
  await page.reload()
  await opensAtTop(page, 'Zamówienie wygasło')
  await expect(page.getByTestId('shop-order-ended')).toContainText('Nie odnotowaliśmy wpłaty.')
  await expect(page.getByTestId('pickup-box')).toHaveCount(0)
  await shopWords(page)
  await page.getByRole('link', { name: 'Wróć do sklepiku' }).click()
  await expect(page).toHaveURL(new RegExp(`${race.shop}$`))
  await expect(page.getByTestId('shop-form')).toBeVisible()

  // Nothing on sale any more: the way back is the race.
  await db().from('extras').update({ shop_enabled: false }).eq('event_id', race.eventId).throwOnError()
  await page.goto(`/zamowienie/${order.orderId}`)
  await expect(page.getByRole('link', { name: 'Strona zawodów' })).toHaveAttribute('href', `/events/${race.slug}`)
  await expect(page.getByRole('link', { name: 'Wróć do sklepiku' })).toHaveCount(0)
  await context.close()
})

test('SH-105 390 px, paid: the pickup first, the products, the contact and how to withdraw; refunds leave the list, the last one leaves nothing to collect', async ({ browser }) => {
  const race = await shopRace()
  await setSettings(race.eventId, { contact_phone: '500600700' })
  const order = await placed(race)
  await payNow(order.orderId)
  const { context, page } = await orderPage(browser, order)
  await pickupFirst(page, 'Zamówienie opłacone')
  const items = page.getByTestId('shop-order-item')
  await expect(items).toHaveText([/Koszulka 2027, L × 2\s*160,00 zł/, /Kubek × 1\s*35,00 zł/])
  await expect(page.getByTestId('shop-order-total')).toHaveText('195,00 zł')
  await expect(page.getByRole('link', { name: 'zapisy@klub.example' })).toHaveAttribute('href', 'mailto:zapisy@klub.example')
  await expect(page.getByRole('link', { name: '500600700' })).toHaveAttribute('href', 'tel:500600700')
  await expect(page.getByTestId('shop-order-withdraw')).toContainText('Od umowy możesz odstąpić przed odbiorem i w ciągu 14 dni od odbioru zamówienia.')
  await shopWords(page)

  await refund(order.mug, 3500)
  await refund(order.shirt, 8000)
  await page.reload()
  await expect(items.nth(1).locator('del')).toHaveText('Kubek × 1')
  await expect(items.nth(1)).toContainText('Zwrócono 35,00 zł')
  await expect(items.nth(0)).toContainText('Do odbioru: 1 szt. · Zwrócono 80,00 zł')
  await expect(items.nth(0).locator('del')).toHaveCount(0)
  await expect(page.getByTestId('shop-order-refunded-total')).toHaveText('115,00 zł')
  await shopWords(page)

  await refund(order.shirt, 8000)
  await page.reload()
  await opensAtTop(page, 'Zamówienie zwrócone')
  await expect(page.getByTestId('shop-order-returned')).toContainText('Nie ma już nic do odbioru.')
  await expect(items.locator('del')).toHaveCount(2)
  await expect(page.getByTestId('pickup-box')).toHaveCount(0)
  await shopWords(page)
  await context.close()
})

test('SH-106 the club cancels an unpaid order, and its payment arrives later: each has its own words', async ({ browser }) => {
  const race = await shopRace()
  const order = await placed(race)
  const { error } = await rpc('cancel_order', { p_order_id: order.orderId, p_reason: 'organizer_cancelled' })
  expect(error).toBeNull()
  const { context, page } = await orderPage(browser, order)
  await opensAtTop(page, 'Zamówienie anulowane')
  const ended = page.getByTestId('shop-order-ended')
  await expect(ended).toContainText('Organizator anulował to zamówienie. Nie odnotowaliśmy wpłaty.')
  await expect(ended.getByRole('link', { name: 'zapisy@klub.example' })).toBeVisible()
  await shopWords(page)

  await payMock((await one('payment_attempts', { order_id: order.orderId })).dpay_transaction_id, 'paid')
  await expect.poll(async () => (await rows('refunds', { order_id: order.orderId })).length, { timeout: 15_000 }).toBe(1)
  await page.reload()
  await expect(ended).toContainText('Zwracamy ją w całości.')
  await expect(ended).not.toContainText('Nie odnotowaliśmy wpłaty')
  await shopWords(page)
  await context.close()
})

test('SH-111 390 px: the payment came too late and its refund is not confirmed, or cannot be checked: the club\'s contact, never „Nie odnotowaliśmy wpłaty”', async ({ browser }) => {
  const race = await shopRace()
  const order = await placed(race)
  await expireNow(order.orderId)
  const { context, page } = await orderPage(browser, order)
  const ended = page.getByTestId('shop-order-ended')
  await expect(ended).toContainText('Nie odnotowaliśmy wpłaty.')
  const { dpay_transaction_id: txn } = await one('payment_attempts', { order_id: order.orderId })
  await db().from('extras').update({ shop_enabled: false }).eq('event_id', race.eventId).throwOnError()
  await db().from('orders').update({ expires_at: minutesFromNow(-30) }).eq('id', order.orderId).throwOnError()
  // dpay blocks the refund (409): stored as rejected.
  await dpayMode({ refundPending: true })
  try {
    await payMock(txn, 'paid')
    await expect.poll(async () => (await rows('refunds', { order_id: order.orderId }))[0]?.dpay_status, { timeout: 15_000 }).toBe('rejected')
  } finally {
    await dpayMode({ refundPending: false })
  }
  await page.reload()
  await expect(ended).toContainText('Zwrot nie jest jeszcze potwierdzony. Zapytaj o niego organizatora.')
  await expect(ended).not.toContainText(/Nie odnotowaliśmy wpłaty|Zwracamy/)
  await expect(ended.getByRole('link', { name: 'zapisy@klub.example' })).toBeInViewport({ ratio: 1 })
  await shopWords(page)

  // The function could not read the refunds.
  await page.route('**/order-status', async (route) => {
    const res = await route.fetch()
    const body = await res.json()
    await route.fulfill({ response: res, json: { data: { ...body.data, latePayment: 'unknown' } } })
  })
  await page.reload()
  await expect(ended).toContainText('Nie udało się sprawdzić, czy wpłata dotarła.')
  await expect(ended).not.toContainText('Nie odnotowaliśmy wpłaty')
  await expect(ended.getByRole('link', { name: 'zapisy@klub.example' })).toBeVisible()
  await context.close()
})

test('SH-112 390 px: a page left open past the deadline drops „Zapłać” and „Anuluj zamówienie” by itself', async ({ browser }) => {
  const race = await shopRace()
  const order = await placed(race)
  await db().from('orders').update({ expires_at: new Date(Date.now() + 8_000).toISOString() }).eq('id', order.orderId).throwOnError()
  const { context, page } = await orderPage(browser, order)
  await expect(page.getByTestId('order-pay')).toBeVisible()
  // Reads hang from here on (a failed one would redraw the page too): only the page's own clock can tell.
  await page.route('**/order-status', () => {})
  await expect(page.getByRole('heading', { name: 'Czas na wpłatę minął' })).toBeVisible({ timeout: 15_000 })
  await expect(page.getByTestId('order-pay')).toHaveCount(0)
  await expect(page.getByTestId('order-cancel')).toHaveCount(0)
  await expect(page.locator('main')).not.toContainText(/do zapłaty/i)
  // A payment may still be on its way: buying again is not the main button.
  await expect(page.getByRole('link', { name: 'Wróć do sklepiku' })).not.toHaveClass(/bg-apex-yellow/)
  await shopWords(page)
  await context.close()
})

test('SH-107 390 px: the club removes its pickup: the order page and „Moje zapisy” say whom to ask, never the old place', async ({ browser }) => {
  const race = await shopRace()
  const order = await placed(race)
  await payNow(order.orderId)
  await db().from('office_hours').delete().eq('event_id', race.eventId).throwOnError()
  const { context, page } = await orderPage(browser, order)
  await pickupFirst(page, 'Zamówienie opłacone')
  const box = page.getByTestId('pickup-box')
  await expect(box).toContainText(ASK)
  await expect(box.getByRole('link', { name: 'zapisy@klub.example' })).toBeVisible()
  await expect(page.locator('main')).not.toContainText('Nieborowice')
  await shopWords(page)
  await page.goto('/profil/zapisy')
  await expect(page.getByTestId('zapisy-purchase')).toContainText(ASK)
  await expect(page.getByTestId('zapisy-purchase')).not.toContainText('Nieborowice')
  await context.close()
})

test('SH-108 390 px, „Zakupy ze sklepiku” in „Moje zapisy”: hidden when empty; an unpaid order stands on the first screen and is paid from there', async ({ browser }) => {
  const race = await shopRace()
  const email = runnerEmail('sklep')
  const context = await contextFor(browser, email, { viewport: PHONE })
  const page = await context.newPage()
  await page.goto('/profil/zapisy')
  await expect(page.getByTestId('zapisy-empty')).toBeVisible()
  await expect(page.getByTestId('zapisy-purchases')).toHaveCount(0)

  const paid = await placed(race, { email })
  await payNow(paid.orderId)
  await refund(paid.mug, 3500)
  const unpaid = await placed(race, { email })
  await page.reload()
  const list = page.getByTestId('zapisy-purchase')
  await expect(list).toHaveCount(2)
  await expect(list.nth(0)).toContainText('DO ZAPŁATY')
  await expect(list.nth(0)).toContainText('Koszulka 2027, L × 2')
  await expect(list.nth(0)).toContainText('195,00 zł')
  await expect(list.nth(0)).toContainText('Odbiór na miejscu: Nieborowice')
  await expect(list.nth(0)).toBeInViewport({ ratio: 1 })
  await expect(list.nth(1)).toContainText('OPŁACONE')
  await expect(list.nth(1)).toContainText('zwrot 35,00 zł')
  await expect(list.nth(1).locator('del')).toHaveText('Kubek × 1')
  await expect(list.nth(1).getByRole('link', { name: 'Zamówienie' })).toHaveAttribute('href', `/zamowienie/${paid.orderId}`)
  await fits(page)
  await list.nth(0).getByRole('link', { name: 'Zapłać' }).click()
  await expect(page).toHaveURL(new RegExp(`/zamowienie/${unpaid.orderId}$`))
  await page.getByTestId('order-pay').click()
  await expect(page).toHaveURL(PAY_PAGE)
  await context.close()
})

// ---------------------------------------------------------------- „Odstąp od umowy tutaj”

const receiptsOf = async (email) => (await messagesTo(email)).filter((m) => m.subject.startsWith('Potwierdzenie odstąpienia od umowy — '))
/** Focused by Tab alone, as somebody without a mouse gets there. */
async function tabTo(page, target) {
  for (let i = 0; i < 60; i++) {
    if (await target.evaluate((el) => el === document.activeElement)) return
    await page.keyboard.press('Tab')
  }
  throw new Error('not reached with Tab')
}

for (const viewport of [PHONE, { width: 1280, height: 800 }]) {
  test(`SH-127 ${viewport.width} px, the keyboard alone: the buyer withdraws from one product, then from the other; the pickup gives way`, async ({ browser }) => {
    const race = await shopRace()
    const order = await placed(race)
    await payNow(order.orderId)
    const context = await contextFor(browser, order.email, { viewport })
    const page = await context.newPage()
    await page.goto(`/zamowienie/${order.orderId}`)
    const section = page.getByTestId('shop-order-withdraw')
    const open = section.getByRole('button', { name: 'Odstąp od umowy tutaj', exact: true })
    await expect(open).toBeVisible()
    await expect(section).toContainText('Możesz też napisać do organizatora.')

    await tabTo(page, open)
    await page.keyboard.press('Enter')
    const form = page.getByTestId('shop-withdraw-form')
    await expect(form).toContainText('Odstępuję od umowy zakupu w sklepiku zawodów')
    await expect(form).toContainText(order.orderId)
    await expect(form.getByRole('checkbox')).toHaveCount(2)
    for (const box of await form.getByRole('checkbox').all()) await expect(box).toBeChecked()
    await expect(form.getByLabel('Imię i nazwisko')).toHaveValue('Ola Leśna')
    await expect(form.getByLabel('E-mail do potwierdzenia')).toHaveValue(order.email)
    await expect(form.locator('textarea, select')).toHaveCount(0)
    await shopWords(page)

    // „Wróć” files nothing and gives the focus back.
    await tabTo(page, form.getByRole('button', { name: 'Wróć' }))
    await page.keyboard.press('Enter')
    await expect(open).toBeFocused()
    await page.keyboard.press('Enter')

    const confirm = form.getByRole('button', { name: 'Potwierdź odstąpienie od umowy', exact: true })
    for (const name of [/Koszulka/, /Kubek/]) {
      await tabTo(page, form.getByRole('checkbox', { name }))
      await page.keyboard.press('Space')
    }
    await tabTo(page, confirm)
    await page.keyboard.press('Enter')
    await expect(form.getByRole('alert')).toHaveText('Wybierz co najmniej jeden produkt.')
    await expect(form.getByRole('checkbox', { name: /Koszulka/ })).toBeFocused()
    await tabTo(page, form.getByRole('checkbox', { name: /Kubek/ }))
    await page.keyboard.press('Space')
    await tabTo(page, confirm)
    await page.keyboard.press('Enter')

    const filed = page.getByTestId('shop-withdraw-filed')
    await expect(filed.getByRole('heading')).toBeFocused()
    await expect(filed).toContainText('Kubek × 1')
    await expect(filed).not.toContainText('Koszulka')
    await expect(filed).toContainText(/Data i godzina: \d{2}\.\d{2}\.\d{4}, \d{2}:\d{2} \(czas polski\)/)
    await expect(filed).toContainText(`Potwierdzenie wysłaliśmy na adres ${order.email}.`)
    const items = page.getByTestId('shop-order-item')
    await expect(items.nth(1)).toContainText(/Odstąpienie od umowy złożone \d{2}\.\d{2}\.\d{4}, \d{2}:\d{2}/)
    await expect(items.nth(0)).not.toContainText('Odstąpienie')
    await expect(page.getByTestId('pickup-box')).toBeVisible()
    expect(await receiptsOf(order.email)).toHaveLength(1)
    await shopWords(page)

    // The other one, after a new visit: nothing to choose any more.
    await page.reload()
    await expect(filed).toHaveCount(0)
    await open.click()
    await expect(form.getByRole('checkbox')).toHaveCount(0)
    await expect(form).toContainText('Koszulka 2027, L × 2')
    await confirm.dblclick()
    await expect(filed.getByRole('heading')).toBeFocused()
    await expect(page.getByTestId('pickup-box')).toHaveCount(0)
    await expect(page.getByTestId('shop-order-withdrawn')).toContainText('Nie ma nic do odbioru')
    await expect(open).toHaveCount(0)
    await shopWords(page)
    expect(await rows('shop_withdrawals', { order_id: order.orderId })).toHaveLength(2)
    await page.reload()
    await opensAtTop(page, 'Nie ma nic do odbioru')
    await expect(items.filter({ hasText: 'Odstąpienie od umowy złożone' })).toHaveCount(2)
    await page.goto('/profil/zapisy')
    await expect(page.getByTestId('zapisy-purchase')).toContainText('Odstąpienie od umowy złożone.')
    await expect(page.getByTestId('zapisy-purchase')).not.toContainText('Odbiór')
    await context.close()
  })
}

test('SH-128 390 px, weeks after the race: the button is there; a bad address is named, a lost connection and a refused receipt are told truly', async ({ browser }) => {
  const race = await shopRace()
  const order = await placed(race)
  await payNow(order.orderId)
  await setSettings(race.eventId, { event_date: day(-40), state: 'closed' })
  const { context, page } = await orderPage(browser, order)
  const section = page.getByTestId('shop-order-withdraw')
  await section.getByRole('button', { name: 'Odstąp od umowy tutaj' }).click()
  await expect(section).not.toContainText(/po terminie|minął/)
  const form = page.getByTestId('shop-withdraw-form')
  const confirm = form.getByTestId('shop-withdraw-confirm')
  await form.getByLabel('Imię i nazwisko').fill(' ')
  await form.getByLabel('E-mail do potwierdzenia').fill('ola@')
  // Nothing is said on leaving the field, so the button stays under the pointer.
  await confirm.click()
  await expect(form).toContainText('Wpisz imię i nazwisko.')
  await expect(form).toContainText('Brakuje części po znaku @.')
  await expect(form.getByLabel('Imię i nazwisko')).toBeFocused()
  await form.getByLabel('Imię i nazwisko').fill('Aleksandra Leśna')
  const bounce = runnerEmail('bounce')
  await form.getByLabel('E-mail do potwierdzenia').fill(bounce)

  // The answer is lost on its way back: the statement is filed, and a second click finds it.
  await page.route('**/withdraw-shop-order', async (route) => { await route.fetch(); await route.abort() }, { times: 1 })
  await confirm.click()
  await expect(form.getByRole('alert')).toHaveText('Nie udało się połączyć. Spróbuj ponownie.')
  await confirm.click()
  const filed = page.getByTestId('shop-withdraw-filed')
  await expect(filed).toContainText(`Potwierdzenie na adres ${bounce} mogło jeszcze nie wyjść. Jeśli nie wyszło, spróbujemy ponownie.`)
  await expect(filed).toContainText('Odstąpienie jest złożone niezależnie od tego.')
  await expect(filed).not.toContainText('wysłaliśmy')
  const filedRows = await rows('shop_withdrawals', { order_id: order.orderId })
  expect(filedRows.map((w) => [w.name, w.items.length])).toEqual([['Aleksandra Leśna', 2]])
  await shopWords(page)
  await context.close()
})

test('SH-130 the state of the receipt is the one SendGrid gave: also on a page that finds the statement filed, for each statement on its own', async ({ browser }) => {
  const race = await shopRace()
  const order = await placed(race)
  await payNow(order.orderId)
  // Four pages opened before anything was filed, each with its form.
  const context = await contextFor(browser, order.email, { viewport: PHONE })
  const pages = []
  for (let i = 0; i < 4; i++) {
    const page = await context.newPage()
    await page.goto(`/zamowienie/${order.orderId}`)
    await page.getByTestId('shop-withdraw-open').click()
    pages.push(page)
  }
  const SENT = /Potwierdzenie wysłaliśmy na adres/
  const RETRY = /mogło jeszcze nie wyjść\. Jeśli nie wyszło, spróbujemy ponownie\./
  const FAILED = /mogło nie wyjść i nie wyślemy go ponownie\. Jeśli go nie masz, napisz do organizatora:/
  const file = async (page) => {
    await page.getByTestId('shop-withdraw-confirm').click()
    const filed = page.getByTestId('shop-withdraw-filed')
    await expect(filed.getByRole('heading')).toBeFocused()
    await shopWords(page)
    return filed
  }
  const lost = runnerEmail('noanswer')
  await pages[0].getByLabel('E-mail do potwierdzenia').fill(lost)
  for (const page of pages.slice(0, 2)) {
    const filed = await file(page)
    await expect(filed).toContainText(RETRY)
    await expect(filed).toContainText(lost)
    await expect(filed).not.toContainText(SENT)
  }
  const [w] = await rows('shop_withdrawals', { order_id: order.orderId })
  await db().from('shop_withdrawals').update({ receipt_sent_at: new Date().toISOString() }).eq('id', w.id).throwOnError()
  const sent = await file(pages[2])
  await expect(sent).toContainText(SENT)
  await expect(sent).not.toContainText(RETRY)
  await db().from('shop_withdrawals').update({ receipt_sent_at: null, receipt_failed_at: new Date().toISOString() }).eq('id', w.id).throwOnError()
  const failed = await file(pages[3])
  await expect(failed).toContainText(FAILED)
  await expect(failed).toContainText('Odstąpienie jest złożone niezależnie od tego.')
  await expect(failed.getByRole('link', { name: 'zapisy@klub.example' })).toBeVisible()
  await expect(failed).not.toContainText(/wysłaliśmy|spróbujemy/)
  await context.close()

  // Two statements: one receipt accepted, the other refused for good, on one page.
  const both = await placed(race)
  await payNow(both.orderId)
  const { context: other, page } = await orderPage(browser, both)
  await page.getByTestId('shop-withdraw-open').click()
  for (const [lineId, email] of [[both.shirt, both.email], [both.mug, runnerEmail('refuse400')]]) {
    expect((await callFn('withdraw-shop-order', both.session, { orderId: both.orderId, lineIds: [lineId], name: 'Ola Leśna', email })).status).toBe(200)
  }
  const statements = (await file(page)).getByTestId('shop-withdraw-statement')
  await expect(statements.nth(0)).toContainText(SENT)
  await expect(statements.nth(0)).not.toContainText(FAILED)
  await expect(statements.nth(1)).toContainText(FAILED)
  await expect(statements.nth(1)).not.toContainText(SENT)
  await other.close()
})

test('SH-131 390x844: the button of a one-product order starts on the first screen, and the e-mail field speaks only after the confirm button', async ({ browser }) => {
  const race = await shopRace()
  const order = await placed(race, { shirtOnly: true })
  await payNow(order.orderId)
  const { context, page } = await orderPage(browser, order)
  const open = page.getByTestId('shop-withdraw-open')
  await expect(open).toBeVisible()
  await expect(page.getByTestId('shop-seller')).toBeVisible() // the last thing above it to load
  const box = await open.boundingBox()
  expect(box.y + box.height).toBeLessThanOrEqual(844)
  expect((await page.getByTestId('pickup-box').boundingBox()).y).toBeLessThan(box.y)
  const section = page.getByTestId('shop-order-withdraw')
  await expect(section).not.toContainText('na stronie zamówienia')
  await expect(section).toContainText('Od umowy możesz odstąpić przed odbiorem i w ciągu 14 dni od odbioru zamówienia.')

  await open.click()
  const input = page.getByLabel('E-mail do potwierdzenia')
  const confirm = page.getByTestId('shop-withdraw-confirm')
  const form = page.getByTestId('shop-withdraw-form')
  // Within the form: a click may scroll the page.
  const buttonAt = async () => (await confirm.boundingBox()).y - (await form.boundingBox()).y
  const y = await buttonAt()
  const SAID = /Brakuje|nie może|Czy chodziło/
  let release
  const answered = new Promise((resolve) => { release = resolve })
  for (const [typed, message] of [['ola@', 'Brakuje części po znaku @.'], ['ółka@gmial.com', 'Czy chodziło o olka@gmail.com?'], ['ola.lesna@gmial.com', null]]) {
    await input.fill(typed)
    await input.blur()
    await expect(form).not.toContainText(SAID)
    expect(await buttonAt(), typed).toBeCloseTo(y, 1)
    if (!message) continue
    await confirm.click()
    await expect(form).toContainText(message)
    await expect(input).toBeFocused()
  }
  // A typo in a provider's name never blocks: the offer comes with the click that files the statement.
  await page.route('**/withdraw-shop-order', async (route) => { await answered; await route.continue() })
  await confirm.click()
  await expect(form).toContainText('Czy chodziło o ola.lesna@gmail.com?')
  release()
  await expect(page.getByTestId('shop-withdraw-filed')).toContainText('ola.lesna@gmial.com')
  expect(await rows('shop_withdrawals', { order_id: order.orderId })).toHaveLength(1)
  await context.close()
})
