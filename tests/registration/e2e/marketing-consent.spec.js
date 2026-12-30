import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { test, expect, ACTOR_EMAILS } from './fixtures.js'
import { admin, localEnv, resetThrottle, sessionFor } from '../helpers/stack.js'
import { lastCodeFor } from '../helpers/emailCapture.js'
import { callFn, createPublishedFreeEvent, createPublishedPaidEvent } from '../helpers/registrationFixtures.js'
import { orderOf, orderOk, person as entrant } from '../helpers/orders.js'
import { payMock } from '../helpers/dpayControl.js'

// MC-1…MC-13: the marketing e-mail consent where the public app asks for it (first login, after a free
// or paid registration, the top of the profile, the settings), the link /zgoda-maile that leads there and
// the page its withdrawal link opens. The server side is
// tests/registration/marketing-consent.test.js.

const ZT = '00000000-0000-4000-8000-0000000000c1'
// Playwright loads the Deno-side modules as CommonJS, so plain node reads them (as in cart.spec.js).
const shared = (file, expression, ...args) => {
  const href = new URL(`../../../supabase/functions/_shared/${file}`, import.meta.url).href
  const script = `const m = await import(${JSON.stringify(href)}); const args = JSON.parse(process.argv[1]); process.stdout.write(JSON.stringify(await (${expression})))`
  return JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script, JSON.stringify(args)], { encoding: 'utf8' }))
}
const { MARKETING_CONSENT_BODY, MARKETING_CONSENT_CARD_NOTE, MARKETING_CONSENT_LABEL, MARKETING_CONSENT_QUESTION, MARKETING_CONSENT_VERSION } = shared('marketingConsentText.js', '({ ...m })')
const SERVER_ERROR = 'Nie udało się zapisać zgody. Spróbuj ponownie za chwilę.'

let event // one published free event for the whole file

test.beforeAll(async () => {
  const owner = await sessionFor(ACTOR_EMAILS.owner)
  const status = await callFn('organizer-status', owner, { clubId: ZT })
  if (!status.body.data.agreementAccepted) await callFn('accept-organizer-agreement', owner, { clubId: ZT, version: status.body.data.version })
  event = await createPublishedFreeEvent(owner)
})
test.beforeEach(async () => { await resetThrottle() })

const ok = ({ error }) => { if (error) throw error }

/** A new person, signed in in a browser context of their own. `username: null` is a first login. */
async function newPerson(browser, { width = 390, username, colorScheme } = {}) {
  const tag = crypto.randomBytes(5).toString('hex')
  const email = `zgoda-${tag}@test.local`
  const session = await sessionFor(email)
  const name = username === undefined ? `zgoda_${tag}` : username
  if (name) ok(await admin().from('profiles').update({ username: name }).eq('id', session.profileId))
  const context = await browser.newContext({ viewport: { width, height: 900 }, ...(colorScheme ? { colorScheme } : {}) })
  await context.addCookies([{ name: 'leszy_session', value: session.token, domain: 'localhost', path: '/', httpOnly: true, secure: false, sameSite: 'Lax' }])
  return { tag, email, ...session, context, page: await context.newPage() }
}

/** The person signs themselves up: their RA5 page is /events/<slug>/zapisano. */
async function register(person) {
  const { data: consents, error } = await admin().from('event_consents').select('id').eq('event_id', event.eventId)
  ok({ error })
  const r = await callFn('register-free', person, {
    people: [{ categoryId: event.categoryIds[0], person: { firstName: 'Ola', lastName: 'Testowa', birthDate: '1988-03-01', gender: 'K', email: person.email, phone: '600100200' } }],
    acceptedConsentIds: consents.map((c) => c.id), serviceRegulamin: true,
  })
  expect(r.status, JSON.stringify(r.body)).toBe(201)
  return `/events/${event.slug}/zapisano`
}

/** What the log holds for the person: ['granted/registration', …]. */
async function log({ profileId }) {
  const { data, error } = await admin().from('marketing_consents').select('decision, source').eq('profile_id', profileId).order('id')
  ok({ error })
  return data.map((r) => `${r.decision}/${r.source}`)
}
const answer = async (person, decision) => {
  const r = await callFn('marketing-consent', person, { action: 'decide', decision, source: 'settings', textVersion: MARKETING_CONSENT_VERSION })
  expect(r.body).toEqual({ data: { status: decision } })
}
const grant = (person) => answer(person, 'granted')

const card = (page) => page.getByTestId('marketing-consent-card')
const yes = (page) => card(page).getByRole('button', { name: 'Tak, chcę', exact: true })
const no = (page) => card(page).getByRole('button', { name: 'Nie, dziękuję', exact: true })
const box = (page) => page.getByRole('checkbox', { name: `${MARKETING_CONSENT_LABEL} (nieobowiązkowe)`, exact: true })

/** Opens the page and waits for the consent state it asked for, so „no card” is not merely „not yet”. */
async function openAsked(page, path) {
  const answered = page.waitForResponse((r) => r.url().endsWith('/edge/marketing-consent') && r.request().postData()?.includes('"state"'))
  await page.goto(path)
  await answered
}

const isState = (route) => route.request().postDataJSON()?.action === 'state'
/** Every consent decision answers 500; reading the state still works. */
const failDecisions = (page) => page.route('**/edge/marketing-consent', (route) => (isState(route)
  ? route.continue()
  : route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: SERVER_ERROR }) })))

/** Every consent decision gets no readable answer: the connection drops, or a gateway answers, in HTML or in JSON of its own. */
const loseDecisions = (page, how) => page.route('**/edge/marketing-consent', (route) => {
  if (isState(route)) return route.continue()
  if (how === 'dropped') return route.abort()
  return route.fulfill(how === 'html'
    ? { status: 502, contentType: 'text/html', body: '<h1>Bad Gateway</h1>' }
    : { status: 502, contentType: 'application/json', body: '{"message":"An invalid response was received from the upstream server"}' })
})

const top = (l) => l.evaluate((el) => el.getBoundingClientRect().top)
const noOverflow = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
/** The label fits on one line inside the button. */
const singleLine = (button) => button.evaluate((el) => {
  const range = document.createRange()
  range.selectNodeContents(el)
  return range.getClientRects().length === 1 && el.scrollWidth <= el.clientWidth
})

/** The note about the weekly digest is on the card only. */
async function fullTextShown(scope, { note = false } = {}) {
  await expect(scope.getByText(MARKETING_CONSENT_BODY)).toBeVisible()
  await expect(scope.getByText(MARKETING_CONSENT_CARD_NOTE)).toHaveCount(note ? 1 : 0)
  await expect(scope.getByRole('link', { name: 'Polityka prywatności', exact: true })).toHaveAttribute('href', '/polityka-prywatnosci')
}
/** The card asks a question with two answers of the same look, each on one line. */
async function cardShown(page) {
  await expect(card(page).getByRole('heading', { name: MARKETING_CONSENT_QUESTION, exact: true })).toBeVisible()
  await expect(card(page).getByText('(nieobowiązkowe)')).toHaveCount(0)
  await fullTextShown(card(page), { note: true })
  const look = (b) => b.evaluate((el) => {
    const c = getComputedStyle(el)
    return [c.color, c.backgroundColor, c.borderColor, c.borderWidth, c.fontSize, c.fontWeight, Math.round(el.getBoundingClientRect().width)]
  })
  expect(await look(yes(page))).toEqual(await look(no(page)))
  expect(await singleLine(yes(page))).toBe(true)
  expect(await singleLine(no(page))).toBe(true)
  expect(await noOverflow(page)).toBe(true)
}

for (const width of [390, 1280]) {
  test(`MC-1 ${width} px: consent given after a registration; the card is gone there and after a reload`, async ({ browser }) => {
    const person = await newPerson(browser, { width })
    const { page } = person
    const done = await register(person)

    await page.goto(done)
    await cardShown(page)
    // After „Co dalej”, not before it.
    const [actionsY, cardY] = await Promise.all([
      page.getByTestId('calendar-ics').evaluate((el) => el.getBoundingClientRect().top),
      card(page).evaluate((el) => el.getBoundingClientRect().top),
    ])
    expect(cardY).toBeGreaterThan(actionsY)
    expect(await log(person)).toEqual([])

    await yes(page).click()
    await expect(page.getByText('Zapisano. Zgodę wycofasz w ustawieniach profilu.', { exact: true })).toBeInViewport()
    await expect(yes(page)).toHaveCount(0)
    expect(await log(person)).toEqual(['granted/registration'])

    await openAsked(page, done)
    await expect(page.getByTestId('done')).toBeVisible()
    await expect(card(page)).toHaveCount(0)
    await person.context.close()
  })

  test(`MC-2 ${width} px: a refusal after a registration, by keyboard; the card is gone there and after a reload`, async ({ browser }) => {
    const person = await newPerson(browser, { width })
    const { page } = person
    const done = await register(person)

    await page.goto(done)
    await cardShown(page)
    await card(page).getByRole('link', { name: 'Polityka prywatności' }).focus()
    await page.keyboard.press('Tab')
    await expect(yes(page)).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(no(page)).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(card(page)).toHaveCount(0)
    expect(await log(person)).toEqual(['declined/registration'])

    await openAsked(page, done)
    await expect(page.getByTestId('done')).toBeVisible()
    await expect(card(page)).toHaveCount(0)
    await person.context.close()
  })
}

test('MC-4 the card: a failed save says so and keeps both buttons; a failed read shows no card', async ({ browser }) => {
  const person = await newPerson(browser)
  const { page } = person
  const done = await register(person)
  await failDecisions(page)
  await page.goto(done)
  for (const button of [yes, no]) {
    await button(page).click()
    await expect(card(page).getByRole('alert')).toHaveText(SERVER_ERROR)
    await expect(yes(page)).toBeEnabled()
    await expect(no(page)).toBeEnabled()
  }
  expect(await log(person)).toEqual([])

  await page.unroute('**/edge/marketing-consent')
  await page.route('**/edge/marketing-consent', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"x"}' }))
  await openAsked(page, done)
  await expect(page.getByTestId('done')).toBeVisible()
  await expect(card(page)).toHaveCount(0)
  await person.context.close()
})

test('MC-4 no readable answer from the server: the card and the settings say it in Polish', async ({ browser }) => {
  const person = await newPerson(browser)
  const { page } = person
  const done = await register(person)
  for (const how of ['dropped', 'html', 'json']) {
    await loseDecisions(page, how)
    await page.goto(done)
    await yes(page).click()
    await expect(card(page).getByRole('alert')).toHaveText(SERVER_ERROR)
    await expect(yes(page)).toBeEnabled()
    await page.goto('/profil/ustawienia')
    await box(page).click()
    await expect(page.getByTestId('marketing-consent-setting').getByRole('alert')).toHaveText(SERVER_ERROR)
    await expect(box(page)).not.toBeChecked()
    await page.unroute('**/edge/marketing-consent')
  }
  expect(await log(person)).toEqual([])
  await person.context.close()
})

test('MC-5 a page opened before the text changed: the grant is refused with a readable message, the refusal closes the card', async ({ browser }) => {
  const person = await newPerson(browser)
  const { page } = person
  const done = await register(person)
  await page.route('**/edge/marketing-consent', (route) => (isState(route)
    ? route.continue()
    : route.continue({ postData: JSON.stringify({ ...route.request().postDataJSON(), textVersion: '2020-01-01' }) })))
  await page.goto(done)
  await yes(page).click()
  await expect(card(page).getByRole('alert')).toHaveText('Treść zgody się zmieniła. Odśwież stronę i spróbuj ponownie.')
  await expect(yes(page)).toBeEnabled()
  // The server answers this refusal with status „none” (nothing to file); the card still goes.
  await no(page).click()
  await expect(card(page)).toHaveCount(0)
  expect(await log(person)).toEqual([])
  await person.context.close()
})

test.describe('MC-11 the order page of a paid registration', () => {
  let paidEvent
  test.beforeAll(async () => {
    paidEvent = await createPublishedPaidEvent(await sessionFor(ACTOR_EMAILS.owner), {
      competitions: [{ name: 'Bieg 9 km', discipline: 'run', distanceLabel: '9 km', startTime: '10:00', capacity: 50 }], prices: { 'Bieg 9 km': 6000 },
    })
  })

  /** The person's own unpaid entry → its order id. */
  const order = async (person) => (await orderOk(paidEvent, { categoryId: paidEvent.categoryIds[0], people: [entrant(person.email)] })).orderId
  async function pay(person, orderId) {
    const started = await callFn('pay-order', person, { orderId })
    expect(started.status, JSON.stringify(started.body)).toBe(200)
    const { data } = await admin().from('payment_attempts').select('dpay_transaction_id').eq('order_id', orderId)
    await payMock(data[0].dpay_transaction_id, 'paid')
    await expect.poll(async () => (await orderOf(orderId)).status, { timeout: 15_000 }).toBe('paid')
  }

  for (const width of [390, 1280]) {
    test(`${width} px: not asked while the entry waits for the payment, asked below the confirmation once it is paid`, async ({ browser }) => {
      const person = await newPerson(browser, { width })
      const { page } = person
      const orderId = await order(person)
      await page.goto(`/zamowienie/${orderId}`)
      await expect(page.getByTestId('order-pending')).toBeVisible()
      await page.waitForLoadState('networkidle')
      await expect(card(page)).toHaveCount(0)

      await pay(person, orderId)
      await page.goto(`/zamowienie/${orderId}`)
      await expect(page.getByTestId('order-paid')).toBeVisible()
      await cardShown(page)
      expect(await top(card(page))).toBeGreaterThan(await top(page.getByTestId('calendar-ics')))
      await yes(page).click()
      await expect(page.getByTestId('marketing-consent-saved')).toBeInViewport()
      expect(await log(person)).toEqual(['granted/registration'])
      await openAsked(page, `/zamowienie/${orderId}`)
      await expect(page.getByTestId('order-paid')).toBeVisible()
      await expect(card(page)).toHaveCount(0)
      await person.context.close()
    })
  }

  test('not asked on an expired, cancelled, refunded or surcharge order', async ({ browser }) => {
    const person = await newPerson(browser)
    const { page } = person
    const orderId = await order(person)
    await pay(person, orderId)
    // The real answer of the paid order, changed to each other outcome of the page.
    const outcomes = {
      'order-ended': [(o) => ({ ...o, status: 'expired' }), (o) => ({ ...o, status: 'cancelled', cancelledReason: 'buyer_cancelled' })],
      'order-paid-cancelled': [(o) => ({ ...o, lines: o.lines.map((l) => ({ ...l, cancelled: true })) })],
      'order-refunded': [(o) => ({ ...o, amounts: { ...o.amounts, refunded: 6000 } }), (o) => ({ ...o, amounts: { ...o.amounts, refunded: 1000 } })],
      'order-surcharge-paid': [(o) => ({ ...o, kind: 'surcharge', total: 2000, fromCompetition: 'A', toCompetition: 'B' })],
    }
    for (const [shown, changes] of Object.entries(outcomes)) {
      for (const change of changes) {
        await page.route('**/edge/order-status', async (route) => {
          const res = await route.fetch()
          await route.fulfill({ response: res, json: { data: change((await res.json()).data) } })
        })
        await page.goto(`/zamowienie/${orderId}`)
        await expect(page.getByTestId(shown)).toBeVisible()
        await page.waitForLoadState('networkidle')
        await expect(card(page), shown).toHaveCount(0)
        await page.unroute('**/edge/order-status')
      }
    }
    await person.context.close()
  })
})

test.describe('MC-6 the first login', () => {
  async function fillOnboarding(person, { open = true } = {}) {
    const { page } = person
    if (open) await page.goto('/onboarding')
    await page.getByLabel('nazwa użytkownika', { exact: true }).fill(`zgoda_${person.tag}`)
    await page.getByRole('checkbox', { name: /Akceptuję Regulamin/ }).check()
  }
  const submit = (page) => page.getByRole('button', { name: 'Zapisz i przejdź dalej' })
  const username = async ({ profileId }) => (await admin().from('profiles').select('username').eq('id', profileId).single()).data.username

  test('unticked by default, not required, the full text beside it; submitted unticked it files nothing and the card asks later', async ({ browser }) => {
    const person = await newPerson(browser, { username: null })
    const { page } = person
    await fillOnboarding(person)
    await expect(box(page)).not.toBeChecked()
    // Only the username and the regulamin box are required.
    const required = page.locator('form :required')
    await expect(required).toHaveCount(2)
    await expect(required.first()).toHaveAttribute('id', 'username')
    await expect(page.getByRole('checkbox', { name: /Akceptuję Regulamin/ })).toHaveAttribute('required')
    // Marked like the username, the other required field.
    await expect(page.getByRole('checkbox', { name: 'Akceptuję Regulamin oraz Politykę prywatności serwisu Leszy.run *', exact: true })).toBeVisible()
    await fullTextShown(page.locator('form'))
    expect(await noOverflow(page)).toBe(true)
    await submit(page).click()
    await expect(page).toHaveURL(/\/profil/)
    expect(await username(person)).toBe(`zgoda_${person.tag}`)
    expect(await log(person)).toEqual([])
    // Just asked: no card in the same visit, in any section. The next visit asks again.
    await expect(page.getByTestId('profil-page')).toBeVisible()
    await page.getByTestId('profil-nav').getByRole('link', { name: 'Zapisy' }).click()
    await expect(page).toHaveURL(/\/profil\/zapisy/)
    await page.waitForLoadState('networkidle')
    await expect(card(page)).toHaveCount(0)
    await page.reload()
    await expect(yes(page)).toBeVisible()
    await page.goto(await register(person))
    await expect(yes(page)).toBeVisible()
    await person.context.close()
  })

  test('ticked with the keyboard, it files the consent', async ({ browser }) => {
    const person = await newPerson(browser, { username: null })
    const { page } = person
    await fillOnboarding(person)
    await box(page).focus()
    await page.keyboard.press('Space')
    await expect(box(page)).toBeChecked()
    await submit(page).click()
    await expect(page).toHaveURL(/\/profil/)
    expect(await log(person)).toEqual(['granted/onboarding'])
    await person.context.close()
  })

  for (const decision of ['granted', 'declined']) {
    test(`already ${decision} before the first login (after a registration): no box, and the log stays as it was`, async ({ browser }) => {
      const person = await newPerson(browser, { username: null })
      const { page } = person
      await answer(person, decision)
      await openAsked(page, '/onboarding')
      await fillOnboarding(person, { open: false })
      await expect(box(page)).toHaveCount(0)
      await expect(page.getByText(MARKETING_CONSENT_BODY)).toHaveCount(0)
      await submit(page).click()
      await expect(page).toHaveURL(/\/profil/)
      expect(await username(person)).toBe(`zgoda_${person.tag}`)
      expect(await log(person)).toEqual([`${decision}/settings`])
      await person.context.close()
    })
  }

  test('no box while the state is being read, nor when it cannot be read; the account is created without it', async ({ browser }) => {
    const person = await newPerson(browser, { username: null })
    const { page } = person
    let release
    const held = new Promise((r) => { release = r })
    await page.route('**/edge/marketing-consent', async (route) => { await held; await route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"x"}' }) })
    const asked = page.waitForRequest('**/edge/marketing-consent')
    await fillOnboarding(person)
    await asked
    await expect(box(page)).toHaveCount(0)
    const failed = page.waitForResponse('**/edge/marketing-consent')
    release()
    await failed
    await expect(box(page)).toHaveCount(0)
    await submit(page).click()
    await expect(page).toHaveURL(/\/profil/)
    expect(await username(person)).toBe(`zgoda_${person.tag}`)
    await person.context.close()
  })

  test('the consent request hangs: after about 5 s the form goes on without it', async ({ browser }) => {
    const person = await newPerson(browser, { username: null })
    const { page } = person
    await page.route('**/edge/marketing-consent', (route) => { if (isState(route)) return route.continue() }) // a decision never gets an answer
    await fillOnboarding(person)
    await box(page).check()
    const sent = page.waitForRequest((r) => r.url().endsWith('/edge/marketing-consent') && r.postData()?.includes('"decide"'))
    await submit(page).click()
    await sent
    await expect(page.getByRole('button', { name: 'Zapisywanie…' })).toBeVisible()
    await expect(page).toHaveURL(/\/profil/, { timeout: 9000 })
    await expect(page.getByTestId('profil-page')).toBeVisible()
    expect(await username(person)).toBe(`zgoda_${person.tag}`)
    await person.context.close()
  })

  test('the consent cannot be saved: the account is created all the same', async ({ browser }) => {
    const person = await newPerson(browser, { username: null })
    const { page } = person
    await failDecisions(page)
    await fillOnboarding(person)
    await box(page).check()
    const refused = page.waitForResponse((r) => r.url().endsWith('/edge/marketing-consent') && r.status() === 500)
    await submit(page).click()
    await refused
    await expect(page).toHaveURL(/\/profil/)
    await expect(page.getByTestId('profil-page')).toBeVisible()
    expect(await username(person)).toBe(`zgoda_${person.tag}`)
    expect(await log(person)).toEqual([])
    await person.context.close()
  })
})

test.describe('MC-7 the settings', () => {
  test('off until the state is read, then on and off, each kept after a reload', async ({ browser }) => {
    const person = await newPerson(browser)
    const { page } = person
    let release
    const held = new Promise((r) => { release = r })
    await page.route('**/edge/marketing-consent', async (route) => { await held; await route.continue() })
    await page.goto('/profil/ustawienia')
    await expect(box(page)).toBeDisabled()
    release()
    await expect(box(page)).toBeEnabled()
    await expect(box(page)).not.toBeChecked()
    await fullTextShown(page.getByTestId('marketing-consent-setting'))
    expect(await noOverflow(page)).toBe(true)

    await box(page).focus()
    await page.keyboard.press('Space')
    await expect(box(page)).toBeChecked()
    await expect.poll(() => log(person)).toEqual(['granted/settings'])
    await openAsked(page, '/profil/ustawienia')
    await expect(box(page)).toBeChecked()
    await box(page).click()
    await expect(box(page)).not.toBeChecked()
    await expect.poll(() => log(person)).toEqual(['granted/settings', 'withdrawn/settings'])
    await openAsked(page, '/profil/ustawienia')
    await expect(box(page)).toBeEnabled()
    await expect(box(page)).not.toBeChecked()
    await person.context.close()
  })

  test('while an answer is being saved the setting is marked busy and keeps the keyboard focus', async ({ browser }) => {
    const person = await newPerson(browser)
    const { page } = person
    const setting = page.getByTestId('marketing-consent-setting')
    let release
    const held = new Promise((r) => { release = r })
    await page.route('**/edge/marketing-consent', async (route) => { if (!isState(route)) await held; await route.continue() })
    await page.goto('/profil/ustawienia')
    await expect(box(page)).toBeEnabled()
    await expect(setting).toHaveAttribute('aria-busy', 'false')
    await box(page).focus()
    await page.keyboard.press('Space')
    await expect(setting).toHaveAttribute('aria-busy', 'true')
    await expect(setting).toHaveCSS('opacity', '0.5')
    await expect(box(page)).toBeFocused()
    release()
    await expect(setting).toHaveAttribute('aria-busy', 'false')
    await expect(setting).toHaveCSS('opacity', '1')
    await expect(box(page)).toBeFocused()
    await expect(box(page)).toBeChecked()
    expect(await log(person)).toEqual(['granted/settings'])
    await person.context.close()
  })

  test('a failed save springs back with a message, on and off; a failed read leaves it disabled with a message', async ({ browser }) => {
    const person = await newPerson(browser)
    const { page } = person
    const setting = page.getByTestId('marketing-consent-setting')
    await failDecisions(page)
    await page.goto('/profil/ustawienia')
    await box(page).click()
    await expect(setting.getByRole('alert')).toHaveText(SERVER_ERROR)
    await expect(box(page)).not.toBeChecked()
    await expect(box(page)).toBeEnabled()

    await grant(person)
    await openAsked(page, '/profil/ustawienia')
    await expect(box(page)).toBeChecked()
    await box(page).click()
    await expect(setting.getByRole('alert')).toHaveText(SERVER_ERROR)
    await expect(box(page)).toBeChecked()

    await page.unroute('**/edge/marketing-consent')
    await page.route('**/edge/marketing-consent', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"x"}' }))
    await page.goto('/profil/ustawienia')
    await expect(setting.getByRole('alert')).toHaveText('Nie udało się odczytać zgody. Odśwież stronę.')
    await expect(box(page)).toBeDisabled()
    await person.context.close()
  })
})

const SECTIONS = ['zapisy', 'wyniki', 'obserwowane', 'zgloszenia', 'klub']
const section = (page, name) => page.getByTestId('profil-nav').getByRole('link', { name, exact: true })

test.describe('MC-12 the card at the top of the profile', () => {
  for (const width of [390, 1280]) {
    test(`${width} px: below the header and above the sections, on all of them but the settings; no answer files nothing and it asks again, yes files the consent`, async ({ browser }) => {
      const person = await newPerson(browser, { width })
      const { page } = person
      for (const name of SECTIONS) {
        await page.goto(`/profil/${name}`)
        await cardShown(page)
      }
      const cardTop = await top(card(page))
      expect(cardTop).toBeGreaterThan(await top(page.getByTestId('nav-ustawienia')))
      expect(cardTop).toBeLessThan(await top(page.getByTestId('profil-nav')))
      await page.getByTestId('nav-ustawienia').click()
      await expect(box(page)).toBeEnabled()
      await expect(card(page)).toHaveCount(0)
      expect(await log(person)).toEqual([])
      await page.goto('/profil')
      await expect(yes(page)).toBeVisible()

      await yes(page).click()
      await expect(page.getByTestId('marketing-consent-saved')).toBeInViewport()
      expect(await log(person)).toEqual(['granted/profile'])
      await section(page, 'Klub').click()
      await expect(page).toHaveURL(/\/profil\/klub/)
      await expect(card(page)).toHaveCount(0)
      await expect(page.getByTestId('marketing-consent-saved')).toHaveCount(0)
      await openAsked(page, '/profil')
      await expect(page.getByTestId('profil-page')).toBeVisible()
      await expect(card(page)).toHaveCount(0)
      await person.context.close()
    })

    test(`${width} px: no files the refusal and the card is gone, also in the next section and after a reload`, async ({ browser }) => {
      const person = await newPerson(browser, { width })
      const { page } = person
      await page.goto('/profil/zapisy')
      await no(page).click()
      await expect(card(page)).toHaveCount(0)
      expect(await log(person)).toEqual(['declined/profile'])
      await section(page, 'Klub').click()
      await expect(page).toHaveURL(/\/profil\/klub/)
      await expect(card(page)).toHaveCount(0)
      await openAsked(page, '/profil')
      await expect(page.getByTestId('profil-page')).toBeVisible()
      await expect(card(page)).toHaveCount(0)
      await person.context.close()
    })
  }

  test('not asked after an answer given elsewhere, also when it was given in the settings of the same visit', async ({ browser }) => {
    const person = await newPerson(browser)
    const { page } = person
    await page.goto('/profil/zapisy')
    await expect(yes(page)).toBeVisible()
    await page.getByTestId('nav-ustawienia').click()
    await box(page).click()
    await expect.poll(() => log(person)).toEqual(['granted/settings'])
    await section(page, 'Zapisy').click()
    await expect(page).toHaveURL(/\/profil\/zapisy/)
    await page.waitForLoadState('networkidle')
    await expect(card(page)).toHaveCount(0)
    await person.context.close()

    const refused = await newPerson(browser)
    await answer(refused, 'declined')
    await openAsked(refused.page, '/profil')
    await expect(refused.page.getByTestId('profil-page')).toBeVisible()
    await expect(card(refused.page)).toHaveCount(0)
    await refused.context.close()
  })

  test('the state cannot be read, or takes long: the profile works without the card', async ({ browser }) => {
    const person = await newPerson(browser)
    const { page } = person
    await page.route('**/edge/marketing-consent', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"x"}' }))
    await openAsked(page, '/profil')
    await expect(page.getByTestId('profil-nav')).toBeVisible()
    await expect(card(page)).toHaveCount(0)
    await page.unroute('**/edge/marketing-consent')
    await page.route('**/edge/marketing-consent', () => {}) // never answers
    await page.goto('/profil')
    await expect(page.getByTestId('profil-nav')).toBeVisible()
    await section(page, 'Zapisy').click()
    await expect(page).toHaveURL(/\/profil\/zapisy/)
    await expect(card(page)).toHaveCount(0)
    await person.context.close()
  })
})

test.describe('MC-13 the link /zgoda-maile', () => {
  for (const width of [390, 1280]) {
    test(`${width} px: signed in and never answered, it opens the profile with the card, and „back” skips the link`, async ({ browser }) => {
      const person = await newPerson(browser, { width })
      const { page } = person
      await page.goto('/regulamin')
      await page.goto('/zgoda-maile')
      await expect(page).toHaveURL(/\/profil\/obserwowane$/)
      await cardShown(page)
      await page.goBack()
      await expect(page).toHaveURL(/\/regulamin$/)
      await person.context.close()
    })
  }

  test('already answered, or the state cannot be read: it opens the settings', async ({ browser }) => {
    for (const decision of ['granted', 'declined']) {
      const person = await newPerson(browser)
      await answer(person, decision)
      await person.page.goto('/zgoda-maile')
      await expect(person.page).toHaveURL(/\/profil\/ustawienia$/)
      if (decision === 'granted') await expect(box(person.page)).toBeChecked()
      await person.context.close()
    }
    const person = await newPerson(browser)
    const { page } = person
    await page.route('**/edge/marketing-consent', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"x"}' }))
    await page.goto('/zgoda-maile')
    await expect(page).toHaveURL(/\/profil\/ustawienia$/)
    await page.unroute('**/edge/marketing-consent')
    await page.route('**/edge/marketing-consent', () => {}) // never answers
    await page.goto('/zgoda-maile')
    await expect(page).toHaveURL(/\/profil\/ustawienia$/, { timeout: 9000 })
    await person.context.close()
  })

  for (const known of [true, false]) {
    test(`signed out, ${known ? 'with an account' : 'a new person, through the first-login screen'}: the login comes back to the card`, async ({ browser }) => {
      const tag = crypto.randomBytes(5).toString('hex')
      const email = `zgoda-link-${tag}@test.local`
      if (known) ok(await admin().from('profiles').update({ username: `zgoda_${tag}` }).eq('id', (await sessionFor(email)).profileId))
      const context = await browser.newContext({ viewport: { width: 390, height: 900 } })
      const page = await context.newPage()
      await page.goto('/zgoda-maile')
      await expect(page).toHaveURL(/\/login\?from=%2Fzgoda-maile$/)
      await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', 'noindex, follow')
      await page.getByLabel('Email', { exact: true }).fill(email)
      await page.getByRole('button', { name: 'Wyślij kod' }).click()
      let code
      await expect.poll(async () => { code = await lastCodeFor(email); return code }, { timeout: 15_000 }).toBeTruthy()
      await page.getByLabel('Kod (6 cyfr)').fill(code)
      await page.getByRole('button', { name: 'Zaloguj się' }).click()
      if (!known) {
        await expect(page).toHaveURL(/\/onboarding\?from=%2Fzgoda-maile$/)
        await page.getByLabel('nazwa użytkownika', { exact: true }).fill(`zgoda_${tag}`)
        await page.getByRole('checkbox', { name: /Akceptuję Regulamin/ }).check()
        await expect(box(page)).not.toBeChecked() // seen and left: the link still asks
        await page.getByRole('button', { name: 'Zapisz i przejdź dalej' }).click()
      }
      await expect(page).toHaveURL(/\/profil\/obserwowane$/)
      await expect(yes(page)).toBeVisible()
      await context.close()
    })
  }
})

test.describe('the withdrawal links, opened signed out', () => {
  const button = (page) => page.getByRole('button', { name: 'Wypisz mnie', exact: true })

  test('MC-8 the marketing link asks first, then withdraws; a bad link and a failure say so', async ({ browser }) => {
    const person = await newPerson(browser)
    await grant(person)
    const t = shared('marketingUnsubscribe.js', 'm.marketingUnsubscribeToken(...args)', person.profileId, localEnv().serviceKey)
    const context = await browser.newContext({ viewport: { width: 390, height: 900 } })
    const page = await context.newPage()
    await page.goto(`/wypisz-marketing?u=${person.profileId}&t=${t}`)
    await expect(button(page)).toBeInViewport()
    await page.waitForLoadState('networkidle')
    expect(await log(person)).toEqual(['granted/settings'])
    expect(await singleLine(button(page))).toBe(true)
    expect(await noOverflow(page)).toBe(true)

    await page.route('**/edge/marketing-unsubscribe', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Nie udało się wypisać. Spróbuj ponownie za chwilę.' }) }))
    await button(page).click()
    await expect(page.getByRole('heading', { name: 'Nie udało się' })).toBeInViewport()
    await expect(page.getByText('Nie udało się wypisać. Spróbuj ponownie za chwilę.')).toBeVisible()
    await page.unroute('**/edge/marketing-unsubscribe')

    await page.reload()
    await button(page).focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('heading', { name: 'Wypisano' })).toBeInViewport()
    await expect(page.getByRole('link', { name: 'Ustawienia profilu' })).toHaveAttribute('href', '/profil/ustawienia')
    expect(await noOverflow(page)).toBe(true)
    expect(await log(person)).toEqual(['granted/settings', 'withdrawn/email_link'])

    await page.goto('/wypisz-marketing')
    await expect(page.getByRole('heading', { name: 'Nieprawidłowy link' })).toBeVisible()
    await page.goto(`/wypisz-marketing?u=${person.profileId}&t=zly`)
    await button(page).click()
    await expect(page.getByRole('heading', { name: 'Nieprawidłowy link' })).toBeVisible()
    await Promise.all([context.close(), person.context.close()])
  })

  test('MC-9 the weekly digest link works as before and leaves the marketing consent alone', async ({ browser }) => {
    const person = await newPerson(browser)
    await grant(person)
    ok(await admin().from('profiles').update({ weekly_digest: true }).eq('id', person.profileId))
    const digest = async () => (await admin().from('profiles').select('weekly_digest').eq('id', person.profileId).single()).data.weekly_digest
    const t = shared('digestUnsubscribe.js', 'm.digestUnsubscribeToken(...args)', person.profileId, localEnv().serviceKey)
    const context = await browser.newContext({ viewport: { width: 390, height: 900 } })
    const page = await context.newPage()
    await page.goto(`/wypisz-podsumowanie?u=${person.profileId}&t=${t}`)
    await expect(page).toHaveTitle('Wypisanie z podsumowania — LESZY.RUN — Leszy.run')
    await expect(page.getByRole('heading', { name: 'Wypisać Cię z podsumowania?' })).toBeVisible()
    await expect(page.getByText('Przestaniesz dostawać cotygodniowy e-mail o obserwowanych biegach.')).toBeVisible()
    await page.waitForLoadState('networkidle')
    expect(await digest()).toBe(true)
    await button(page).click()
    await expect(page.getByRole('heading', { name: 'Wypisano' })).toBeVisible()
    await expect(page.getByText('Nie będziesz już dostawać cotygodniowego podsumowania obserwowanych biegów. Możesz je włączyć z powrotem w ustawieniach profilu.')).toBeVisible()
    expect(await digest()).toBe(false)
    expect(await log(person)).toEqual(['granted/settings'])
    await page.goto('/wypisz-podsumowanie')
    await expect(page.getByText('Ten link do wypisania nie działa. Podsumowanie wyłączysz też w ustawieniach profilu.')).toBeVisible()
    await Promise.all([context.close(), person.context.close()])
  })
})
