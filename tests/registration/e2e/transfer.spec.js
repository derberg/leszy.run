import crypto from 'node:crypto'
import { test, expect } from './fixtures.js'
import { opensAtTop } from './screen.js'
import { admin, resetThrottle, sessionFor } from '../helpers/stack.js'
import { lastCodeFor, messagesTo } from '../helpers/emailCapture.js'
import { callFn, createPublishedFreeEvent, createPublishedPaidEvent } from '../helpers/registrationFixtures.js'
import { attemptFor, confirmOk, runnerEmail, setSettings } from '../helpers/orders.js'
import { BIEG, adult, minor, orderGroupOk, registerGroup } from '../helpers/groups.js'
import { accept, enableTransfers, inviteOk, paidEntry } from '../helpers/transfers.js'

// Plan 7 task 8b: the runner's transfer pages in the browser. V-63…V-66 in
// docs/registration/scenario-matrix.md:
//   RA5  /events/:slug/zapisano      „Przekaż pakiet” in the ⋯ menu of the rows the server allows
//   RA6  /events/:slug/przekaz/:id   the holder invites an address and can take the invite back
//   RA7  /przekazanie#<token>        the recipient takes the package (the token only in the fragment)

const ZT = '00000000-0000-4000-8000-0000000000c1'
const GONE = 'Ten link został już użyty, cofnięty albo wygasł.'
const MONEY = 'Pieniądze za pakiet rozliczacie między sobą, poza LESZY.RUN. Nie zwracamy ich ani nie przekazujemy.'
const TOKEN_RE = /\/przekazanie#([A-Za-z0-9_-]{43})(?![A-Za-z0-9_-])/
const PIEC = { name: 'Bieg 5 km', discipline: 'run', distanceLabel: '5 km', startTime: '11:00', capacity: 50 }
const DZIECI = { name: 'Bieg dzieci 1 km', discipline: 'run', distanceLabel: '1 km', startTime: '09:00', capacity: 50 }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

let owner
test.beforeAll(async () => {
  owner = await sessionFor('owner@zatyrani-test.local')
  const status = await callFn('organizer-status', owner, { clubId: ZT })
  if (!status.body.data.agreementAccepted) {
    await callFn('accept-organizer-agreement', owner, { clubId: ZT, version: status.body.data.version })
  }
})
test.beforeEach(async () => { await resetThrottle() })

async function offline(page) {
  await page.route(/tile\.openstreetmap\.org|unpkg\.com/, (route) => route.fulfill({ status: 204, body: '' }))
  return page
}

/** A browser context signed in as `email`. */
async function contextFor(browser, email) {
  const context = await browser.newContext()
  const { token } = await sessionFor(email)
  await context.addCookies([{ name: 'leszy_session', value: token, domain: 'localhost', path: '/', httpOnly: true, secure: false, sameSite: 'Lax' }])
  return context
}

/** Nothing scrolls sideways, and no button or link label is cut or wraps. */
async function fitsNarrow(page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  const overflowing = await page.evaluate(() => [...document.querySelectorAll('#main-content button, #main-content a')]
    .filter((el) => el.offsetParent && (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1))
    .map((el) => el.textContent.trim()))
  expect(overflowing).toEqual([])
  const wrapped = await page.locator('#main-content button:visible').evaluateAll((els) => els
    .filter((el) => el.getClientRects().length > 1 || el.getBoundingClientRect().height >= 60).map((el) => el.textContent))
  expect(wrapped).toEqual([])
}

/** A paid event (9 km and 5 km at 60 zł, kids at 20 zł) with transfers on, and one paid holder. */
async function paidHolder() {
  const event = await createPublishedPaidEvent(owner, {
    competitions: [BIEG(), PIEC, DZIECI], prices: { 'Bieg 9 km': 6000, 'Bieg 5 km': 6000, 'Bieg dzieci 1 km': 2000 },
  })
  await enableTransfers(event)
  const holder = await paidEntry(event)
  return { event, holder }
}

async function waitForMail(email, re) {
  for (let i = 0; i < 40; i++) {
    const m = (await messagesTo(email)).find((x) => re.test(x.subject))
    if (m) return m
    await sleep(250)
  }
  return null
}

async function codeFor(email) {
  let code = null
  for (let i = 0; i < 40 && !code; i++) { code = await lastCodeFor(email); if (!code) await sleep(250) }
  return code
}

/** RA7's form, filled as Jan Nowak at `email`, every consent ticked. */
async function fillRecipient(page, email) {
  await page.locator('#p-first').fill('Jan')
  await page.locator('#p-last').fill('Nowak')
  await page.locator('#p-birth').fill('1988-03-04')
  await page.getByRole('button', { name: 'Mężczyzna' }).click()
  await page.locator('#p-email').fill(email)
  await page.locator('#p-phone').fill('+48600111222')
  const boxes = page.getByTestId('consents').getByRole('checkbox')
  const n = await boxes.count()
  for (let i = 0; i < n; i++) await boxes.nth(i).check()
}

test('V-65 RA5: „Przekaż pakiet” in the holder\'s own ⋯ menu, never on the child\'s, and gone after transfer_until', async ({ browser }) => {
  const event = await createPublishedFreeEvent(owner, { competitions: [BIEG()] })
  await enableTransfers(event)
  const email = runnerEmail('parent')
  const r = await registerGroup(event, [adult(event.categoryIds[0], 'self', email), minor(event.categoryIds[0], { firstName: 'Zosia' })])
  expect(r.error).toBeNull()
  const ctx = await contextFor(browser, email)
  const page = await offline(await ctx.newPage())
  await page.goto(`/events/${event.slug}/zapisano`)
  const rows = page.getByTestId('done-person')
  await expect(rows).toHaveCount(2)
  const own = rows.filter({ hasText: 'Ola Leśna' })
  const child = rows.filter({ hasText: 'Zosia' })
  const selfId = r.data.registrations.find((x) => x.role === 'self').id
  await own.getByRole('button', { name: 'Zarządzaj zgłoszeniem: Ola Leśna' }).click()
  const menu = page.getByRole('menu', { name: 'Zarządzaj zgłoszeniem: Ola Leśna' })
  await expect(menu.getByRole('menuitem', { name: 'Przekaż pakiet' })).toHaveAttribute('href', `/events/${event.slug}/przekaz/${selfId}`)
  await page.keyboard.press('Escape')
  // A child's entry is never transferable: its menu (if any) has no „Przekaż pakiet”.
  const childMenu = child.getByRole('button', { name: /^Zarządzaj zgłoszeniem: / })
  if (await childMenu.count()) {
    await childMenu.click()
    await expect(page.getByRole('menu')).toBeVisible()
    await expect(page.getByRole('menuitem', { name: 'Przekaż pakiet' })).toHaveCount(0)
    await page.keyboard.press('Escape')
  }

  // The organizer's last day has passed: the server says no, and the page shows nothing.
  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10)
  await setSettings(event.eventId, { transfer_until: yesterday })
  await page.reload()
  await expect(rows).toHaveCount(2)
  await expect(page.getByRole('link', { name: /Przekaż pakiet/ })).toHaveCount(0)
  const ownMenu = own.getByRole('button', { name: 'Zarządzaj zgłoszeniem: Ola Leśna' })
  if (await ownMenu.count()) {
    await ownMenu.click()
    await expect(page.getByRole('menu')).toBeVisible()
    await expect(page.getByRole('menuitem', { name: 'Przekaż pakiet' })).toHaveCount(0)
  }
  await ctx.close()
})

test('V-63, V-64, V-66 RA6 → RA7 at 390 px: invite, take back, invite again; two recipients open the link, the first takes the package, the second gets the gone copy', async ({ browser }) => {
  const { event, holder } = await paidHolder()
  const regId = holder.reg.id

  // ---- RA6: the holder
  const hctx = await contextFor(browser, holder.email)
  const ra6 = await offline(await hctx.newPage())
  await ra6.setViewportSize({ width: 390, height: 844 })
  await ra6.goto(`/events/${event.slug}/zapisano`)
  await ra6.getByRole('button', { name: /^Zarządzaj zgłoszeniem: / }).click()
  await ra6.getByRole('menuitem', { name: 'Przekaż pakiet' }).click()
  await expect(ra6).toHaveURL(new RegExp(`/events/${event.slug}/przekaz/${regId}$`))
  const page6 = ra6.getByTestId('transfer-invite')
  await expect(page6).toBeVisible()
  await expect(page6.getByTestId('transfer-money')).toHaveText(MONEY)
  const until = (await admin().from('registration_settings').select('transfer_until').eq('event_id', event.eventId).single()).data.transfer_until
  const [, mm, dd] = until.split('-').map(Number)
  await expect(page6).toContainText(`MOŻLIWE DO ${dd}.${String(mm).padStart(2, '0')} · BEZ OPŁATY`)
  await fitsNarrow(ra6)

  // A refusal is in Polish, under the field.
  await ra6.getByLabel('E-mail osoby, która przejmie pakiet').fill(holder.email)
  await ra6.getByRole('button', { name: 'Wyślij zaproszenie' }).click()
  await expect(ra6.getByTestId('transfer-email-error')).toHaveText('To jest adres osoby, która ma ten pakiet.')
  await expect(ra6.getByLabel('E-mail osoby, która przejmie pakiet')).toHaveAttribute('aria-describedby', 'transfer-email-error')

  const first = runnerEmail('first')
  await ra6.getByLabel('E-mail osoby, która przejmie pakiet').fill(first)
  await ra6.getByRole('button', { name: 'Wyślij zaproszenie' }).click()
  await expect(ra6.getByTestId('transfer-pending')).toContainText(`Czeka na ${first}`)
  await fitsNarrow(ra6)
  await ra6.getByRole('button', { name: 'Cofnij zaproszenie' }).click()
  await expect(ra6.getByLabel('E-mail osoby, która przejmie pakiet')).toBeVisible()
  const firstMail = await waitForMail(first, /przekazuje Ci start/)
  const deadToken = firstMail.text.match(TOKEN_RE)[1]

  const recipient = runnerEmail('jan')
  await ra6.getByLabel('E-mail osoby, która przejmie pakiet').fill(recipient)
  await ra6.getByRole('button', { name: 'Wyślij zaproszenie' }).click()
  await expect(ra6.getByTestId('transfer-pending')).toContainText(`Czeka na ${recipient}`)
  const mail = await waitForMail(recipient, /przekazuje Ci start/)
  const token = mail.text.match(TOKEN_RE)[1]

  // ---- RA7: a cancelled link is gone at once
  const dead = await offline(await (await browser.newContext()).newPage())
  await dead.setViewportSize({ width: 390, height: 844 })
  await dead.goto(`/przekazanie#${deadToken}`)
  await expect(dead.getByTestId('transfer-gone')).toContainText(GONE)
  await expect(dead).toHaveURL(/\/przekazanie$/)
  await fitsNarrow(dead)

  // ---- RA7: two people hold the live link (it was forwarded)
  const seen = []
  const ctxA = await browser.newContext()
  const a = await offline(await ctxA.newPage())
  await a.setViewportSize({ width: 390, height: 844 })
  a.on('request', (r) => seen.push(`${r.url()} ${r.headers().referer ?? ''}`))
  const hashAtFirstCall = []
  await a.route('**/edge/transfer-accept', async (route) => {
    if (hashAtFirstCall.length === 0) hashAtFirstCall.push(await a.evaluate(() => window.location.href))
    await route.continue()
  })
  await a.goto(`/przekazanie#${token}`)
  const formA = a.getByTestId('transfer-accept')
  await expect(formA).toBeVisible()
  await expect(a).toHaveURL(/\/przekazanie$/)
  expect(hashAtFirstCall[0]).toMatch(/\/przekazanie$/)
  await expect(formA).toContainText('Ola')
  await expect(formA).not.toContainText('Leśna')
  await expect(formA.getByLabel('Konkurencja · w tej samej cenie (60 zł)')).toBeVisible()
  const options = await formA.getByLabel('Konkurencja · w tej samej cenie (60 zł)').locator('option').allTextContents()
  expect(options.join('|')).toContain('Bieg 9 km')
  expect(options.join('|')).toContain('Bieg 5 km')
  expect(options.join('|')).not.toContain('dzieci')
  await expect(formA.getByTestId('transfer-due')).toHaveText('Do zapłaty: 0 zł.')
  await expect(formA).not.toContainText('PAKIET OPŁACONY')
  await fitsNarrow(a)

  const ctxB = await browser.newContext()
  const b = await offline(await ctxB.newPage())
  await b.setViewportSize({ width: 390, height: 844 })
  await b.goto(`/przekazanie#${token}`)
  await expect(b.getByTestId('transfer-accept')).toBeVisible()

  // A takes it: the form, the code, done.
  await formA.getByLabel('Konkurencja · w tej samej cenie (60 zł)').selectOption(event.categoryIds[1])
  await fillRecipient(a, recipient)
  await a.getByRole('button', { name: 'Przyjmij pakiet' }).click()
  const code = await codeFor(recipient)
  expect(code).toMatch(/^\d{6}$/)
  await opensAtTop(a, 'Sprawdź skrzynkę')
  await a.locator('#reg-code').fill(code)
  await a.getByRole('button', { name: 'Przyjmij pakiet' }).click()
  await expect(a.getByTestId('transfer-done')).toBeVisible()
  await fitsNarrow(a)
  const { data: moved } = await admin().from('registrations').select('status, category_id').eq('event_id', event.eventId).eq('email', recipient)
  expect(moved).toEqual([{ status: 'confirmed', category_id: event.categoryIds[1] }])
  for (const line of seen) expect(line).not.toContain(token)

  // B, still on the form, tries too: the gone copy.
  const other = runnerEmail('drugi')
  await fillRecipient(b, other)
  await b.getByRole('button', { name: 'Przyjmij pakiet' }).click()
  await expect(b.getByTestId('transfer-gone')).toContainText(GONE)
  await opensAtTop(b, 'Link nieaktywny')
  // And the link opened again later is gone straight away.
  const again = await offline(await ctxB.newPage())
  await again.goto(`/przekazanie#${token}`)
  await expect(again.getByTestId('transfer-gone')).toContainText(GONE)

  // RA6 still open on „Czeka na …” after the hand-over: taking the invite back says it was taken
  // (review M-1), and the page offers nothing more.
  await ra6.getByRole('button', { name: 'Cofnij zaproszenie' }).click()
  await expect(ra6.getByTestId('transfer-unavailable')).toContainText('Zaproszenia nie można już cofnąć: zostało przyjęte, cofnięte albo wygasło.')
  await ra6.reload()
  await expect(ra6.getByTestId('transfer-unavailable')).toBeVisible()
  await Promise.all([hctx.close(), ctxA.close(), ctxB.close()])
})

test('V-66 RA7 after registration closed shows the closed badge, and a session on the address needs no code', async ({ browser }) => {
  const { event, holder } = await paidHolder()
  const recipient = runnerEmail('zamkniete')
  const hctx = await contextFor(browser, holder.email)
  const ra6 = await offline(await hctx.newPage())
  await ra6.goto(`/events/${event.slug}/przekaz/${holder.reg.id}`)
  await ra6.getByLabel('E-mail osoby, która przejmie pakiet').fill(recipient)
  await ra6.getByRole('button', { name: 'Wyślij zaproszenie' }).click()
  await expect(ra6.getByTestId('transfer-pending')).toBeVisible()
  const token = (await waitForMail(recipient, /przekazuje Ci start/)).text.match(TOKEN_RE)[1]
  await setSettings(event.eventId, { closes_at: new Date(Date.now() - 60_000).toISOString() })

  const rctx = await contextFor(browser, recipient)
  const page = await offline(await rctx.newPage())
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`/przekazanie#${token}`)
  await expect(page.getByTestId('transfer-closed')).toHaveText('PAKIET OPŁACONY · ZAPISY ZAMKNIĘTE, ALE TEN LINK DZIAŁA')
  await fitsNarrow(page)
  await fillRecipient(page, recipient)
  await page.getByRole('button', { name: 'Przyjmij pakiet' }).click()
  await expect(page.getByTestId('transfer-done')).toBeVisible()
  await opensAtTop(page, 'Jesteś na liście')
  await expect(page.locator('#reg-code')).toHaveCount(0)
  await Promise.all([hctx.close(), rctx.close()])
})

test('carry T8 (e): an unpaid order replaced by an accepted package says why on the order page, with no „Zapisz się ponownie”', async ({ browser }) => {
  const { event, holder } = await paidHolder()
  const recipient = runnerEmail('zamiana')
  const pendingOrder = await orderGroupOk(event, [adult(event.categoryIds[0], 'self', recipient)])
  const inv = await inviteOk(holder.reg.id, holder.profileId, recipient)
  const done = await accept(event, inv.hash, { email: recipient })
  expect(done.error).toBeNull()

  const ctx = await contextFor(browser, recipient)
  const page = await offline(await ctx.newPage())
  await page.goto(`/zamowienie/${pendingOrder.orderId}`)
  const ended = page.getByTestId('order-ended')
  await expect(ended).toContainText('Przejąłeś(-ęłaś) pakiet od innej osoby, więc to nieopłacone zgłoszenie anulowaliśmy.')
  await expect(page.getByTestId('order-again')).toHaveCount(0)
  await expect(page.getByTestId('order-own-entry')).toHaveAttribute('href', `/events/${event.slug}/zapisano`)
  await ctx.close()
})

test('V-65 RA5 on the order page: the action under the payer\'s own line, never under the child\'s', async ({ browser }) => {
  const event = await createPublishedPaidEvent(owner, {
    competitions: [BIEG(), DZIECI], prices: { 'Bieg 9 km': 6000, 'Bieg dzieci 1 km': 2000 },
  })
  await enableTransfers(event)
  const email = runnerEmail('payer')
  const out = await orderGroupOk(event, [adult(event.categoryIds[0], 'self', email), minor(event.categoryIds[1], { firstName: 'Zosia' })])
  const att = await attemptFor(out.orderId, out.total)
  expect((await confirmOk(out.orderId, att.txn, out.total)).outcome).toBe('confirmed')
  const own = (await admin().from('registrations').select('id').eq('order_id', out.orderId).eq('email', email).single()).data

  const ctx = await contextFor(browser, email)
  const page = await offline(await ctx.newPage())
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`/zamowienie/${out.orderId}`)
  const lines = page.getByTestId('order-person')
  await expect(lines).toHaveCount(2)
  await expect(lines.filter({ hasText: 'Ola Leśna' }).getByRole('link', { name: 'Przekaż pakiet innej osobie →' }))
    .toHaveAttribute('href', `/events/${event.slug}/przekaz/${own.id}`)
  await expect(lines.filter({ hasText: 'Zosia' }).getByRole('link', { name: /Przekaż pakiet/ })).toHaveCount(0)
  await fitsNarrow(page)

  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10)
  await setSettings(event.eventId, { transfer_until: yesterday })
  await page.reload()
  await expect(lines).toHaveCount(2)
  await expect(page.getByRole('link', { name: /Przekaż pakiet/ })).toHaveCount(0)
  await ctx.close()
})

test('I-2 a recipient who already has a paid start: after the code, the form names it by the button and on the focused e-mail field', async ({ browser }) => {
  const { event, holder } = await paidHolder()
  const recipient = runnerEmail('juz-jest')
  await paidEntry(event, { email: recipient, categoryId: event.categoryIds[1] })
  const inv = await inviteOk(holder.reg.id, holder.profileId, runnerEmail('adres-zaproszenia'))

  const page = await offline(await (await browser.newContext()).newPage())
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`/przekazanie#${inv.token}`)
  await expect(page.getByTestId('transfer-accept')).toBeVisible()
  await fillRecipient(page, recipient)
  await page.getByRole('button', { name: 'Przyjmij pakiet' }).click()
  const code = await codeFor(recipient)
  await page.locator('#reg-code').fill(code)
  await page.getByRole('button', { name: 'Przyjmij pakiet' }).click()

  const DUP = 'Masz już opłacony start na tych zawodach.'
  await expect(page.getByTestId('transfer-error')).toHaveText(DUP)
  await expect(page.locator('#p-email-error')).toHaveText(DUP)
  await expect(page.locator('#p-email')).toBeFocused()
  await page.context().close()
})

// ---------------------------------------------------------------- 10b fix round 1

const REFUND_PENDING = 'Trwa zwrot wpłaty za ten pakiet — przekazanie jest niemożliwe.'
const zgloszenia = (eventId) => `/klub/zatyrani-test/wydarzenia/${eventId}/zgloszenia`

async function reserveRefund(holder, grosze = 1000) {
  const { data: lines } = await admin().from('order_lines').select('id, kind').eq('registration_id', holder.reg.id)
  const ownerId = (await admin().from('profiles').select('id').eq('email', 'owner@zatyrani-test.local').single()).data.id
  const { data, error } = await admin().rpc('reserve_organizer_refund', {
    p_line_id: lines.find((l) => l.kind === 'entry').id, p_grosze: grosze, p_actor: ownerId, p_request_key: crypto.randomUUID(),
  })
  if (error) throw error
  return data.refundId
}

test('V-87 M-1 a refund in flight: RA5 and B3 offer no transfer, RA6 says why, RA7 refuses before any code and keeps the link; once dpay rejects it, all come back', async ({ browser }) => {
  const { event, holder } = await paidHolder()
  const inv = await inviteOk(holder.reg.id, holder.profileId, runnerEmail('czeka'))
  const refundId = await reserveRefund(holder)

  // RA5: the holder's row has no „Przekaż pakiet”.
  const hctx = await contextFor(browser, holder.email)
  const ra5 = await offline(await hctx.newPage())
  await ra5.goto(`/events/${event.slug}/zapisano`)
  await expect(ra5.getByTestId('done-person')).toHaveCount(1)
  await expect(ra5.getByRole('link', { name: /Przekaż pakiet/ })).toHaveCount(0)
  const ra5Menu = ra5.getByRole('button', { name: /^Zarządzaj zgłoszeniem: / })
  if (await ra5Menu.count()) {
    await ra5Menu.click()
    await expect(ra5.getByRole('menu')).toBeVisible()
    await expect(ra5.getByRole('menuitem', { name: 'Przekaż pakiet' })).toHaveCount(0)
    await ra5.keyboard.press('Escape')
  }
  // RA6 reached by its address: the reason, no form.
  await ra5.goto(`/events/${event.slug}/przekaz/${holder.reg.id}`)
  await expect(ra5.getByTestId('transfer-unavailable')).toContainText(REFUND_PENDING)
  await expect(ra5.getByLabel('E-mail osoby, która przejmie pakiet')).toHaveCount(0)

  // B3: ⋯ has no „Przekaż pakiet”.
  const octx = await contextFor(browser, 'owner@zatyrani-test.local')
  const b3 = await offline(await octx.newPage())
  await b3.goto(zgloszenia(event.eventId))
  await b3.getByRole('button', { name: /^Akcje — / }).first().click()
  await expect(b3.getByRole('menu')).toBeVisible()
  await expect(b3.getByRole('menuitem', { name: 'Przekaż pakiet', exact: true })).toHaveCount(0)
  await b3.keyboard.press('Escape')

  // RA7: the refusal on load, before the form or a code; the link is kept for later.
  const before = (await messagesTo(inv.toEmail)).length
  const ra7 = await offline(await (await browser.newContext()).newPage())
  await ra7.goto(`/przekazanie#${inv.token}`)
  await expect(ra7.getByTestId('transfer-load-error')).toContainText(REFUND_PENDING)
  await expect(ra7.getByTestId('transfer-accept')).toHaveCount(0)
  await expect(ra7.locator('#reg-code')).toHaveCount(0)
  expect((await messagesTo(inv.toEmail)).length).toBe(before)

  // dpay rejects the refund: everything is offered again, and the same link opens the form.
  const { error } = await admin().rpc('finish_organizer_refund', { p_refund_id: refundId, p_outcome: 'rejected' })
  expect(error).toBeNull()
  await ra7.getByRole('button', { name: 'Spróbuj ponownie' }).click()
  await expect(ra7.getByTestId('transfer-accept')).toBeVisible()
  await ra5.goto(`/events/${event.slug}/zapisano`)
  await ra5.getByRole('button', { name: /^Zarządzaj zgłoszeniem: / }).click()
  await expect(ra5.getByRole('menuitem', { name: 'Przekaż pakiet' })).toHaveCount(1)
  await ra5.keyboard.press('Escape')
  await b3.reload()
  await b3.getByRole('button', { name: /^Akcje — / }).first().click()
  await expect(b3.getByRole('menuitem', { name: 'Przekaż pakiet', exact: true })).toHaveCount(1)
  await Promise.all([hctx.close(), octx.close(), ra7.context().close()])
})

test('V-89 a refund dialog opened before a transfer landed is refused when submitted: „Zgłoszenie zmieniło się — odśwież listę.” and nothing is refunded', async ({ browser }) => {
  const { event, holder } = await paidHolder()
  const octx = await contextFor(browser, 'owner@zatyrani-test.local')
  const b3 = await offline(await octx.newPage())
  await b3.goto(zgloszenia(event.eventId))
  await b3.getByRole('button', { name: /^Akcje — / }).first().click()
  await b3.getByRole('menuitem', { name: 'Zwróć wpłatę', exact: true }).click()
  const dialog = b3.getByRole('dialog', { name: 'Zwróć wpłatę' })
  await dialog.getByLabel('Kwota zwrotu — Opłata startowa').fill('20')

  // Meanwhile the holder's invite is taken.
  const inv = await inviteOk(holder.reg.id, holder.profileId, runnerEmail('nowy'))
  const done = await accept(event, inv.hash, { email: inv.toEmail })
  expect(done.error).toBeNull()

  await dialog.getByRole('button', { name: 'Zwróć 20,00 zł', exact: true }).click()
  await expect(dialog.getByTestId('dialog-error')).toHaveText('Zgłoszenie zmieniło się — odśwież listę.')
  const { data: refunds } = await admin().from('refunds').select('id').eq('order_id', holder.orderId)
  expect(refunds).toEqual([])
  await octx.close()
})
