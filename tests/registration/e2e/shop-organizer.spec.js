import crypto from 'node:crypto'
import { test, expect } from './fixtures.js'
import { admin, resetThrottle, sessionFor } from '../helpers/stack.js'
import { callFn, createPublishedFreeEvent, makeClub, makeEventPaid } from '../helpers/registrationFixtures.js'
import { dpayReset, payMock } from '../helpers/dpayControl.js'
import { minutesFromNow, one, orderOf, paidOrderOk, person, rows, runnerEmail } from '../helpers/orders.js'
import { png } from './png.js'

// The extras shop („Sklepik”) on the club's side. Dodatki: the switch „Można kupić bez zapisu”, the
// producer's data, „Producentem jest klub” and the shop's link. Zgłoszenia: „Zakupy bez zapisu”. The shop is live here through the local
// test switch (functions.env); the x-registration-money: off header turns it off for one browser.
// Playwright loads the Deno-side modules as CommonJS, so nothing here imports supabase/functions/_shared.

const db = () => admin()
const NOTE = 'Tylko odbiór na miejscu. LESZY.RUN nie obsługuje wysyłki.'
const MISSING = 'Podaj dane producenta.'
const ADDRESS = 'ul. Leśna 1, 44-100 Gliwice'

/** A Warsaw calendar day `days` from today, as YYYY-MM-DD. */
const day = (days) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Warsaw' }).format(new Date(minutesFromNow(days * 1440)))

async function contextFor(browser, email, options = {}) {
  const context = await browser.newContext(options)
  const { token } = await sessionFor(email)
  await context.addCookies([{
    name: 'leszy_session', value: token, domain: 'localhost', path: '/', httpOnly: true, secure: false, sameSite: 'Lax',
  }])
  return context
}

/** A published race with office hours, of a club of its own with payout details and a public e-mail, and one extra. */
async function raceWithExtra(extra = {}) {
  await resetThrottle()
  const slug = `sklep-${crypto.randomBytes(3).toString('hex')}`
  const club = await makeClub({ slug, agreement: false })
  const owner = await sessionFor(club.ownerEmail)
  const status = await callFn('organizer-status', owner, { clubId: club.clubId })
  expect((await callFn('accept-organizer-agreement', owner, { clubId: club.clubId, version: status.body.data.version })).status).toBe(200)
  await db().from('club_payout_details').insert({
    club_id: club.clubId, legal_name: `Stowarzyszenie ${slug}`, nip: '5260250274', iban: 'PL61109010140000071219812874', address: ADDRESS,
  }).throwOnError()
  await db().from('clubs').update({ contact_email: `kontakt@${slug}.example` }).eq('id', club.clubId).throwOnError()
  const event = await createPublishedFreeEvent(owner, {
    clubSlug: slug, eventDate: day(40), office: { sameAsEvent: true, hours: [{ date: day(39), from: '17:00', to: '20:00' }] },
  })
  const { data } = await db().from('extras')
    .insert({ event_id: event.eventId, name: 'Koszulka', price: 8000, order_until: day(30), ...extra }).select('id').single().throwOnError()
  await db().from('extra_variants').insert({ extra_id: data.id, label: 'M', stock: 10, sort_order: 1 }).throwOnError()
  return { club, slug, event, extraId: data.id, legalName: `Stowarzyszenie ${slug}`, email: `kontakt@${slug}.example`, dodatki: `/klub/${slug}/wydarzenia/${event.eventId}/dodatki` }
}

const stagedExtra = async (eventId) => {
  const { data } = await db().from('registration_pending_changes').select('payload').eq('event_id', eventId).maybeSingle().throwOnError()
  return data?.payload?.extras?.items?.[0] ?? null
}
const toggle = (card) => card.getByRole('switch', { name: 'Można kupić bez zapisu' })
const summary = (card) => card.locator('summary', { hasText: 'Producent i bezpieczeństwo' })

/** Visible buttons whose label wraps or overflows its box (a one-glyph × has no label to wrap). */
const wrappedButtons = (page) => page.locator('button:visible').evaluateAll((els) => els.filter((e) => e.textContent.trim().length > 1).filter((e) => {
  const s = getComputedStyle(e)
  const line = Number.parseFloat(s.lineHeight) || Number.parseFloat(s.fontSize) * 1.5
  const chrome = ['paddingTop', 'paddingBottom', 'borderTopWidth', 'borderBottomWidth'].reduce((n, k) => n + Number.parseFloat(s[k]), 0)
  const single = Math.max(Number.parseFloat(s.minHeight) || 0, line + chrome)
  return e.getBoundingClientRect().height > single + 1 || e.scrollWidth > e.clientWidth + 1
}).map((e) => e.textContent))

async function fitsPhone(page) {
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  expect(await wrappedButtons(page)).toEqual([])
  await page.setViewportSize({ width: 1280, height: 800 })
}

test('SH-69 the switch without a producer or picture shows the errors; filled in it is saved, and the link appears once published', async ({ browser }) => {
  test.setTimeout(120_000)
  const { club, event, extraId, legalName, email, dodatki } = await raceWithExtra()
  const ctx = await contextFor(browser, club.ownerEmail, { permissions: ['clipboard-read', 'clipboard-write'] })
  const page = await ctx.newPage()
  await page.goto(dodatki)
  const card = page.getByTestId('extra')
  await expect(toggle(card)).not.toBeChecked()
  await expect(card.getByText(NOTE)).toBeVisible()
  // The producer is there for every extra, folded.
  await expect(summary(card)).toBeVisible()
  await expect(card.getByLabel('Producent', { exact: true })).toBeHidden()
  await fitsPhone(page)

  await toggle(card).check()
  for (const label of ['Producent', 'Adres producenta', 'E-mail producenta']) {
    await expect(card.getByLabel(label, { exact: true })).toBeVisible()
    await expect(card.getByLabel(label, { exact: true })).toHaveAccessibleDescription(MISSING)
  }
  await expect(card.getByText('Dodaj zdjęcie produktu.')).toBeVisible()
  // An error is never folded away, and leaving the step says what is missing, once.
  await summary(card).click()
  await expect(card.getByLabel('Producent', { exact: true })).toBeVisible()
  await page.getByRole('tab', { name: 'Formularz' }).click()
  await expect(page.getByTestId('unsaved')).toHaveText(`Nie zapisano: Dodatki — Dodaj zdjęcie produktu. ${MISSING}`)
  await expect(page).toHaveURL(new RegExp(`${dodatki}$`))
  await fitsPhone(page)
  expect(await stagedExtra(event.eventId)).toBeNull()

  await card.getByRole('button', { name: 'Producentem jest klub' }).click()
  await expect(card.getByLabel('Producent', { exact: true })).toHaveValue(legalName)
  await expect(card.getByLabel('Adres producenta')).toHaveValue(ADDRESS)
  await expect(card.getByLabel('E-mail producenta')).toHaveValue(email)
  await expect(card.getByText(MISSING)).toHaveCount(0)
  await expect(card.getByLabel('Ostrzeżenia')).toBeVisible()
  await card.getByLabel('Ostrzeżenia').fill('Prać w 30°C.')
  await card.getByTestId('extra-image-input').setInputFiles({ name: 'koszulka.png', mimeType: 'image/png', buffer: png() })
  await expect(card.getByRole('img', { name: 'Koszulka' })).toBeVisible({ timeout: 15_000 })
  await expect.poll(() => stagedExtra(event.eventId), { timeout: 15_000 }).toMatchObject({
    id: extraId, shop_enabled: true, producer_name: legalName, producer_address: ADDRESS, producer_email: email,
    eu_responsible: null, safety_info: 'Prać w 30°C.',
  })
  await fitsPhone(page)

  // Staged only: nobody can buy yet, so no link.
  await page.reload()
  await expect(toggle(card)).toBeChecked()
  await expect(card.getByLabel('Producent', { exact: true })).toHaveValue(legalName)
  await expect(page.getByTestId('shop-link')).toHaveCount(0)

  await page.getByTestId('pending-bar').getByRole('button', { name: 'Opublikuj zmiany' }).click()
  await page.getByRole('dialog', { name: 'Opublikować zmiany?' }).getByRole('button', { name: 'Opublikuj', exact: true }).click()
  const link = page.getByTestId('shop-link')
  const url = `${new URL(page.url()).origin}/events/${event.slug}/sklep`
  await expect(link).toContainText('Link do sklepiku', { timeout: 15_000 })
  await expect(link.getByRole('link')).toHaveAttribute('href', url)
  await link.getByRole('button', { name: 'Kopiuj link' }).click()
  await expect(link.getByRole('button', { name: 'Skopiowano' })).toBeVisible()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(url)
  await fitsPhone(page)

  // Off again in the draft of changes: the shop still sells, so the link stays until it is published.
  await toggle(card).uncheck()
  await expect.poll(async () => (await stagedExtra(event.eventId))?.shop_enabled, { timeout: 15_000 }).toBe(false)
  await expect(link).toBeVisible()
  // „Zamówienia do” passed: nothing on sale, no link.
  await db().from('extras').update({ order_until: day(-1) }).eq('id', extraId).throwOnError()
  await page.reload()
  await expect(toggle(card)).toBeVisible()
  await expect(link).toHaveCount(0)
  await ctx.close()
})

test('SH-70 „Producentem jest klub” replaces the producer as one set: an admin gets the legal name and blanks the rest; a failed fetch changes nothing; a member reads the data', async ({ browser }) => {
  test.setTimeout(90_000)
  const { club, event, legalName, email, dodatki } = await raceWithExtra()
  const ctx = await contextFor(browser, club.adminEmail)
  const page = await ctx.newPage()
  await page.goto(dodatki)
  const card = page.getByTestId('extra')
  await summary(card).click()
  const name = card.getByLabel('Producent', { exact: true })
  const address = card.getByLabel('Adres producenta')
  const mail = card.getByLabel('E-mail producenta')
  const fill = card.getByRole('button', { name: 'Producentem jest klub' })
  await name.fill('Szwalnia')
  await address.fill('ul. Krawiecka 1')
  await card.getByLabel(/^Osoba odpowiedzialna w UE/).fill('Importer UE')
  await card.getByLabel('Ostrzeżenia').fill('Prać w 30°C.')
  await mail.fill('gpsr@szwalnia')
  await expect(mail).toHaveAccessibleDescription('Podaj poprawny adres e-mail.')
  // The switch does not touch typed text.
  await toggle(card).check()
  await expect(name).toHaveValue('Szwalnia')
  await toggle(card).uncheck()

  await page.route('**/get-club-payout', (route) => route.abort())
  await fill.click()
  await expect(card.getByRole('alert')).toHaveText('Nie udało się pobrać danych klubu. Spróbuj ponownie.')
  await expect(name).toHaveValue('Szwalnia')
  await expect(address).toHaveValue('ul. Krawiecka 1')
  await expect(mail).toHaveValue('gpsr@szwalnia')
  await page.unroute('**/get-club-payout')

  // The address an admin may not read is blanked, never left from the other producer.
  await fill.click()
  await expect(name).toHaveValue(legalName)
  await expect(mail).toHaveValue(email)
  await expect(address).toHaveValue('')
  await expect(address).toBeFocused()
  // Saved with the switch off: the producer belongs to every extra.
  await expect.poll(() => stagedExtra(event.eventId), { timeout: 15_000 }).toMatchObject({
    shop_enabled: false, producer_name: legalName, producer_address: null, producer_email: email,
    eu_responsible: 'Importer UE', safety_info: 'Prać w 30°C.',
  })

  // A club that has entered nothing: all three blank, the first one focused.
  await db().from('club_payout_details').delete().eq('club_id', club.clubId).throwOnError()
  await db().from('clubs').update({ contact_email: null }).eq('id', club.clubId).throwOnError()
  await page.reload()
  await summary(card).click()
  await address.fill('ul. Krawiecka 1')
  await fill.click()
  await expect(name).toBeFocused()
  for (const field of [name, address, mail]) await expect(field).toHaveValue('')
  await ctx.close()

  await db().from('extras').update({ producer_name: 'Szwalnia' }).eq('event_id', event.eventId).throwOnError()
  const memberCtx = await contextFor(browser, club.memberEmail)
  const memberPage = await memberCtx.newPage()
  await memberPage.goto(dodatki)
  const read = memberPage.getByTestId('extra')
  await expect(toggle(read)).toBeDisabled()
  await summary(read).click()
  await expect(read.getByLabel('Producent', { exact: true })).toBeVisible()
  await expect(read.getByLabel('Producent', { exact: true })).toBeDisabled()
  await expect(read.getByRole('button', { name: 'Producentem jest klub' })).toHaveCount(0)
  await memberCtx.close()
})

test('SH-71 while the shop is not live the step shows none of it, and an edit saves without touching the stored fields', async ({ browser }) => {
  const stored = {
    shop_enabled: true, producer_name: 'Szwalnia', producer_address: 'ul. Krawiecka 1', producer_email: 'gpsr@szwalnia.example',
    eu_responsible: null, safety_info: 'Prać w 30°C.',
  }
  const { club, event, extraId, dodatki } = await raceWithExtra(stored)
  const upload = await callFn('upload-registration-file', await sessionFor(club.ownerEmail), {
    eventId: event.eventId, kind: 'extra', fileName: 'koszulka.png', dataUrl: `data:image/png;base64,${png().toString('base64')}`,
  })
  expect(upload.status, JSON.stringify(upload.body)).toBe(201)
  const image = upload.body.data.uploadId
  await db().from('extras').update({ image_upload_id: image }).eq('id', extraId).throwOnError()
  const ctx = await contextFor(browser, club.ownerEmail, { extraHTTPHeaders: { 'x-registration-money': 'off' } })
  const page = await ctx.newPage()
  const sent = []
  page.on('request', (r) => { if (r.url().endsWith('/save-registration-section')) sent.push(r.postDataJSON()) })
  await page.goto(dodatki)
  const card = page.getByTestId('extra')
  await expect(card.getByLabel('Nazwa')).toHaveValue('Koszulka')
  await expect(toggle(card)).toHaveCount(0)
  await expect(summary(card)).toHaveCount(0)
  await expect(page.getByText(NOTE)).toHaveCount(0)
  await card.getByLabel('Nazwa').fill('Koszulka biegowa')
  await expect.poll(() => stagedExtra(event.eventId), { timeout: 15_000 }).toMatchObject({ name: 'Koszulka biegowa', image_upload_id: image, ...stored })
  expect(sent.length).toBeGreaterThan(0)
  for (const { value } of sent) expect(Object.keys(value.items[0]).filter((k) => /^(shop|producer|euR|safety)/.test(k))).toEqual([])
  await ctx.close()
})

test('SH-72 a shop product with no office hours or no picture blocks publishing, and each item leads to its step', async ({ browser }) => {
  test.setTimeout(90_000)
  const { club, slug, dodatki } = await raceWithExtra()
  const owner = await sessionFor(club.ownerEmail)
  const draft = await createPublishedFreeEvent(owner, { clubSlug: slug, publish: false })
  await db().from('extras').insert({
    event_id: draft.eventId, name: 'Koszulka', price: 8000, order_until: draft.eventDate, shop_enabled: true,
    producer_name: 'Szwalnia', producer_address: 'ul. Krawiecka 1', producer_email: 'gpsr@szwalnia.example',
  }).throwOnError()
  const ctx = await contextFor(browser, club.ownerEmail)
  const page = await ctx.newPage()
  const base = dodatki.replace(/[^/]+\/dodatki$/, draft.eventId)
  for (const [label, step] of [['Sklepik: podaj miejsce i godziny biura zawodów', 'biuro'], ['Sklepik: dodaj zdjęcie każdego produktu', 'dodatki']]) {
    await page.goto(`${base}/publikacja`)
    await expect(page.getByRole('button', { name: /^Opublikuj/ })).toBeDisabled()
    const item = page.getByTestId('blocking-item').filter({ hasText: label })
    await expect(item).toHaveCount(1)
    await item.getByRole('link').click()
    await expect(page).toHaveURL(new RegExp(`${base}/${step}$`))
  }
  // SH-81 the card says what is missing, and nothing holds the organizer on the step.
  await expect(page.getByTestId('extra').getByText('Dodaj zdjęcie produktu.')).toBeVisible()
  await page.getByRole('link', { name: /Formularz$/ }).click()
  await expect(page).toHaveURL(new RegExp(`${base}/formularz$`))
  await expect(page.getByTestId('unsaved')).toHaveCount(0)
  await ctx.close()
})

/** A purchase through create-shop-order by a fresh signed-in buyer; `pay` settles it at the dpay mock. */
async function buy(event, items, { first = 'Ola', last = 'Leśna', pay = true } = {}) {
  await resetThrottle()
  const email = runnerEmail('sklep')
  const { data: raw } = await db().rpc('registration_raw', { p_event_id: event.eventId }).throwOnError()
  const r = await callFn('create-shop-order', await sessionFor(email), {
    slug: event.slug, items: items.map(({ variantId, qty }) => ({ variantId, qty })), buyer: { firstName: first, lastName: last, email },
    serviceRegulamin: true, pickupOnly: true, shownPickup: raw.shopPickup, displayedTotal: items.reduce((n, i) => n + i.qty * i.price, 0),
  })
  expect(r.status, JSON.stringify(r.body)).toBe(201)
  const { orderId } = r.body.data
  if (pay) {
    await payMock((await one('payment_attempts', { order_id: orderId })).dpay_transaction_id, 'paid')
    await expect.poll(async () => (await orderOf(orderId)).status, { timeout: 15_000 }).toBe('paid')
  }
  return { orderId, email }
}

test('SH-82 „Zakupy bez zapisu”: hidden without purchases; refund of one product, cancel of an unpaid order, the shop\'s own income line; reads at 390 px; still there with the shop off', async ({ browser }) => {
  test.setTimeout(150_000)
  await dpayReset()
  const { club, event: free, extraId, dodatki } = await raceWithExtra({
    shop_enabled: true, producer_name: 'Szwalnia', producer_address: 'ul. Krawiecka 1', producer_email: 'gpsr@szwalnia.example',
  })
  const event = await makeEventPaid(free, {})
  const { data: mug } = await db().from('extras').insert({
    event_id: event.eventId, name: 'Kubek emaliowany z nadrukiem', price: 3500, order_until: day(30), sort_order: 2, shop_enabled: true,
    producer_name: 'Szwalnia', producer_address: 'ul. Krawiecka 1', producer_email: 'gpsr@szwalnia.example',
  }).select('id').single().throwOnError()
  await db().from('extra_variants').insert({ extra_id: mug.id, label: 'Biały', stock: 10, sort_order: 1 }).throwOnError()
  const shirt = { variantId: (await one('extra_variants', { extra_id: extraId })).id, price: 8000 }
  const cup = { variantId: (await one('extra_variants', { extra_id: mug.id })).id, price: 3500 }
  const panel = dodatki.replace(/dodatki$/, 'zgloszenia')

  const ctx = await contextFor(browser, club.ownerEmail)
  const page = await ctx.newPage()
  const list = page.getByTestId('shop-orders')
  await page.goto(panel)
  await expect(page.getByTestId('registrations-empty')).toHaveText('Brak zgłoszeń.')
  await expect(list).toHaveCount(0)

  // Purchases alone: no entries, so nobody to write to.
  const paid = await buy(event, [{ ...shirt, qty: 2 }, { ...cup, qty: 1 }])
  await page.reload()
  await expect(list.getByRole('heading', { name: 'Zakupy bez zapisu' })).toBeVisible()
  await expect(page.getByTestId('registrations-none')).toHaveText('Brak zgłoszeń.')
  await expect(page.getByRole('button', { name: 'Wiadomość do uczestników' })).toHaveCount(0)

  await paidOrderOk(event, { people: [person(runnerEmail('biegacz'), { firstName: 'Jan', lastName: 'Biegacz' })] })
  const unpaid = await buy(event, [{ ...cup, qty: 1 }], { first: 'Aleksandra Maria', last: 'Konstantynopolitańczykowska-Zielińska', pay: false })
  const erased = await buy(event, [{ ...shirt, qty: 1 }], { first: 'Ewa', last: 'Znikająca' })
  await db().from('orders').update({ buyer_name: null, buyer_email: null, buyer_profile_id: null }).eq('id', erased.orderId).throwOnError()
  await page.reload()
  const row = (name) => list.getByTestId('shop-order-row').filter({ hasText: name })
  const menu = async (name, item) => {
    await row(name).getByRole('button', { name: `Akcje — zakup: ${name}` }).click()
    await page.getByRole('menuitem', { name: item, exact: true }).click()
  }
  await expect(page.getByTestId('registration-row')).toHaveCount(1)
  await expect(list.getByTestId('shop-order-row')).toHaveCount(3)
  await expect(row('Ola Leśna')).toContainText('Koszulka M ×2, Kubek emaliowany z nadrukiem Biały')
  await expect(row('Ola Leśna').getByTestId('shop-order-status')).toHaveText('OPŁACONE')
  await expect(row('Usunięte konto')).toContainText('Koszulka M')
  await expect(row('Konstantynopolitańczykowska').getByTestId('shop-order-status')).toContainText('CZEKA NA WPŁATĘ')
  await expect(page.getByTestId('tile-income')).toContainText('60,00 zł')
  await expect(page.getByTestId('tile-income-shop')).toHaveText('sklepik: 275,00 zł')
  await expect(page.getByText(paid.email)).toHaveCount(0)

  // One product at a time: nothing is chosen for the club, and the amount starts at all that is left.
  await menu('Ola Leśna', 'Zwróć wpłatę')
  const dialog = page.getByRole('dialog', { name: 'Zwróć wpłatę' })
  await expect(dialog.getByRole('textbox')).toHaveCount(0)
  await dialog.getByRole('radio', { name: /^Kubek/ }).check()
  await expect(dialog.getByRole('textbox')).toHaveValue('35')
  await dialog.getByRole('radio', { name: /^Koszulka/ }).check()
  await expect(dialog.getByRole('textbox')).toHaveCount(1)
  await expect(dialog.getByRole('textbox')).toHaveValue('160')
  await dialog.getByRole('textbox').fill('80')
  await expect(dialog.getByTestId('refund-fee')).toContainText('Kupujący dostaje pełną kwotę zwrotu')
  await fitsPhone(page)
  await dialog.getByRole('button', { name: /^Zwróć 80,00/ }).click()
  await expect(dialog).toHaveCount(0)
  await expect(list.getByTestId('shop-notice')).toHaveText('Zwrócono 80,00 zł — Ola Leśna.')
  await expect(row('Ola Leśna').getByTestId('shop-order-status')).toHaveText('OPŁACONE · ZWROT 80 ZŁ')
  await expect(row('Ola Leśna')).toContainText('Koszulka M ×1 (zwrócono 1)')
  await expect(page.getByTestId('tile-income-shop')).toHaveText('sklepik: 195,00 zł')
  expect((await rows('order_lines', { order_id: paid.orderId })).map((l) => l.refunded).sort((a, b) => a - b)).toEqual([0, 8000])

  // A product given back elsewhere meanwhile: refused, and the only one left is picked with its amount.
  await menu('Ola Leśna', 'Zwróć wpłatę')
  await dialog.getByRole('radio', { name: /^Kubek/ }).check()
  await db().from('order_lines').update({ refunded: 3500 }).eq('order_id', paid.orderId).eq('amount', 3500).throwOnError()
  await dialog.getByRole('button', { name: /^Zwróć 35,00/ }).click()
  await expect(dialog.getByTestId('refund-line')).toHaveCount(1)
  await expect(dialog.getByTestId('refund-line')).toContainText('Koszulka')
  await expect(dialog.getByRole('textbox')).toHaveValue('80')
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)

  // 390 px: cards, no sideways scroll, no wrapped label, with the menu open too.
  await fitsPhone(page)
  await page.setViewportSize({ width: 390, height: 844 })
  const card = list.getByTestId('shop-order-card').filter({ hasText: 'Konstantynopolitańczykowska' })
  await card.getByTestId('shop-order-menu').click()
  await expect(page.getByRole('menuitem')).toHaveText(['Anuluj zamówienie'])
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await page.getByRole('menuitem').click()
  const ask = page.getByRole('dialog', { name: 'Anulować nieopłacone zamówienie?' })
  await expect(ask).toContainText('Konstantynopolitańczykowska')
  await ask.getByRole('button', { name: 'Nie', exact: true }).click()
  expect((await orderOf(unpaid.orderId)).status).toBe('pending')
  await card.getByTestId('shop-order-menu').click()
  await page.getByRole('menuitem').click()
  await ask.getByRole('button', { name: 'Anuluj zamówienie' }).click()
  await expect(ask).toHaveCount(0)
  await expect(card).toHaveCount(0)
  expect((await orderOf(unpaid.orderId)).status).toBe('cancelled')
  await page.setViewportSize({ width: 1280, height: 800 })

  // The panel's search narrows both lists; a competition is the runners' alone.
  await page.getByPlaceholder('Szukaj').fill('lesna')
  await expect(list.getByTestId('shop-order-row')).toHaveCount(1)
  await expect(page.getByTestId('registrations-none')).toHaveText('Brak wyników.')
  await page.getByPlaceholder('Szukaj').fill('')

  // The shop switched off, and not live at all: the purchases stay. From race day no refund is offered.
  await db().from('extras').update({ shop_enabled: false }).eq('event_id', event.eventId).throwOnError()
  await db().from('registration_settings').update({ event_date: day(0) }).eq('event_id', event.eventId).throwOnError()
  await ctx.setExtraHTTPHeaders({ 'x-registration-money': 'off' })
  await page.reload()
  await expect(list.getByTestId('shop-order-row')).toHaveCount(2)
  await expect(list.getByTestId('shop-order-menu')).toHaveCount(0)
  await ctx.close()
})

test('SH-129 a withdrawn product is marked under the purchase, at 1280 and 390 px, until its money is back', async ({ browser }) => {
  test.setTimeout(90_000)
  await dpayReset()
  const { club, event: free, extraId, dodatki } = await raceWithExtra({
    shop_enabled: true, producer_name: 'Szwalnia', producer_address: 'ul. Krawiecka 1', producer_email: 'gpsr@szwalnia.example',
  })
  const event = await makeEventPaid(free, {})
  const variant = { variantId: (await one('extra_variants', { extra_id: extraId })).id, price: 8000 }
  const { orderId, email } = await buy(event, [{ ...variant, qty: 2 }])
  const [line] = await rows('order_lines', { order_id: orderId })
  const r = await callFn('withdraw-shop-order', await sessionFor(email), { orderId, lineIds: [line.id], name: 'Ola Leśna', email })
  expect(r.status, JSON.stringify(r.body)).toBe(200)

  const ctx = await contextFor(browser, club.ownerEmail)
  const page = await ctx.newPage()
  await page.goto(dodatki.replace(/dodatki$/, 'zgloszenia'))
  const today = day(0).split('-').reverse().join('.')
  const row = page.getByTestId('shop-order-row')
  const mark = row.getByTestId('shop-order-withdrawal')
  await expect(mark).toHaveText(`Odstąpienie · ${today}: Koszulka M ×2`)
  await expect(mark).toHaveClass(/text-apex-red/)
  await expect(row.getByTestId('shop-order-status')).toHaveText('OPŁACONE')
  await fitsPhone(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.getByTestId('shop-order-card').getByTestId('shop-order-withdrawal')).toBeVisible()
  await page.setViewportSize({ width: 1280, height: 800 })

  await row.getByRole('button', { name: 'Akcje — zakup: Ola Leśna' }).click()
  await page.getByRole('menuitem', { name: 'Zwróć wpłatę', exact: true }).click()
  await page.getByRole('dialog', { name: 'Zwróć wpłatę' }).getByRole('button', { name: /^Zwróć 160,00/ }).click()
  await expect(page.getByTestId('shop-notice')).toHaveText('Zwrócono 160,00 zł — Ola Leśna.')
  await expect(mark).toHaveClass(/text-apex-muted/)
  await ctx.close()
})
