import crypto from 'node:crypto'
import { test, expect, ACTOR_EMAILS } from './fixtures.js'
import { admin, resetThrottle, sessionFor } from '../helpers/stack.js'
import { callFn, createPublishedFreeEvent, createPublishedPaidEvent } from '../helpers/registrationFixtures.js'
import { attemptFor, confirmOk, profileFor } from '../helpers/orders.js'
import { adult, orderGroupOk } from '../helpers/groups.js'
import { messagesTo } from '../helpers/emailCapture.js'

// G-88: the confirmation e-mail's „Popraw adres e-mail” link (?popraw=<registration id>) opens the
// address field of the person who has not accepted the regulamin yet, on RA5 of a free and a paid event.

const ZT = '00000000-0000-4000-8000-0000000000c1'
const email = (tag) => `runner-${tag}-${crypto.randomBytes(4).toString('hex')}@test.local`
let owner

test.beforeAll(async () => {
  owner = await sessionFor(ACTOR_EMAILS.owner)
  const status = await callFn('organizer-status', owner, { clubId: ZT })
  if (!status.body.data.agreementAccepted) await callFn('accept-organizer-agreement', owner, { clubId: ZT, version: status.body.data.version })
})
test.beforeEach(async () => { await resetThrottle() })

async function free(typo) {
  const event = await createPublishedFreeEvent(owner)
  const [categoryId] = event.categoryIds
  const { data: consents } = await admin().from('event_consents').select('id').eq('event_id', event.eventId)
  const person = (firstName, address) => ({ firstName, lastName: 'Testowa', birthDate: '1988-03-01', gender: 'K', email: address, phone: '600100200' })
  const r = await callFn('register-free', await sessionFor(ACTOR_EMAILS.runner), {
    people: [{ categoryId, person: person('Ola', ACTOR_EMAILS.runner) }, { categoryId, person: person('Anna', typo) }],
    acceptedConsentIds: consents.map((c) => c.id), serviceRegulamin: true,
  })
  expect(r.status, JSON.stringify(r.body)).toBe(201)
  return { path: `/events/${event.slug}/zapisano`, id: r.body.data.registrations[1].id, row: 'done-person' }
}

async function paid(typo) {
  const event = await createPublishedPaidEvent(owner)
  const [c] = event.categoryIds
  const out = await orderGroupOk(event, [
    adult(c, 'self', ACTOR_EMAILS.runner), adult(c, 'adult', typo, { firstName: 'Anna', lastName: 'Testowa' }),
  ], { profileId: await profileFor(ACTOR_EMAILS.runner) })
  const { txn } = await attemptFor(out.orderId, out.total)
  await confirmOk(out.orderId, txn, out.total)
  const { data } = await admin().from('registrations').select('id').eq('order_id', out.orderId).eq('email', typo).single()
  return { path: `/zamowienie/${out.orderId}`, id: data.id, row: 'order-person' }
}

for (const [mode, seed, width] of [['free', free, 390], ['paid', paid, 1440]]) {
  test(`G-88 ${mode} ${width} px: the e-mail's link opens the field; saving mails the new link and says so`, async ({ actors, browser }) => {
    const typo = email('typo')
    const { path, id, row } = await seed(typo)
    const url = `${path}?popraw=${id}`

    // Logged out: the login comes back to the same field.
    const anon = await (await browser.newContext()).newPage()
    await anon.goto(url)
    await expect(anon.locator('#main-content').getByRole('link', { name: 'Zaloguj się' })).toHaveAttribute('href', `/login?from=${encodeURIComponent(url)}`)
    await anon.context().close()

    const page = await actors.runner.newPage()
    await page.setViewportSize({ width, height: 900 })
    await page.goto(url)
    await expect(page.getByText('Zgłoszenie przyjęte')).toBeVisible()
    await expect(page.getByText('Jesteście na liście')).toHaveCount(0)
    const anna = page.getByTestId(row).filter({ hasText: 'Anna Testowa' })
    await expect(anna.getByTestId('hidden-note')).toContainText('nie widać jeszcze na liście startowej')
    const field = anna.getByTestId('edit-consent-email-input')
    await expect(field).toBeFocused()
    await expect(field).toHaveValue(typo)
    const save = anna.getByRole('button', { name: 'Zapisz i wyślij link' })
    await expect(save).toBeDisabled()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)

    await field.fill(ACTOR_EMAILS.runner)
    await save.click()
    await expect(anna.getByRole('alert')).toContainText('To Twój adres.')

    const good = email('good')
    await field.fill(good)
    await save.click()
    await expect(anna.getByTestId('edit-consent-email-saved')).toHaveText('Adres zapisany. Nowy link wysłany, poprzedni już nie działa.')
    await expect(field).toHaveCount(0)
    await expect.poll(async () => (await messagesTo(good)).length).toBe(1)

    // Accepted meanwhile: the link opens nothing, and everybody is on the list.
    await admin().from('registrations').update({ consent_state: 'accepted' }).eq('id', id)
    await page.goto(url)
    await expect(page.getByText('Jesteście na liście')).toBeVisible()
    await expect(page.getByTestId('edit-consent-email')).toHaveCount(0)
  })
}
