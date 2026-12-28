import crypto from 'node:crypto'
import { test, expect, ACTOR_EMAILS } from './fixtures.js'
import { opensAtTop } from './screen.js'
import { admin, resetThrottle, sessionFor } from '../helpers/stack.js'
import { callFn, createPublishedFreeEvent } from '../helpers/registrationFixtures.js'
import { profileFor } from '../helpers/orders.js'

// G-93: somebody else signed the person up and the e-mail is lost. They sign in, see the entry on
// „Moje zapisy”, the event page and RA5, and accept with the button; a dead link leads there too.

const ZT = '00000000-0000-4000-8000-0000000000c1'
test.beforeEach(async () => { await resetThrottle() })

/** The added person, signed in in their own browser context (a random address: other specs read the actors' inboxes). */
async function signedIn(browser, email, width) {
  const context = await browser.newContext({ viewport: { width, height: 900 } })
  const { token } = await sessionFor(email)
  await context.addCookies([{ name: 'leszy_session', value: token, domain: 'localhost', path: '/', httpOnly: true, secure: false, sameSite: 'Lax' }])
  return context
}

async function seed() {
  const owner = await sessionFor(ACTOR_EMAILS.owner)
  const status = await callFn('organizer-status', owner, { clubId: ZT })
  if (!status.body.data.agreementAccepted) await callFn('accept-organizer-agreement', owner, { clubId: ZT, version: status.body.data.version })
  const event = await createPublishedFreeEvent(owner)
  const [categoryId] = event.categoryIds
  const { data: consents } = await admin().from('event_consents').select('id').eq('event_id', event.eventId)
  const payer = `payer-${crypto.randomBytes(4).toString('hex')}@test.local`
  await profileFor(payer)
  const added = `added-${crypto.randomBytes(4).toString('hex')}@test.local`
  const person = (firstName, email) => ({ firstName, lastName: 'Testowa', birthDate: '1988-03-01', gender: 'K', email, phone: '600100200' })
  const r = await callFn('register-free', await sessionFor(payer), {
    people: [{ categoryId, person: person('Ola', payer) }, { categoryId, person: person('Anna', added) }],
    acceptedConsentIds: consents.map((c) => c.id), serviceRegulamin: true,
  })
  expect(r.status, JSON.stringify(r.body)).toBe(201)
  return { slug: event.slug, email: added, id: r.body.data.registrations[1].id }
}
const noOverflow = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)

for (const width of [390, 1440]) {
  test(`G-93 ${width} px: signed in, the entry waits on „Moje zapisy”, the event page and RA5; the button accepts it with no e-mail`, async ({ browser }) => {
    const { slug, id, email } = await seed()
    const context = await signedIn(browser, email, width)
    const page = await context.newPage()
    const href = `/zgoda?zapis=${id}`

    await page.goto(`/events/${slug}`)
    await expect(page.getByTestId('my-consent-banner').getByTestId('accept-link')).toHaveAttribute('href', href)
    await expect(page.getByTestId('my-consent-banner').getByTestId('accept-link')).toBeInViewport()
    await expect(page.getByTestId('my-consent-banner')).toContainText('Zapis czeka na akceptację regulaminu.')
    expect(await noOverflow(page)).toBe(true)

    await page.goto(`/events/${slug}/zapisano`)
    const card = page.getByTestId('done-person')
    await expect(card).toHaveCount(1)
    await expect(card.getByTestId('consent-tag')).toContainText('CZEKA NA AKCEPTACJĘ')
    await expect(card.getByTestId('remind-consent')).toHaveCount(0)
    await expect(page.getByTestId('self-menu')).toHaveCount(0)
    expect(await noOverflow(page)).toBe(true)

    await page.goto('/profil/zapisy')
    const row = page.getByTestId('zapisy-event').filter({ has: page.locator(`a[href="/events/${slug}"]`) })
    await expect(row.getByTestId('zapisy-awaiting')).toBeVisible()
    await expect(row.getByTestId('accept-link')).toBeInViewport()
    expect(await noOverflow(page)).toBe(true)
    await row.getByRole('link', { name: 'Zaakceptuj regulamin: Anna Testowa' }).click()

    await expect(page.getByTestId('consent-form')).toBeVisible()
    // On the screen, not only in the document: toBeVisible passes for what is scrolled away.
    await expect(page.getByRole('heading', { name: 'Sprawdź dane' })).toBeInViewport()
    await expect(page.getByTestId('consent-form').getByRole('link', { name: 'regulamin', exact: true })).toHaveAttribute('target', '_blank')
    expect(await noOverflow(page)).toBe(true)
    for (const box of await page.getByTestId('consent-form').getByRole('checkbox').all()) await box.check()
    await page.getByRole('button', { name: 'Akceptuję regulamin' }).click()
    await expect(page.getByTestId('consent-done')).toBeVisible()
    await opensAtTop(page, 'Dziękujemy — regulamin zaakceptowany.')
    await page.goto(`/events/${slug}`)
    await expect(page.getByTestId('event-chips')).toBeVisible()
    await page.waitForLoadState('networkidle')
    await expect(page.getByTestId('my-consent-banner')).toHaveCount(0)

    await page.goto(href)
    await expect(page.getByTestId('consent-gone')).toContainText('Ten zapis nie czeka już na akceptację.')
    await context.close()
  })
}

test('G-93 a replaced link: signed in it offers the entry and the same page opens it; signed out it leads to the login', async ({ browser }) => {
  const { id, email } = await seed()
  const token = crypto.randomBytes(32).toString('base64url')
  const context = await signedIn(browser, email, 390)
  const page = await context.newPage()
  await page.goto(`/zgoda#${token}`)
  await expect(page.getByText('Link nieaktywny')).toBeVisible()
  await page.getByTestId('consent-gone-waiting').locator(`a[href="/zgoda?zapis=${id}"]`).click()
  await expect(page.getByTestId('consent-form')).toBeVisible()

  const anon = await (await browser.newContext({ viewport: { width: 390, height: 900 } })).newPage()
  await anon.goto(`/zgoda#${token}`)
  await expect(anon.getByTestId('consent-gone-login')).toHaveText('Link mógł zastąpić nowszy e-mail. Zaloguj się adresem, na który przyszedł, i zaakceptuj regulamin bez linku.')
  await expect(anon.getByTestId('consent-gone').getByRole('link', { name: 'Zaloguj się' })).toHaveAttribute('href', '/login?from=%2Fprofil%2Fzapisy')
  // „Moje zapisy” from the e-mail: the login comes back to it.
  await anon.goto('/profil/zapisy')
  await expect(anon).toHaveURL(/\/login\?from=%2Fprofil%2Fzapisy$/)
  await anon.goto(`/zgoda?zapis=${id}`)
  await expect(anon.getByTestId('consent-login').getByRole('link', { name: 'Zaloguj się' })).toHaveAttribute('href', `/login?from=${encodeURIComponent(`/zgoda?zapis=${id}`)}`)
  await anon.context().close()
  await context.close()
})

test('G-94 390 px: the entry is accepted elsewhere while the form is open → „Nic do akceptacji” is on the screen, not above it', async ({ browser }) => {
  const { id, email } = await seed()
  const context = await signedIn(browser, email, 390)
  const page = await context.newPage()
  await page.goto(`/zgoda?zapis=${id}`)
  const boxes = page.getByTestId('consent-form').getByRole('checkbox')
  await expect(boxes.first()).toBeVisible()
  for (const box of await boxes.all()) await box.check()
  const { error } = await admin().from('registrations').update({ consent_state: 'office' }).eq('id', id)
  expect(error).toBeNull()
  await page.getByRole('button', { name: 'Akceptuję regulamin' }).click()
  await expect(page.getByTestId('consent-gone')).toBeVisible()
  await opensAtTop(page, 'Nic do akceptacji')
  await context.close()
})

test('G-97 390 px: the session ends while the form is open → the login step is on the screen', async ({ browser }) => {
  const { id, email } = await seed()
  const context = await signedIn(browser, email, 390)
  const page = await context.newPage()
  await page.goto(`/zgoda?zapis=${id}`)
  const boxes = page.getByTestId('consent-form').getByRole('checkbox')
  await expect(boxes.first()).toBeVisible()
  for (const box of await boxes.all()) await box.check()
  await context.clearCookies()
  await page.getByRole('button', { name: 'Akceptuję regulamin' }).click()
  await opensAtTop(page, 'Zaloguj się, żeby zaakceptować regulamin.')
  await context.close()
})
