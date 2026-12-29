// A list to tap keeps its place on the screen: whatever appears, grows or goes away above it, the
// next runner's button is still under the finger. Without the browser's own scroll anchoring,
// which iOS Safari does not have.
import { test, expect } from '@playwright/test'
import { api, seedEvent, checkIn, addCandidateLaps, resultsOf } from './lib/stack.js'

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
test.beforeEach(({ page }) => page.addInitScript(() => {
  document.addEventListener('DOMContentLoaded', () => {
    const style = document.createElement('style')
    style.textContent = '* { overflow-anchor: none !important }'
    document.head.append(style)
  })
}))

const RUNNERS = ['Borowik', 'Czyż', 'Dąbek', 'Gil', 'Lis', 'Mech'].map((lastName) => ({ firstName: 'Jan', lastName }))
const metaIn = (page) => page.getByRole('button', { name: 'META', exact: true })
const finished = async (run) => (await resultsOf(run.id)).filter((r) => r.finishTime).length

async function start(event, category, people, { gun = true } = {}) {
  await checkIn(event.id, people)
  const run = await api.post(`/categories/${category.id}/races`)
  if (gun) await api.post(`/races/${run.id}/assign-gun-start`, { participantIds: people.map((p) => p.id) })
  return run
}
async function relay(event, { baton = false } = {}) {
  const category = await api.post(`/events/${event.id}/categories`, { name: 'Sztafeta', slug: 'sztafeta', teamMode: 'relay_free' })
  const teamId = crypto.randomUUID()
  const members = []
  for (const lastName of ['Sosna', 'Świerk']) {
    const p = await api.post(`/events/${event.id}/participants`, { firstName: 'Ola', lastName, categoryId: category.id })
    members.push(await api.patch(`/participants/${p.id}`, { teamId }))
  }
  if (baton) await setBaton(event, teamId)
  return { category, teamId, members }
}
const setBaton = async (event, teamId, epc = `BA${Date.now().toString(16).toUpperCase().padStart(22, '0')}`) => {
  const res = await fetch(`http://127.0.0.1:3071/api/events/${event.id}/team-batons/${teamId}`, {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ epc }),
  })
  if (!res.ok) throw new Error(await res.text())
}
/** The middles of the buttons once the page rests. */
async function rest(page, buttons) {
  let last
  await expect.poll(async () => {
    const at = JSON.stringify(await buttons.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().top)))
    const same = at === last
    last = at
    return same
  }, { intervals: [250] }).toBe(true)
  return buttons.evaluateAll((els) => els.map((el) => { const b = el.getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2] }))
}
const inSight = (at) => at.filter(([, y]) => y > 130 && y < 760)
/** Remembers the button nearest to the middle; `moved()` is how far it has gone since. */
async function hold(page, buttons) {
  await rest(page, buttons)
  const el = await buttons.evaluateAll((els) => {
    const y = (e) => { const b = e.getBoundingClientRect(); return b.y + b.height / 2 }
    window.__held = els.sort((a, b) => Math.abs(y(a) - 440) - Math.abs(y(b) - 440))[0]
    window.__top = window.__held.getBoundingClientRect().top
    return window.__held.isConnected
  })
  expect(el).toBe(true)
  return () => page.evaluate(() => (window.__held.isConnected ? Math.round(window.__held.getBoundingClientRect().top - window.__top) : 'gone'))
}
const openAudit = async (page, event) => {
  await page.goto(`/events/${event.id}/race`)
  await page.getByRole('tab', { name: /Audit/ }).tap()
}

for (const gap of [450, 900]) {
  for (const scrolled of [false, true]) {
    test(`audit: two runners ${gap} ms apart, ${scrolled ? 'scrolled down' : 'the race card in view'}: both finish`, async ({ page }) => {
      const { event, category, people } = await seedEvent({ name: 'E2E audyt miejsce', runners: RUNNERS })
      const run = await start(event, category, people)
      await openAudit(page, event)
      const meta = metaIn(page)
      await expect(meta).toHaveCount(6)
      // Either the list alone, or as far down as leaves the end of the race card on the screen.
      if (scrolled) await meta.nth(3).evaluate((el) => el.scrollIntoView({ block: 'center' }))
      else await meta.nth(1).evaluate((el) => window.scrollBy(0, el.getBoundingClientRect().bottom - 740))
      const cardBottom = await page.getByRole('region', { name: '10 km' }).evaluate((el) => el.getBoundingClientRect().bottom)
      if (!scrolled) expect(cardBottom).toBeGreaterThan(100)
      const at = inSight(await rest(page, meta))
      expect(at.length).toBeGreaterThan(1)
      await page.touchscreen.tap(...at[0])
      await page.waitForTimeout(gap)
      await page.touchscreen.tap(...at[1])
      await expect.poll(() => finished(run)).toBe(2)
    })
  }
}

test('audit: what appears and goes away on the race cards above does not move it', async ({ page }) => {
  const { event, category, people } = await seedEvent({ name: 'E2E audyt nad', runners: RUNNERS })
  const other = await api.post(`/events/${event.id}/categories`, { name: '5 km', slug: '5km' })
  const relayed = await relay(event, { baton: true })
  const late = await api.post(`/events/${event.id}/participants`, { firstName: 'Iga', lastName: 'Późna', categoryId: other.id })
  await start(event, category, people)
  await openAudit(page, event)
  await expect(metaIn(page)).toHaveCount(6)
  await metaIn(page).nth(2).evaluate((el) => el.scrollIntoView({ block: 'center' }))
  const moved = await hold(page, metaIn(page))

  // Another device: a category starts, a runner of it finishes, a baton is taken away.
  const run = await start(event, other, [late])
  await expect(page.getByRole('region', { name: '5 km' }).getByText('na trasie')).toBeAttached()
  expect(await moved()).toBe(0)
  const [result] = await resultsOf(run.id)
  await api.patch(`/results/${result.id}`, { finishTime: new Date().toISOString() })
  await expect(page.getByRole('region', { name: '5 km' }).getByText('1 na mecie')).toBeAttached()
  expect(await moved()).toBe(0)
  await setBaton(event, relayed.teamId, null)
  await page.evaluate(() => window.dispatchEvent(new Event('online'))) // reconnects and reads everything again
  await expect(page.getByText(/Brak pałki/)).toBeAttached()
  expect(await moved()).toBe(0)
})

test('Przegląd trasy: new laps of the relay above and a checkpoint time in a card above do not move it', async ({ page }) => {
  const { event, category, people } = await seedEvent({ name: 'E2E przegląd nad', runners: RUNNERS })
  const { category: cat, teamId, members } = await relay(event)
  await start(event, category, people)
  const relayRun = await start(event, cat, members, { gun: false })
  await page.goto(`/events/${event.id}/results`)
  await expect(metaIn(page)).toHaveCount(6)
  await metaIn(page).nth(3).evaluate((el) => el.scrollIntoView({ block: 'center' }))
  const moved = await hold(page, metaIn(page))
  await addCandidateLaps(relayRun.id, teamId, members[0].id, 2)
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect(page.getByText(/Do decyzji \(2\)/)).toBeAttached()
  expect(await moved()).toBe(0)
  const [lap] = await api.get(`/races/${relayRun.id}/team-laps`)
  await api.patch(`/team-laps/${lap.id}`, { deleted: true })
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect(page.getByText(/Do decyzji \(1\)/)).toBeAttached()
  expect(await moved()).toBe(0)
})

test('laps: a lap that arrives above does not move the others', async ({ page }) => {
  const { event } = await seedEvent({ name: 'E2E okrążenia nad' })
  const { category, teamId, members } = await relay(event)
  const run = await start(event, category, members, { gun: false })
  await addCandidateLaps(run.id, teamId, members[0].id, 5)
  await page.goto(`/events/${event.id}/results`)
  const count = page.getByRole('button', { name: 'Zalicz' })
  await expect(count).toHaveCount(5)
  await count.nth(3).evaluate((el) => el.scrollIntoView({ block: 'center' }))
  const moved = await hold(page, count)
  // Rejected on another device: the first one goes away.
  const laps = (await api.get(`/races/${run.id}/team-laps`)).sort((a, b) => new Date(a.closedAt) - new Date(b.closedAt))
  await api.patch(`/team-laps/${laps[0].id}`, { deleted: true })
  await expect(count).toHaveCount(4)
  expect(await moved()).toBe(0)
})

test('Uczestnicy: a runner added on another device does not move the cards', async ({ page }) => {
  const { event, category } = await seedEvent({ name: 'E2E biuro nad', runners: RUNNERS })
  await page.goto(`/events/${event.id}?tab=participants`)
  const check = page.getByRole('button', { name: 'Zamelduj', exact: true })
  await expect(check).toHaveCount(6)
  // A page nobody has touched is still opening; once touched, its list stays.
  await page.touchscreen.tap(5, 300)
  await page.waitForTimeout(400)
  const moved = await hold(page, check)
  await api.post(`/events/${event.id}/participants`, { firstName: 'Ala', lastName: 'Aaa', categoryId: category.id })
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect(check).toHaveCount(7)
  expect(await moved()).toBe(0)
})

test('Drużyny: a team that loses its runner without consent, or a new one above, does not move the buttons', async ({ page }) => {
  const { event } = await seedEvent({ name: 'E2E drużyny nad' })
  const { category } = await relay(event)
  for (const n of [2, 3]) {
    const teamId = crypto.randomUUID()
    const p = await api.post(`/events/${event.id}/participants`, { firstName: 'Ewa', lastName: `Drużyna${n}`, categoryId: category.id })
    await api.patch(`/participants/${p.id}`, { teamId })
  }
  await page.goto(`/events/${event.id}?tab=teams`)
  const check = page.getByRole('button', { name: /Zamelduj drużynę/ })
  await expect(check).toHaveCount(3)
  await page.touchscreen.tap(5, 300)
  await page.waitForTimeout(400)
  const moved = await hold(page, check.nth(2))
  const teamId = crypto.randomUUID()
  const first = await api.post(`/events/${event.id}/participants`, { firstName: 'Ala', lastName: 'Aaa', categoryId: category.id, bibNumber: 900 })
  await api.patch(`/participants/${first.id}`, { teamId })
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect(check).toHaveCount(4)
  expect(await moved()).toBe(0)
})

test('„Ręczna meta”: a runner who starts while it is open does not move the others', async ({ page }) => {
  const { event, category, people } = await seedEvent({ name: 'E2E ręczna nad', runners: RUNNERS })
  await checkIn(event.id, people)
  const run = await api.post(`/categories/${category.id}/races`)
  const go = (some) => api.post(`/races/${run.id}/assign-gun-start`, { participantIds: some.map((p) => p.id) })
  await go(people.slice(0, 2))
  await page.goto(`/events/${event.id}/race`)
  await page.getByRole('button', { name: /Ręczna meta/ }).tap()
  const meta = page.getByRole('dialog').getByRole('button', { name: 'META', exact: true })
  await expect(meta).toHaveCount(2)
  const moved = await hold(page, meta)
  await go(people.slice(2, 5))
  await expect(meta).toHaveCount(5)
  expect(await moved()).toBe(0)
})

test('camera review: a verdict that ends after its dialog was closed opens nobody, a new runner above moves nothing', async ({ page }) => {
  const { event } = await seedEvent({ name: 'E2E kamera nad' })
  const row = (n) => ({ participantId: `p${n}`, bibNumber: String(n), firstName: 'Jan', lastName: `Kamera${n}`, category: '10 km', finishTime: new Date(Date.now() - n * 60_000).toISOString(), cameraRead: false, verdict: null })
  let rows = [1, 2, 3, 4, 5, 6].map(row)
  let fail = false
  const json = (body, status = 200) => ({ status, json: body })
  await page.route('**/api/events/*/vision/sessions', (r) => r.fulfill(json({ data: [{ id: 's1', queueDir: '/kolejka', startedAt: new Date().toISOString() }] })))
  await page.route('**/api/vision/sessions/s1', (r) => r.fulfill(json({ data: { id: 's1', queueDir: '/kolejka', startedAt: new Date().toISOString() } })))
  await page.route('**/api/vision/sessions/s1/recording', (r) => r.fulfill(json({ data: { recording: false } })))
  await page.route('**/api/vision/sessions/s1/sightings*', (r) => r.fulfill(json({ data: [], total: 0 })))
  await page.route('**/api/vision/sessions/s1/review?*', (r) => r.fulfill(json({ data: rows, read: 0, total: rows.length, reviewed: 0 })))
  await page.route('**/api/vision/sessions/s1/review/*/frames*', (r) => r.fulfill(json({ data: [] })))
  await page.route(/sessions\/s1\/review\/p\d$/, async (r) => {
    await new Promise((ok) => setTimeout(ok, 1200))
    if (fail) return r.fulfill(json({ error: 'Baza nie odpowiada' }, 500))
    rows = [row(0), ...rows.filter((x) => !r.request().url().endsWith(x.participantId))]
    await r.fulfill(json({ data: {} }))
  })
  await page.goto(`/events/${event.id}?tab=camera`)
  await page.getByRole('button', { name: 'Weryfikacja' }).tap()
  const open = page.getByRole('button', { name: 'Pokaż zdjęcia z mety' })
  await expect(open).toHaveCount(6)
  const dialog = page.getByRole('dialog')
  const reject = async (n) => {
    await page.getByRole('listitem').filter({ hasText: `Kamera${n}` }).getByRole('button').tap()
    await dialog.getByRole('button', { name: 'Nie ma na zdjęciach' }).tap()
  }
  await reject(3)
  await dialog.getByRole('button', { name: 'Zamknij' }).tap()
  await open.nth(3).evaluate((el) => el.scrollIntoView({ block: 'center' }))
  const moved = await hold(page, page.getByRole('listitem').filter({ hasText: 'Kamera4' }).getByRole('button'))
  await expect(page.getByText('Kamera0')).toBeAttached()
  expect(await moved()).toBe(0)
  await expect(dialog).toHaveCount(0)

  // Two in a row: the next runner opens by itself, and a failure names its own.
  await reject(4)
  await expect(dialog).toContainText('Kamera5')
  fail = true
  await dialog.getByRole('button', { name: 'Nie ma na zdjęciach' }).tap()
  await dialog.getByRole('button', { name: 'Zamknij' }).tap()
  await expect(page.getByRole('alert')).toContainText(/Kamera5.*Baza nie odpowiada/)
})
