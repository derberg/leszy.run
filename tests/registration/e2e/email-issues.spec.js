import crypto from 'node:crypto'
import { test, expect, ACTOR_EMAILS } from './fixtures.js'
import { admin, resetThrottle, sessionFor } from '../helpers/stack.js'
import { callFn, createPublishedFreeEvent } from '../helpers/registrationFixtures.js'
import { profileFor, runnerEmail } from '../helpers/orders.js'
import { adult, registerGroup } from '../helpers/groups.js'
import { messagesTo, tagsFor } from '../helpers/emailCapture.js'

// E-mail delivery issues in Zgłoszenia (spec docs/superpowers/specs/2026-11-30-email-delivery-issues-design.md
// §4): the red line under the name, the „Problemy z e-mailem (N)” chip, ⋯ „Wyślij ponownie” and
// „Popraw e-mail”. SendGrid's events are seeded straight into email_delivery_events.

const ZT = '00000000-0000-4000-8000-0000000000c1'
const hash = (address) => crypto.createHash('sha256').update(address.toLowerCase(), 'utf8').digest('hex')
const minutesAgo = (m) => new Date(Date.now() - m * 60_000).toISOString()
const zgloszenia = (eventId) => `/klub/zatyrani-test/wydarzenia/${eventId}/zgloszenia`

let owner
let event
let piotr
let marek

async function deliveryEvent(registrationId, address, over) {
  const r = await admin().from('email_delivery_events').insert({
    event_id: event.eventId, registration_id: registrationId, sg_event_id: `sg-${crypto.randomUUID()}`,
    address_sha256: hash(address), occurred_at: minutesAgo(10), ...over,
  })
  if (r.error) throw r.error
}

async function register(people, buyer) {
  const r = await registerGroup(event, people, { profileId: await profileFor(buyer) })
  if (r.error) throw new Error(r.error.message)
  return r.data.registrations
}

// A free event: Anna runs and added Marek (no account), whose consent request bounced; Piotr's
// confirmation was blocked; Jan has nothing wrong.
test.beforeAll(async () => {
  owner = await sessionFor(ACTOR_EMAILS.owner)
  const status = await callFn('organizer-status', owner, { clubId: ZT })
  if (!status.body.data.agreementAccepted) {
    await callFn('accept-organizer-agreement', owner, { clubId: ZT, version: status.body.data.version })
  }
  await resetThrottle()
  event = await createPublishedFreeEvent(owner)
  const cat = event.categoryIds[0]
  const anna = runnerEmail('anna')
  marek = { email: runnerEmail('marek') }
  const group = await register([
    adult(cat, 'self', anna, { firstName: 'Anna', lastName: 'Wiśniewska' }),
    adult(cat, 'adult', marek.email, { firstName: 'Marek', lastName: 'Literówka', gender: 'M' }),
  ], anna)
  marek.id = group.find((x) => x.role === 'adult').id
  piotr = { email: runnerEmail('piotr') }
  piotr.id = (await register([adult(cat, 'self', piotr.email, { firstName: 'Piotr', lastName: 'Zieliński', gender: 'M' })], piotr.email))[0].id
  const jan = runnerEmail('jan')
  await register([adult(cat, 'self', jan, { firstName: 'Jan', lastName: 'Kowalski', gender: 'M' })], jan)

  await deliveryEvent(marek.id, marek.email, { kind: 'consent_request', to_role: 'runner', outcome: 'bounced', reason: '550 5.1.1 mailbox unavailable' })
  await deliveryEvent(piotr.id, piotr.email, { kind: 'free_confirmation', to_role: 'buyer', outcome: 'blocked', reason: '421 try later' })
})
test.beforeEach(async () => { await resetThrottle() })

async function open(context, width) {
  const page = await context.newPage()
  await page.setViewportSize({ width, height: 900 })
  await page.goto(zgloszenia(event.eventId))
  return page
}

// The row whose own name is `name` (Marek's row also reads „zapisał(a): Anna Wiśniewska”).
const rowOf = (scope, name) => scope.locator('[data-testid="registration-row"], [data-testid="registration-card"]')
  .filter({ has: scope.page().getByText(name, { exact: true }) })
const issueOf = (scope, name) => rowOf(scope, name).getByTestId('registration-email-issue')

test('the lines, the chip, and „Wyślij ponownie” keeps the line until SendGrid reports a delivery', async ({ actors }) => {
  const page = await open(actors.owner, 1440)
  const table = page.getByTestId('registrations')
  await expect(issueOf(table, 'Piotr Zieliński'))
    .toHaveText(/^E-mail nie dotarł: potwierdzenie zapisu — odrzucony przez serwer odbiorcy \(\d{1,2}\.\d{2}\) \(do osoby zapisującej\)$/)
  await expect(issueOf(table, 'Marek Literówka'))
    .toHaveText(/^E-mail nie dotarł: prośba o zgodę — skrzynka nie istnieje \(\d{1,2}\.\d{2}\) — popraw adres$/)
  await expect(issueOf(table, 'Jan Kowalski')).toHaveCount(0)
  await expect(issueOf(table, 'Anna Wiśniewska')).toHaveCount(0)

  const chip = page.getByTestId('email-issues-chip')
  await expect(chip).toHaveText('Problemy z e-mailem (2)')
  await chip.click()
  await expect(chip).toHaveAttribute('aria-pressed', 'true')
  await expect(table.getByTestId('registration-row')).toHaveCount(2)
  await chip.click()
  await expect(table.getByTestId('registration-row')).toHaveCount(4)

  // Marek's bounce cannot be sent again unchanged: only „Popraw e-mail”.
  await page.getByRole('button', { name: 'Akcje — Marek Literówka' }).first().click()
  await expect(page.getByRole('menuitem', { name: 'Popraw e-mail' })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: 'Wyślij ponownie' })).toHaveCount(0)
  await page.keyboard.press('Escape')

  const before = (await messagesTo(piotr.email)).filter((m) => tagsFor(m, piotr.email).kind === 'free_confirmation').length
  // The resend is held for a moment: a second „Wyślij ponownie” while it is in flight sends nothing.
  let resends = 0
  await page.route('**/edge/organizer-entry-action', async (route) => {
    if (route.request().postDataJSON()?.action === 'resend_email') {
      resends += 1
      await new Promise((resolve) => setTimeout(resolve, 1500))
    }
    await route.continue()
  })
  for (let i = 0; i < 2; i += 1) {
    await page.getByRole('button', { name: 'Akcje — Piotr Zieliński' }).first().click()
    await expect(page.getByRole('menuitem', { name: 'Popraw e-mail' })).toHaveCount(0)
    await page.getByRole('menuitem', { name: 'Wyślij ponownie' }).click()
  }
  await expect(page.getByTestId('entries-notice')).toHaveText('E-mail wysłany ponownie — Piotr Zieliński.')
  await expect.poll(async () => (await messagesTo(piotr.email)).filter((m) => tagsFor(m, piotr.email).kind === 'free_confirmation').length)
    .toBe(before + 1)
  expect(resends).toBe(1)
  // Sent is not delivered: the line stays until SendGrid says so.
  await expect(issueOf(table, 'Piotr Zieliński')).toHaveCount(1)
  await deliveryEvent(piotr.id, piotr.email, { kind: 'free_confirmation', to_role: 'buyer', outcome: 'delivered', reason: null, occurred_at: minutesAgo(1) })
  await page.reload()
  await expect(rowOf(table, 'Piotr Zieliński')).toBeVisible()
  await expect(issueOf(table, 'Piotr Zieliński')).toHaveCount(0)
  await expect(page.getByTestId('email-issues-chip')).toHaveText('Problemy z e-mailem (1)')
})

test('at 390 px „Popraw e-mail” shows the current address, saves the corrected one and the line goes', async ({ actors }) => {
  const page = await open(actors.owner, 390)
  const cards = page.getByTestId('registrations-cards')
  const line = issueOf(cards, 'Marek Literówka')
  await expect(line).toBeVisible()
  // The line wraps under the name: nothing scrolls sideways.
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)

  await cards.getByRole('button', { name: 'Akcje — Marek Literówka' }).click()
  await page.getByRole('menuitem', { name: 'Popraw e-mail' }).click()
  const dialog = page.getByTestId('edit-email-dialog')
  await expect(dialog.getByTestId('edit-email-current')).toHaveText(marek.email.toLowerCase())
  const input = dialog.getByRole('textbox', { name: 'Nowy adres' })
  // The server's refusal reads under the field.
  await input.fill('marek@gmail..com')
  await input.press('Enter')
  await expect(dialog.getByRole('alert')).toHaveText('Podaj poprawny adres e-mail.')

  const fixed = runnerEmail('marek-fixed')
  await input.fill(fixed)
  await dialog.getByRole('button', { name: 'Zapisz i wyślij' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByTestId('entries-notice')).toHaveText('Adres poprawiony, e-mail wysłany ponownie — Marek Literówka.')
  await expect(line).toHaveCount(0)
  await expect.poll(async () => (await messagesTo(fixed)).filter((m) => tagsFor(m, fixed).kind === 'consent_request').length).toBe(1)
})
