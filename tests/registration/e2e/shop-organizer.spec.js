import crypto from 'node:crypto'
import { test, expect } from './fixtures.js'
import { admin, resetThrottle, sessionFor } from '../helpers/stack.js'
import { callFn, createPublishedFreeEvent, makeClub } from '../helpers/registrationFixtures.js'
import { minutesFromNow } from '../helpers/orders.js'
import { png } from './png.js'

// The extras shop („Sklepik”) on the club's side, Dodatki: the switch „Można kupić bez zapisu”, the
// producer's data, „Producentem jest klub” and the shop's link. The shop is live here through the local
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
  const { club, event, dodatki } = await raceWithExtra({ producer_name: 'Szwalnia' })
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
  await expect.poll(() => stagedExtra(event.eventId), { timeout: 15_000 }).toMatchObject({ name: 'Koszulka biegowa', producer_name: 'Szwalnia' })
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
  await ctx.close()
})
