// Extras shop („Sklepik”), task 4: buying through create-shop-order, paying (again) through pay-order,
// the order view and the buyer's e-mails (confirmation, its resend, an automatic refund). LOCAL stack
// plus the mocked dpay; every event and address is random.
import { test, before, after, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import postgres from 'postgres'
import { readFileSync } from 'node:fs'
import { EDGE_PROXY, localEnv, resetThrottle, sessionFor, withRetiredListUnreadable } from './helpers/stack.js'
import { fetchEdge } from './helpers/retiredWorkerRetry.js'
import { lastCodeFor, messagesTo, startCapture, tagsFor } from './helpers/emailCapture.js'
import { acceptAgreement, callFn, createPublishedPaidEvent, makeClub } from './helpers/registrationFixtures.js'
import { dpayMode, dpayReset, dpayTransactions, payMock, replayIpn, startDpayMock } from './helpers/dpayControl.js'
import { DPAY_MOCK_PORT } from './helpers/dpayMock.js'
import { db, expireNow, one, orderOf, orderOk, rows, rpc, runnerEmail, setSettings } from './helpers/orders.js'
import { warsawDay } from './helpers/cart.js'
import {
  assertStockInvariant, buyShop, makeProduct, paidShop, pickupTicks, setExtra, shopEvent, shownPickup, soldOf,
} from './helpers/shop.js'
import { PICKUP_TEXT_VERSION, SHOP_ORDER_REFUSALS } from '../../supabase/functions/_shared/registration/shop.js'
import { SERVICE_REGULAMIN_VERSION } from '../../supabase/functions/_shared/registration/giftVouchers.js'
import { retireEmail } from '../../supabase/functions/_shared/deletedEmails.js'

const JOBS_SECRET = readFileSync(new URL('./functions.env', import.meta.url), 'utf8')
  .match(/^REGISTRATION_JOBS_SECRET=(.*)$/m)?.[1]?.trim()
const SHIRT = 8000
const MUG = 3500
const FIRST_LINE = 'Zamówienie odbierzesz tylko na miejscu. Nie wysyłamy zamówień.'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

let owner, stopCapture, stopMock
before(async () => {
  stopCapture = await startCapture()
  stopMock = await startDpayMock()
  await resetThrottle()
  await dpayReset()
  await acceptAgreement('zatyrani-test')
  owner = await sessionFor('owner@zatyrani-test.local')
})
after(async () => {
  if (stopMock) await stopMock()
  if (stopCapture) await stopCapture()
})

const variantsSeen = new Set()
afterEach(async () => {
  await dpayReset()
  for (const id of variantsSeen) await assertStockInvariant(id)
  variantsSeen.clear()
})

/** A race selling a T-shirt (M, L) and a mug → { event, M, L, K, shirt }. */
async function shop({ stock = 10, name = 'Koszulka', session = owner, ...eventOpts } = {}) {
  const event = await shopEvent(session, eventOpts)
  const shirt = await makeProduct(event, { name, price: SHIRT, variants: [['M', stock], ['L', stock]] })
  const mug = await makeProduct(event, { name: 'Kubek', price: MUG, variants: [['Kubek', stock]] })
  const { M, L } = shirt.variants
  const K = mug.variants.Kubek
  for (const v of [M, L, K]) variantsSeen.add(v.id)
  return { event, M, L, K, shirt: shirt.extra }
}

const randomIp = () => `198.51.100.${crypto.randomInt(1, 255)}`
async function call(body, { session = null, ip = randomIp(), headers = {}, fn = 'create-shop-order' } = {}) {
  const res = await fetchEdge(`${localEnv().functionsUrl}/${fn}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json', ...EDGE_PROXY, 'x-forwarded-for': ip, 'user-agent': 'shop-test',
      ...(session ? { cookie: session.cookie } : {}), ...headers,
    },
    body: JSON.stringify(body),
  })
  const text = await res.text()
  let json
  try { json = JSON.parse(text) } catch { json = { raw: text } }
  return { status: res.status, body: json, text, setCookie: res.headers.get('set-cookie') }
}

/** The page's request: two T-shirts (M) and a mug, both ticks, the pickup as shown. */
async function buyBody({ event, M, K }, email, over = {}) {
  return {
    slug: event.slug, items: [{ variantId: M.id, qty: 2 }, { variantId: K.id, qty: 1 }],
    buyer: { firstName: 'Ola', lastName: 'Leśna', email },
    serviceRegulamin: true, pickupOnly: true, shownPickup: await shownPickup(event.eventId),
    displayedTotal: 2 * SHIRT + MUG, ...over,
  }
}
/** A shop order bought through the function by a fresh signed-in buyer → { orderId, txn, email, session }. */
async function bought(s, over = {}) {
  const email = runnerEmail('shop-buy')
  const session = await sessionFor(email)
  const r = await call(await buyBody(s, email, over), { session })
  assert.equal(r.status, 201, r.text)
  const { orderId, redirectUrl } = r.body.data
  return { orderId, email, session, txn: (await one('payment_attempts', { order_id: orderId })).dpay_transaction_id, redirectUrl }
}
const ordersOf = (event) => rows('orders', { event_id: event.eventId })
async function mails(email, prefix, n = 1) {
  const found = async () => (await messagesTo(email)).filter((m) => m.subject.startsWith(prefix))
  for (let i = 0; i < 40 && (await found()).length < n; i++) await sleep(200)
  await sleep(300)
  return found()
}
async function jobs() {
  const res = await fetchEdge(`${localEnv().functionsUrl}/registration-jobs`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-jobs-secret': JOBS_SECRET }, body: '{}',
  })
  assert.equal(res.status, 200)
  return (await res.json()).data
}
async function setOrder(id, values) {
  const { error } = await db().from('orders').update(values).eq('id', id)
  if (error) throw error
}

test('SH-35 a signed-in buyer: the order, both ticks, the dpay payment and one confirmation e-mail', async () => {
  const s = await shop({ name: 'Koszulka <b>2027</b>' })
  const rs = await one('registration_settings', { event_id: s.event.eventId })
  const b = await bought(s)
  assert.ok(b.redirectUrl.startsWith(`http://localhost:${DPAY_MOCK_PORT}/pay/`), b.redirectUrl)

  const pending = await orderOf(b.orderId)
  assert.deepEqual([pending.kind, pending.status, pending.buyer_email, pending.buyer_name, pending.total],
    ['shop', 'pending', b.email, 'Ola Leśna', 2 * SHIRT + MUG])
  const ticks = (await rows('order_acceptances', { order_id: b.orderId })).sort((x, y) => x.kind.localeCompare(y.kind))
  assert.deepEqual(ticks.map((t) => [t.kind, t.text_version]), [['pickup_only', PICKUP_TEXT_VERSION], ['service_regulamin', SERVICE_REGULAMIN_VERSION]])
  assert.deepEqual(ticks[0].detail, await shownPickup(s.event.eventId))
  assert.ok(ticks.every((t) => t.ip?.startsWith('198.51.100.') && t.user_agent === 'shop-test'))

  await payMock(b.txn, 'paid')
  await replayIpn(b.txn, { times: 2 })
  const paid = await orderOf(b.orderId)
  assert.equal(paid.status, 'paid')
  assert.ok(paid.confirmation_sent_at)
  const sent = await mails(b.email, 'Odbiór na miejscu — ')
  assert.equal(sent.length, 1, 'one e-mail, however often dpay calls')
  assert.equal(sent[0].subject, `Odbiór na miejscu — ${rs.name}`)
  assert.equal(sent[0].text.split('\n')[0], FIRST_LINE)
  for (const part of ['Koszulka <b>2027</b>, M × 2', 'Kubek × 1', '195,00 zł', 'Nieborowice', 'zapisy@klub.example', `http://localhost:5173/zamowienie/${b.orderId}`]) {
    assert.ok(sent[0].text.includes(part), part)
  }
  assert.ok(sent[0].html.includes('Koszulka &lt;b&gt;2027&lt;/b&gt;') && !sent[0].html.includes('<b>2027'), 'escaped')
  const tags = tagsFor(sent[0], b.email)
  assert.deepEqual([tags.kind, tags.to_role, tags.order_id], ['shop_confirmation', 'buyer', b.orderId])
  assert.equal((await messagesTo(b.email)).filter((m) => /zgłoszen/i.test(m.subject)).length, 0)
  for (const table of ['registrations', 'participants']) assert.equal((await rows(table, { event_id: s.event.eventId })).length, 0, table)
})

test('SH-36 without a session: the ticks are checked first, then the e-mail code, which logs the buyer in', async () => {
  const s = await shop()
  const email = runnerEmail('shop-code')
  for (const over of [{ pickupOnly: false }, { serviceRegulamin: false }, { pickupOnly: 'true' }, { pickupOnly: undefined }]) {
    const r = await call(await buyBody(s, email, over))
    assert.deepEqual([r.status, r.body.code], [422, 'acceptances'], r.text)
  }
  const { data: spent, error } = await db().from('otp_throttle').select('key').eq('key', `order:${email}`)
  assert.equal(error, null)
  assert.deepEqual(spent, [], 'nothing counted before the ticks')

  const anonymous = await call(await buyBody(s, email))
  assert.deepEqual([anonymous.status, anonymous.body.code], [401, 'code_required'])
  assert.equal((await ordersOf(s.event)).length, 0)

  const asked = await callFn('auth-request-code', null, { email })
  assert.equal(asked.status, 200, JSON.stringify(asked.body))
  let code = null
  for (let i = 0; i < 20 && !code; i++) { code = await lastCodeFor(email); if (!code) await sleep(250) }
  const r = await call(await buyBody(s, email, { code }))
  assert.equal(r.status, 201, r.text)
  assert.match(r.setCookie ?? '', /leszy_session=/)
  const order = await orderOf(r.body.data.orderId)
  assert.deepEqual([order.kind, order.buyer_email], ['shop', email])
  assert.ok(order.buyer_profile_id)
})

test('SH-37 every refusal answers its status, code and text, and writes nothing', async () => {
  const s = await shop({ stock: 3 })
  const email = runnerEmail('shop-ref')
  const session = await sessionFor(email)
  const refused = async (over, status, code, { headers, target = s } = {}) => {
    const before = (await ordersOf(target.event)).length
    const r = await call(await buyBody(target, email, over), { session, headers })
    assert.deepEqual([r.status, r.body.code], [status, code], `${code}: ${r.text}`)
    if (SHOP_ORDER_REFUSALS[code] && !['invalid_cart', 'extra_sold_out', 'extra_unavailable'].includes(code)) assert.equal(r.body.error, SHOP_ORDER_REFUSALS[code][1])
    assert.ok(r.body.error)
    assert.equal((await ordersOf(target.event)).length, before, `${code} wrote nothing`)
    return r.body
  }

  await refused({}, 409, 'shop_closed', { headers: { 'x-registration-money': 'off' } })
  await refused({ displayedTotal: '195' }, 400, 'invalid_total')
  await refused({ slug: 'nie-ma-takiego-biegu' }, 404, undefined)
  for (const items of [[], undefined, [{ variantId: s.M.id, qty: 11 }], [{ variantId: 'x', qty: 1 }]]) await refused({ items }, 422, 'invalid_cart')
  const fields = await refused({ buyer: { firstName: '', lastName: 'L', email: 'x@gmail..com' } }, 422, 'fields')
  assert.deepEqual(Object.keys(fields.fields).sort(), ['email', 'firstName'])

  // The price and the pickup: the current values come back for the page to show.
  assert.equal((await refused({ displayedTotal: 100 }, 409, 'price_changed')).total, 2 * SHIRT + MUG)
  const shown = await shownPickup(s.event.eventId)
  await setSettings(s.event.eventId, { place_details: 'Nowa polana' })
  const now = await shownPickup(s.event.eventId)
  assert.notDeepEqual(now, shown)
  assert.deepEqual((await refused({ shownPickup: shown }, 409, 'pickup_changed')).pickup, now)
  assert.deepEqual((await refused({ shownPickup: undefined }, 409, 'pickup_changed')).pickup, now)

  // Which of the products it is, with its name as stored; a variant of another race is not named.
  const mugAndShirts = { items: [{ variantId: s.K.id, qty: 1 }, { variantId: s.M.id, qty: 4 }], displayedTotal: MUG + 4 * SHIRT }
  assert.equal((await refused(mugAndShirts, 409, 'extra_sold_out')).error, 'Wyprzedane: nie ma już tylu sztuk produktu „Koszulka, M”.')
  await refused({ items: [{ variantId: s.K.id, qty: 4 }, { variantId: s.M.id, qty: 1 }], displayedTotal: 4 * MUG + SHIRT }, 409, 'extra_sold_out')
    .then((b) => assert.equal(b.error, 'Wyprzedane: nie ma już tylu sztuk produktu „Kubek”.'))
  await setExtra(s.shirt.id, { shop_enabled: false })
  assert.equal((await refused({}, 409, 'extra_unavailable')).error, 'Produktu „Koszulka, M” nie można już kupić.')
  const foreign = await shop({ name: 'Cudzy' })
  const both = { items: [{ variantId: foreign.M.id, qty: 1 }], displayedTotal: SHIRT }
  assert.equal((await refused(both, 409, 'extra_unavailable')).error, SHOP_ORDER_REFUSALS.extra_unavailable[1])
  await setExtra(s.shirt.id, { shop_enabled: true })

  await buyShop(s.event, { email, items: [{ variantId: s.K.id, qty: 1 }] })
  await buyShop(s.event, { email, items: [{ variantId: s.K.id, qty: 1 }] })
  await refused({ items: [{ variantId: s.M.id, qty: 1 }], displayedTotal: SHIRT }, 409, 'too_many_pending')

  await setSettings(s.event.eventId, { state: 'closed' })
  await refused({}, 409, 'shop_closed')
  await setSettings(s.event.eventId, { state: 'draft' })
  await refused({}, 404, undefined)
})

test('SH-37 a disabled club has no shop', async () => {
  const slug = `sklep-${crypto.randomBytes(4).toString('hex')}`
  const club = await makeClub({ slug })
  const s = await shop({ clubSlug: slug, session: await sessionFor(club.ownerEmail) })
  const { error } = await db().from('clubs').update({ registration_enabled: false }).eq('id', club.clubId)
  assert.equal(error, null)
  const email = runnerEmail('shop-club')
  const r = await call(await buyBody(s, email), { session: await sessionFor(email) })
  assert.equal(r.status, 404, r.text)
})

test('SH-38 buying and paying again after closes_at, until the order\'s own expiry', async () => {
  const s = await shop()
  await setSettings(s.event.eventId, {
    opens_at: new Date(Date.now() - 3 * 86_400_000).toISOString(), closes_at: new Date(Date.now() - 3_600_000).toISOString(),
  })
  const b = await bought(s)
  const again = await callFn('pay-order', b.session, { orderId: b.orderId })
  assert.equal(again.status, 200, JSON.stringify(again.body))
  assert.equal((await rows('payment_attempts', { order_id: b.orderId })).length, 2)
  const view = await callFn('order-status', b.session, { orderId: b.orderId })
  assert.deepEqual([view.body.data.status, view.body.data.closesAt, view.body.data.full], ['pending', null, false])

  const stranger = await callFn('pay-order', await sessionFor(runnerEmail('shop-other')), { orderId: b.orderId })
  assert.equal(stranger.status, 404)

  // Past expires_at before the expiry job ran, then expired, cancelled and paid: the shop's own words.
  // Cancelling („Anuluj zamówienie”) answers in the same words once the order has ended.
  const refused = async (orderId, session, code, fn = 'pay-order') => {
    const r = await callFn(fn, session, { orderId })
    assert.deepEqual([r.status, r.body.code], [409, code], JSON.stringify(r.body))
    assert.match(r.body.error, /amówienie/)
    assert.doesNotMatch(r.body.error, /głoszeni|zapis/i)
  }
  await setOrder(b.orderId, { expires_at: new Date(Date.now() - 1000).toISOString() })
  await refused(b.orderId, b.session, 'expired')
  await expireNow(b.orderId)
  await refused(b.orderId, b.session, 'expired')
  await refused(b.orderId, b.session, 'expired', 'cancel-my-order')
  const c = await bought(s)
  assert.equal((await rpc('cancel_order', { p_order_id: c.orderId, p_reason: 'buyer_cancelled' })).error, null)
  await refused(c.orderId, c.session, 'cancelled')
  await refused(c.orderId, c.session, 'cancelled', 'cancel-my-order')
  const p = await bought(s)
  await payMock(p.txn, 'paid')
  await refused(p.orderId, p.session, 'paid')
  await refused(p.orderId, p.session, 'paid', 'cancel-my-order')
})

const payOrder = (b, over = {}, opts = {}) => call({ orderId: b.orderId, ...over }, { session: b.session, fn: 'pay-order', ...opts })
const attemptsOf = async (b) => (await rows('payment_attempts', { order_id: b.orderId })).length

test('SH-138 pay-order after the club changed the pickup: refused with the current one until the buyer ticks it', async () => {
  const s = await shop()
  const b = await bought(s)
  assert.equal(await attemptsOf(b), 1, 'the first payment asks nothing twice')
  const first = await shownPickup(s.event.eventId)
  const refused = async (over, what) => {
    const known = (await dpayTransactions()).length
    const r = await payOrder(b, over)
    assert.deepEqual([r.status, r.body.code], [409, 'pickup_changed'], `${what}: ${r.text}`)
    assert.equal(r.body.error, 'Zmieniło się miejsce lub czas odbioru. Sprawdź je przed zapłatą.')
    assert.deepEqual(r.body.pickup, await shownPickup(s.event.eventId), what)
    assert.equal(r.body.data, undefined)
    assert.deepEqual([await attemptsOf(b), (await pickupTicks(b.orderId)).length], [1, 1], `${what}: nothing written`)
    assert.equal((await dpayTransactions()).length, known, `${what}: dpay was not asked`)
  }
  await setSettings(s.event.eventId, { place_details: 'Hala' })
  const second = await shownPickup(s.event.eventId)
  await refused({}, 'a page that sends no tick')
  await refused({ pickupOnly: true, shownPickup: first }, 'a page left open with the old pickup')
  await refused({ pickupOnly: true }, 'a tick for nothing')
  for (const pickupOnly of [false, 'true', undefined]) await refused({ pickupOnly, shownPickup: second }, `no tick: ${pickupOnly}`)
  await setSettings(s.event.eventId, { place_details: 'Szkoła' })
  await refused({ pickupOnly: true, shownPickup: second }, 'changed again before the click')

  const tick = { pickupOnly: true, shownPickup: await shownPickup(s.event.eventId) }
  await dpayMode({ registerFails: true })
  assert.equal((await payOrder(b, tick)).status, 502)
  assert.equal((await pickupTicks(b.orderId)).length, 1, 'no payment opened, so no tick is stored')
  await dpayMode({ registerFails: false })

  const paid = await payOrder(b, tick, { ip: '198.51.100.200', headers: { 'user-agent': 'second browser' } })
  assert.equal(paid.status, 200, paid.text)
  assert.ok(paid.body.data.redirectUrl)
  const [old, now] = await pickupTicks(b.orderId)
  assert.deepEqual([old.detail, old.user_agent], [first, 'shop-test'])
  assert.deepEqual([now.detail, now.text_version, now.ip, now.user_agent], [tick.shownPickup, PICKUP_TEXT_VERSION, '198.51.100.200', 'second browser'])
  const view = async () => (await callFn('order-status', b.session, { orderId: b.orderId })).body.data.shop
  assert.equal((await view()).pickupChanged, false, 'the newest tick counts')
  assert.equal((await payOrder(b)).status, 200)
  assert.equal((await pickupTicks(b.orderId)).length, 2)
})

test('SH-138 pay-order with the pickup removed: its own refusal with the contact; the order can still be cancelled', async () => {
  const s = await shop()
  await setSettings(s.event.eventId, { contact_phone: '500600700' })
  const b = await bought(s)
  const shown = await shownPickup(s.event.eventId)
  assert.equal((await db().from('office_hours').delete().eq('event_id', s.event.eventId)).error, null)
  for (const over of [{}, { pickupOnly: true, shownPickup: shown }]) {
    const r = await payOrder(b, over)
    assert.deepEqual([r.status, r.body], [409, {
      error: 'Organizator nie podał teraz miejsca odbioru, więc zamówienia nie można opłacić. Kontakt: zapisy@klub.example, 500600700',
      code: 'pickup_missing',
    }])
  }
  assert.equal(await attemptsOf(b), 1)
  assert.equal((await callFn('cancel-my-order', b.session, { orderId: b.orderId })).status, 200)
  // A payment that was on its way comes back in full.
  await payMock(b.txn, 'paid')
  const [refund] = await rows('refunds', { order_id: b.orderId })
  assert.deepEqual([refund.reason, refund.amount], ['cancelled', 2 * SHIRT + MUG])
})

test('SH-138 pay-order of an entry: no pickup is asked, and a tick sent along is ignored', async () => {
  const event = await createPublishedPaidEvent(owner)
  const email = runnerEmail('entry')
  const { orderId } = await orderOk(event, { emails: [email] })
  const b = { orderId, session: await sessionFor(email) }
  for (const over of [{}, { pickupOnly: true, shownPickup: { place: 'X' } }]) assert.equal((await payOrder(b, over)).status, 200)
  assert.equal(await attemptsOf(b), 2)
  assert.equal((await rows('order_acceptances', { order_id: orderId })).length, 0)
})

test('SH-139 the pickup changes between the new order and its first payment: 409 for a new tick, the order cancelled, its pieces back', async () => {
  const s = await shop()
  const email = runnerEmail('first-pay')
  const session = await sessionFor(email)
  const sql = postgres(localEnv().dbUrl, { max: 1, onnotice: () => {} })
  // LOCAL stack only: the club's change lands right after this event's order was made.
  const during = async (change, run) => {
    await sql.unsafe(`
      CREATE OR REPLACE FUNCTION public.test_shop_pickup_moves() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.kind = 'pickup_only' AND EXISTS (SELECT 1 FROM public.orders o WHERE o.id = NEW.order_id AND o.event_id = '${s.event.eventId}') THEN
          ${change};
        END IF;
        RETURN NEW;
      END $$;
      DROP TRIGGER IF EXISTS test_shop_pickup_moves ON public.order_acceptances;
      CREATE TRIGGER test_shop_pickup_moves AFTER INSERT ON public.order_acceptances
        FOR EACH ROW EXECUTE FUNCTION public.test_shop_pickup_moves();`)
    try { return await run() } finally {
      await sql.unsafe('DROP TRIGGER IF EXISTS test_shop_pickup_moves ON public.order_acceptances; DROP FUNCTION IF EXISTS public.test_shop_pickup_moves();')
    }
  }
  const buy = async () => call(await buyBody(s, email), { session })
  const nothingLeft = async (n) => {
    const orders = await ordersOf(s.event)
    assert.deepEqual(orders.map((o) => o.status), Array(n).fill('cancelled'))
    for (const o of orders) assert.equal((await rows('payment_attempts', { order_id: o.id })).length, 0)
    assert.equal(await soldOf(s.M.id), 0)
  }
  try {
    const moved = await during(`UPDATE public.registration_settings SET place_details = 'Hala' WHERE event_id = '${s.event.eventId}'`, buy)
    assert.deepEqual([moved.status, moved.body.code, moved.body.error], [409, 'pickup_changed', SHOP_ORDER_REFUSALS.pickup_changed[1]], moved.text)
    assert.deepEqual(moved.body.pickup, await shownPickup(s.event.eventId))
    await nothingLeft(1)
    const gone = await during(`DELETE FROM public.office_hours WHERE event_id = '${s.event.eventId}'`, buy)
    assert.deepEqual([gone.status, gone.body.code], [409, 'shop_closed'], gone.text)
    await nothingLeft(2)
  } finally { await sql.end() }
})

test('SH-39 dpay down: 502 names the order, which keeps its stock and is paid from the order page', async () => {
  const s = await shop()
  await dpayMode({ registerFails: true })
  const email = runnerEmail('shop-502')
  const session = await sessionFor(email)
  const r = await call(await buyBody(s, email), { session })
  assert.deepEqual([r.status, r.body.code], [502, 'dpay_unavailable'], r.text)
  assert.equal((await orderOf(r.body.orderId)).status, 'pending')
  assert.equal(await soldOf(s.M.id), 2)
  await dpayMode({ registerFails: false })
  const pay = await callFn('pay-order', session, { orderId: r.body.orderId })
  assert.equal(pay.status, 200, JSON.stringify(pay.body))
  await payMock((await one('payment_attempts', { order_id: r.body.orderId })).dpay_transaction_id, 'paid')
  assert.equal((await orderOf(r.body.orderId)).status, 'paid')
})

test('SH-43 order-status shows the buyer the products, the current pickup and the contact; nobody else', async () => {
  const s = await shop()
  await setSettings(s.event.eventId, { contact_phone: '500600700' })
  const b = await bought(s)
  const read = async () => (await callFn('order-status', b.session, { orderId: b.orderId })).body.data
  const lines = await rows('order_lines', { order_id: b.orderId })
  const lineOf = (v) => lines.find((l) => l.extra_variant_id === v.id).id
  const ticked = await shownPickup(s.event.eventId)

  const d = await read()
  assert.deepEqual([d.kind, d.status, d.total, d.latePayment, d.lines], ['shop', 'pending', 2 * SHIRT + MUG, null, []])
  assert.deepEqual(d.amounts, { entryTotal: 0, extrasTotal: 2 * SHIRT + MUG, donation: 0, total: 2 * SHIRT + MUG, refunded: 0 })
  assert.deepEqual(d.shop, {
    items: [
      { lineId: lineOf(s.M), name: 'Koszulka', variant: 'M', qty: 2, amount: 2 * SHIRT, refunded: 0, withdrawnAt: null },
      { lineId: lineOf(s.K), name: 'Kubek', variant: 'Kubek', qty: 1, amount: MUG, refunded: 0, withdrawnAt: null },
    ],
    pickup: ticked,
    pickupChanged: false,
    pickupRemoved: false,
    contact: { email: 'zapisy@klub.example', phone: '500600700' },
  })

  await setSettings(s.event.eventId, { place_details: 'Nowa polana' })
  const moved = await shownPickup(s.event.eventId)
  const { shop: now } = await read()
  assert.deepEqual([now.pickup, now.pickupChanged], [moved, true], 'the current pickup, not the ticked one')
  const { error } = await db().from('office_hours').delete().eq('event_id', s.event.eventId)
  assert.equal(error, null)
  const gone = (await read()).shop
  assert.deepEqual([gone.pickup, gone.pickupRemoved, gone.pickupChanged], [ticked, true, false], 'the ticked one, marked, when the club has none now')
  const listed = (await callFn('my-registrations', b.session, {})).body.purchases
  assert.deepEqual(listed.map((p) => [p.orderId, p.pickupRemoved]), [[b.orderId, true]])

  assert.equal((await callFn('order-status', null, { orderId: b.orderId })).status, 401)
  assert.equal((await callFn('order-status', await sessionFor(runnerEmail('shop-other')), { orderId: b.orderId })).status, 404)
})

test('SH-44 the job re-sends a lost confirmation once; never to an erased, retired or fully refunded buyer', async () => {
  const s = await shop()
  const items = [{ variantId: s.M.id, qty: 1 }]
  const buy = (tag) => { const email = runnerEmail(tag); return paidShop(s.event, { email, items }).then((o) => ({ ...o, email })) }
  const lost = await buy('shop-lost')
  const erased = await buy('shop-erased')
  const retired = await buy('shop-retired')
  const refunded = await buy('shop-refunded')
  const fresh = await buy('shop-fresh')
  for (const o of [lost, erased, retired, refunded]) await setOrder(o.orderId, { paid_at: new Date(Date.now() - 11 * 60_000).toISOString() })
  await setOrder(erased.orderId, { buyer_email: null })
  await retireEmail(db(), retired.email)
  const [line] = await rows('order_lines', { order_id: refunded.orderId })
  const reserved = await rpc('reserve_organizer_refund', {
    p_line_id: line.id, p_grosze: SHIRT, p_actor: owner.profileId ?? (await one('profiles', { email: 'owner@zatyrani-test.local' })).id,
    p_request_key: crypto.randomUUID(), p_registration_id: null,
  })
  assert.equal(reserved.error, null)
  assert.equal((await rpc('finish_organizer_refund', { p_refund_id: reserved.data.refundId, p_outcome: 'accepted' })).error, null)

  const first = await jobs()
  assert.ok(first.shopConfirmationsResent >= 1, JSON.stringify(first))
  const second = await jobs()
  assert.equal(second.shopConfirmationsResent, 0)
  assert.equal((await mails(lost.email, 'Odbiór na miejscu — ')).length, 1, 'once')
  for (const o of [erased, retired, refunded, fresh]) {
    assert.equal((await messagesTo(o.email)).filter((m) => m.subject.startsWith('Odbiór')).length, 0)
  }
  for (const o of [lost, erased, retired, refunded]) {
    assert.deepEqual((await rows('operator_alerts', { order_id: o.orderId })).filter((a) => /email/.test(a.kind)), [])
  }
})

test('F-28 the list of retired addresses cannot be read: nobody buys, and the job alerts instead of sending a lost confirmation', async () => {
  const s = await shop()
  const email = runnerEmail('shop-unread')
  const items = [{ variantId: s.M.id, qty: 1 }]
  const { orderId } = await paidShop(s.event, { email, items })
  await setOrder(orderId, { paid_at: new Date(Date.now() - 11 * 60_000).toISOString() })
  const order = await buyBody(s, email)
  const session = await sessionFor(email)
  await withRetiredListUnreadable(async () => {
    const r = await call(order, { session })
    assert.equal(r.status, 500, JSON.stringify(r.body))
    await jobs()
  })
  assert.equal((await rows('orders', { event_id: s.event.eventId })).length, 1)
  assert.deepEqual(await messagesTo(email), [])
  assert.deepEqual((await rows('operator_alerts', { order_id: orderId })).map((a) => a.kind), ['confirmation_email_failed'])
})

test('SH-45 a payment that comes back: one e-mail naming the products and the reason, never an entry', async () => {
  const refundMail = async (b, words) => {
    const sent = await mails(b.email, 'Płatność zwrócona — ')
    assert.equal(sent.length, 1, words.source)
    assert.match(sent[0].text, words)
    assert.ok(sent[0].text.includes('Koszulka, M × 2') && sent[0].text.includes('Kubek × 1') && sent[0].text.includes('195,00 zł'), sent[0].text)
    assert.doesNotMatch(sent[0].text, /zgłoszeni|zapis|konkurencj/i)
    assert.equal(tagsFor(sent[0], b.email).kind, 'auto_refund')
    assert.deepEqual((await rows('refunds', { order_id: b.orderId })).map((r) => [r.kind, r.amount, r.dpay_status]), [['automatic', 2 * SHIRT + MUG, 'accepted']])
  }
  const lateOrder = async (s) => {
    const b = await bought(s)
    await expireNow(b.orderId)
    await setOrder(b.orderId, { expires_at: new Date(Date.now() - 30 * 60_000).toISOString() })
    return b
  }

  const s = await shop({ stock: 2 })
  const stock = await lateOrder(s)
  await buyShop(s.event, { items: [{ variantId: s.M.id, qty: 1 }] })
  await payMock(stock.txn, 'paid')
  await refundMail(stock, /zabrakło zamówionych sztuk/)
  assert.equal((await mails(stock.email, 'Odbiór', 0)).length, 0, 'no confirmation')
  const view = (await callFn('order-status', stock.session, { orderId: stock.orderId })).body.data
  assert.deepEqual([view.status, view.latePayment, view.amounts.refunded], ['expired', 'returning', 2 * SHIRT + MUG])

  const s2 = await shop()
  const closed = await lateOrder(s2)
  const unavailable = await lateOrder(s2)
  await setExtra(s2.shirt.id, { order_until: warsawDay(-1) })
  await payMock(closed.txn, 'paid')
  await refundMail(closed, /termin zamówień już minął/)
  await setExtra(s2.shirt.id, { shop_enabled: false })
  await payMock(unavailable.txn, 'paid')
  await refundMail(unavailable, /nie sprzedawał już tych produktów/)

  const s3 = await shop()
  const twice = await bought(s3)
  assert.equal((await callFn('pay-order', twice.session, { orderId: twice.orderId })).status, 200)
  const attempts = await rows('payment_attempts', { order_id: twice.orderId })
  assert.equal(attempts.length, 2)
  for (const a of attempts) await payMock(a.dpay_transaction_id, 'paid')
  await refundMail(twice, /już opłacone/)
  assert.equal((await mails(twice.email, 'Odbiór na miejscu — ')).length, 1, 'the order stays confirmed')
  assert.equal((await orderOf(twice.orderId)).status, 'paid')
})

test('SH-110 a late payment whose refund was refused, or has no clear answer, is still told to the buyer', async () => {
  const s = await shop()
  const ends = {
    expired: async (b) => {
      await expireNow(b.orderId)
      await setOrder(b.orderId, { expires_at: new Date(Date.now() - 30 * 60_000).toISOString() })
    },
    buyer_cancelled: async (b) => assert.equal((await callFn('cancel-my-order', b.session, { orderId: b.orderId })).status, 200),
    organizer_cancelled: async (b) => assert.ifError((await rpc('cancel_order', { p_order_id: b.orderId, p_reason: 'organizer_cancelled' })).error),
  }
  const latePayment = async (b) => (await callFn('order-status', b.session, { orderId: b.orderId })).body.data.latePayment
  const orders = []
  for (const end of Object.keys(ends)) {
    for (const outcome of ['rejected', 'unknown']) {
      const b = await bought(s)
      await ends[end](b)
      assert.equal(await latePayment(b), 'none', end)
      orders.push({ ...b, end, outcome })
    }
  }
  await setExtra(s.shirt.id, { shop_enabled: false }) // the expired ones cannot be accepted any more
  for (const b of orders) {
    const paid = await rpc('confirm_order', { p_order_id: b.orderId, p_txn: b.txn, p_grosze: 2 * SHIRT + MUG, p_source: 'ipn' })
    assert.equal(paid.data?.outcome, 'late_refund', JSON.stringify(paid))
    assert.equal(await latePayment(b), 'returning', b.end)
    const [refund] = await rows('refunds', { order_id: b.orderId })
    // Too little dpay balance: retried hourly, until the job gives up (refund_retry_exhausted).
    assert.ifError((await rpc('settle_refund', { p_refund_id: refund.id, p_outcome: 'insufficient_balance' })).error)
    assert.equal(await latePayment(b), 'returning', `${b.end}, to be retried`)
    assert.ifError((await db().from('refunds').update({ next_retry_at: null }).eq('id', refund.id)).error)
    assert.equal(await latePayment(b), 'unclear', `${b.end}, given up`)
    assert.ifError((await rpc('settle_refund', { p_refund_id: refund.id, p_outcome: b.outcome })).error)
    assert.equal(await latePayment(b), 'unclear', `${b.end} ${b.outcome}`)
  }
})
