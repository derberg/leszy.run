// The panel on a phone and a tablet. The desktop layout (from 1024 px) is covered by the other specs.
import { test, expect } from '@playwright/test'
import { api, seedEvent, checkIn, addCandidateLaps, publishReads, pass, participantsOf, resultsOf } from './lib/stack.js'

const PHONE = { width: 390, height: 844 }
test.use({ viewport: PHONE, hasTouch: true, isMobile: true })

const LONG_CLUB = 'Stowarzyszenie Miłośników Biegania Przełajowego „Leśne Ostępy” Wejherowo'
const RUNNERS = [
  { firstName: 'Anna', lastName: 'Borowik', gender: 'K' },
  { firstName: 'Małgorzata Aleksandra', lastName: 'Brzęczyszczykiewicz-Wawrzyszkiewicz', gender: 'K', club: LONG_CLUB },
  { firstName: 'Piotr', lastName: 'Dąbek' },
]
const LONG_EVENT = 'XII Ogólnopolski Leśny Półmaraton Kaszubski im. Leszego Prastarego'

const card = (page, text) => page.getByRole('listitem').filter({ hasText: text })
const racesOf = (eventId) => api.get(`/events/${eventId}/races`)
const personOf = async (eventId, id) => (await participantsOf(eventId)).find((p) => p.id === id)

test('a runner found by bib gets a corrected name', async ({ page }) => {
  const { event, people } = await seedEvent({ name: 'E2E telefon edycja', runners: RUNNERS })
  const piotr = people[2]

  await page.goto(`/events/${event.id}?tab=participants`)
  await page.getByRole('textbox', { name: 'Numer lub nazwisko' }).fill(String(piotr.bibNumber))
  await expect(card(page, 'Dąbek')).toBeVisible()
  await expect(card(page, 'Borowik')).toHaveCount(0)

  await page.getByRole('button', { name: 'Edytuj: Piotr Dąbek' }).tap()
  const sheet = page.getByRole('dialog')
  await sheet.getByLabel('Nazwisko').fill('Dębek')
  await sheet.getByRole('button', { name: 'Zapisz' }).tap()

  await expect(sheet).toHaveCount(0)
  await expect(card(page, 'Dębek')).toBeVisible()
  expect((await personOf(event.id, piotr.id)).lastName).toBe('Dębek')
})

test('check-in from a card sends one request for that runner', async ({ page }) => {
  const { event, people } = await seedEvent({ name: 'E2E telefon biuro', runners: RUNNERS })
  // The stack has no Supabase, which the real check-in writes to first.
  const calls = []
  await page.route('**/api/participants/*/checkin', async (route) => {
    calls.push([route.request().method(), route.request().url()])
    await checkIn(event.id, [people[0]])
    await route.fulfill({ json: { data: {} } })
  })
  await page.goto(`/events/${event.id}?tab=participants`)
  await card(page, 'Borowik').getByRole('button', { name: 'Zamelduj' }).dblclick()
  await expect(card(page, 'Borowik').getByText(/Zameldowany \d/)).toBeVisible()
  expect(calls).toHaveLength(1)
  expect(calls[0][1]).toContain(people[0].id)
})

test('a race started by a double tap runs once, finishes arrive live and a finish is corrected', async ({ page }) => {
  const { event, people } = await seedEvent({ name: 'E2E telefon wyścig', runners: RUNNERS, minFinishSeconds: 5 })
  const [anna, , piotr] = people
  await checkIn(event.id, people)

  await page.goto(`/events/${event.id}/race`)
  await page.getByRole('button', { name: 'Rozpocznij wyścig' }).tap()
  await page.getByRole('dialog').getByRole('button', { name: /Startuj teraz/ }).dblclick()
  await expect(page.getByRole('button', { name: 'Zatrzymaj wyścig' })).toBeVisible({ timeout: 15_000 })
  const races = await racesOf(event.id)
  expect(races).toHaveLength(1)
  const run = races[0]

  // The bottom menu keeps the event.
  await page.getByRole('navigation').getByRole('link', { name: 'Wyniki' }).tap()
  await expect(page).toHaveURL(new RegExp(`/events/${event.id}/results`))
  await expect(card(page, 'Borowik')).toBeVisible()

  // No reload from here: the open page has to show the finish by itself.
  await publishReads([...pass(anna.rfidEpc, 0), ...pass(anna.rfidEpc, 6000)])
  await expect(card(page, 'Borowik').getByRole('button', { name: /^Meta .*zmień/ })).toBeVisible({ timeout: 15_000 })

  const before = (await resultsOf(run.id)).find((r) => r.participantId === anna.id)
  const wanted = new Date(Date.parse(before.finishTime) + 60_000)
  const clock = await page.evaluate((iso) => new Date(iso).toLocaleTimeString('pl-PL', { hour12: false }), wanted.toISOString())
  await card(page, 'Borowik').getByRole('button', { name: /^Meta .*zmień/ }).tap()
  await page.getByRole('dialog').getByRole('textbox', { name: 'Czas mety' }).fill(clock.replaceAll(':', ''))
  await page.getByRole('dialog').getByRole('button', { name: 'Zapisz' }).tap()
  await expect(page.getByRole('dialog')).toHaveCount(0)

  const after = await resultsOf(run.id)
  const corrected = after.find((r) => r.participantId === anna.id)
  expect(corrected.manualOverride).toBe(true)
  expect(Math.floor(Date.parse(corrected.finishTime) / 1000)).toBe(Math.floor(wanted.getTime() / 1000))
  expect(after.find((r) => r.participantId === piotr.id).finishTime).toBeFalsy()
})

test('turning a tablet mid-edit saves nothing and keeps the draft', async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 1180 })
  const { event, people } = await seedEvent({ name: 'E2E obrót', runners: RUNNERS })
  const writes = []
  page.on('request', (r) => { if (r.method() !== 'GET') writes.push(`${r.method()} ${r.url()}`) })

  await page.goto(`/events/${event.id}?tab=participants`)
  await page.getByRole('button', { name: 'Edytuj: Piotr Dąbek' }).tap()
  await page.getByRole('dialog').getByLabel('Nazwisko').fill('Dąb')
  await page.setViewportSize({ width: 1180, height: 820 })
  await expect(page.locator('table')).toBeAttached()
  await page.setViewportSize({ width: 820, height: 1180 })
  await expect(page.getByRole('dialog').getByLabel('Nazwisko')).toHaveValue('Dąb')
  await page.getByRole('dialog').getByRole('button', { name: 'Anuluj' }).tap()

  // The other way: a table cell being typed in is dropped, not saved.
  await page.setViewportSize({ width: 1180, height: 820 })
  const club = page.getByRole('row').filter({ hasText: 'Dąbek' }).getByRole('cell').nth(4)
  await club.click()
  await club.getByRole('textbox').fill('Pół kl')
  await page.setViewportSize({ width: 820, height: 1180 })
  await expect(card(page, 'Dąbek')).toBeVisible()
  await page.waitForTimeout(500)

  expect(writes).toEqual([])
  expect(await personOf(event.id, people[2].id)).toMatchObject({ lastName: 'Dąbek', club: null })
})

test('a finish time being typed survives turning a tablet', async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 1180 })
  const { event, category, people } = await seedEvent({ name: 'E2E obrót wyniki', runners: RUNNERS })
  await checkIn(event.id, people)
  const run = await api.post(`/categories/${category.id}/races`)
  const [result] = await resultsOf(run.id)
  const start = Date.now() - 60_000
  await api.patch(`/results/${result.id}`, { startTime: new Date(start).toISOString(), finishTime: new Date(start + 30_000).toISOString() })

  await page.goto(`/events/${event.id}/results`)
  await page.getByRole('button', { name: /^Meta .*zmień/ }).tap()
  await page.getByRole('textbox', { name: 'Czas mety' }).fill('1234')
  await page.setViewportSize({ width: 1180, height: 820 })
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.setViewportSize({ width: 820, height: 1180 })
  await expect(page.getByRole('textbox', { name: 'Czas mety' })).toHaveValue('12:34')
  const after = (await resultsOf(run.id)).find((r) => r.id === result.id)
  expect(Date.parse(after.finishTime)).toBe(start + 30_000)
})

test('no page is wider than the screen', async ({ page }) => {
  test.setTimeout(180_000)
  const { event, category, people } = await seedEvent({ name: LONG_EVENT, runners: RUNNERS })
  await checkIn(event.id, people)
  await api.post(`/events/${event.id}/checkpoints`, { name: 'Leśniczówka przy Czarnym Stawie', kmMarker: 5, categoryIds: [category.id] })
  await api.post(`/categories/${category.id}/races`)

  const tabs = ['categories', 'participants', 'teams', 'checkpoints', 'rfid', 'camera', 'documents', 'partners', 'settings']
  const paths = ['/events', ...tabs.map((t) => `/events/${event.id}?tab=${t}`), `/events/${event.id}/race`, `/events/${event.id}/results`, `/events/${event.id}/podium`, '/reader']
  for (const width of [360, 390, 768, 820]) {
    await page.setViewportSize({ width, height: width < 640 ? 800 : 1100 })
    for (const path of paths) {
      await page.goto(path)
      await page.waitForLoadState('networkidle')
      const { scroll, client, text } = await page.evaluate(() => ({
        scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth, text: document.body.innerText.length,
      }))
      expect.soft(text, `${path} at ${width} px is empty`).toBeGreaterThan(20)
      expect.soft(client, `${path}: viewport`).toBe(width)
      expect.soft(scroll, `${path} at ${width} px`).toBeLessThanOrEqual(width)
    }
  }
})

test('every section of an event opens from the bottom menu, at its top', async ({ page }) => {
  const { event, people } = await seedEvent({ name: 'E2E telefon menu', runners: Array.from({ length: 14 }, (_, i) => ({ firstName: 'Ola', lastName: `Buk${i}` })) })
  await checkIn(event.id, people)
  await page.goto(`/events/${event.id}`)
  const nav = page.getByRole('navigation', { name: 'Menu główne' })
  await expect(page.getByRole('heading', { level: 1, name: 'Kategorie' })).toBeVisible()
  await expect(page.getByRole('tab')).toHaveCount(0)

  const sections = {
    Kategorie: 'categories', Zespoły: 'teams', 'Punkty kontrolne': 'checkpoints', 'Ustawienia RFID': 'rfid',
    'Audyt kamery': 'camera', Dokumenty: 'documents', Partnerzy: 'partners', Ustawienia: 'settings',
  }
  for (const [label, tab] of Object.entries(sections)) {
    await nav.getByRole('link', { name: 'Uczestnicy' }).tap()
    await expect(page.getByRole('heading', { level: 1, name: 'Uczestnicy' })).toBeVisible()
    await expect(card(page, 'Buk13')).toBeAttached()
    await page.evaluate(() => window.scrollTo(0, 600))
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(300)
    await page.waitForTimeout(550) // a tap this soon after the last one, in the same place, is a stray one
    await nav.getByRole('button', { name: 'Więcej' }).tap()
    const item = page.getByRole('dialog').getByRole('link', { name: label, exact: true })
    await expect(item).toBeInViewport({ ratio: 1 })
    await page.waitForTimeout(550)
    await item.tap()
    await expect(page).toHaveURL(new RegExp(`tab=${tab}$`))
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.getByRole('heading', { name: label, exact: true }), 'one title').toHaveCount(1)
    expect(await page.evaluate(() => window.scrollY), label).toBe(0)
  }
  await nav.getByRole('button', { name: 'Więcej' }).tap()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.goBack()
  await expect(page.getByRole('dialog'), 'back closes the menu too').toHaveCount(0)
  await expect(page.getByRole('heading', { level: 1, name: 'Uczestnicy' })).toBeVisible()
  await page.goForward()
  await expect(page).toHaveURL(/tab=settings$/)
  await expect(page.getByRole('dialog'), 'and it does not come back by itself').toHaveCount(0)

  await nav.getByRole('button', { name: 'Więcej' }).tap()
  await page.waitForTimeout(550)
  await page.getByRole('dialog').getByRole('link', { name: 'Czytnik' }).tap()
  await expect(page).toHaveURL(/\/reader$/)
  await expect(nav.getByRole('link', { name: 'Zawody' })).toBeVisible()
})

// Double taps and failures. A double tap is two quick taps on one spot of the screen: what
// matters is what lies there at the second one, so these tap coordinates, not elements.

const doubleTap = async (page, locator, gap) => {
  await locator.scrollIntoViewIfNeeded()
  const box = await locator.boundingBox()
  const at = [box.x + box.width / 2, box.y + box.height / 2]
  await page.touchscreen.tap(...at)
  await page.waitForTimeout(gap)
  await page.touchscreen.tap(...at)
}

/** The alert is what a finger would touch at its place: not under a dialog, not off the screen. */
const expectOnTop = async (page, text) => {
  const alert = page.getByRole('alert').filter({ hasText: text })
  await expect(alert).toBeVisible()
  await expect.poll(() => alert.evaluate((el) => {
    const r = el.getBoundingClientRect()
    const top = document.elementFromPoint(r.left + r.width / 3, r.top + r.height / 2)
    return el.contains(top)
  })).toBe(true)
}

const failOnce = async (page, url, method) => {
  let failed = false
  await page.route(url, (route) => {
    if (failed || route.request().method() !== method) return route.fallback()
    failed = true
    return route.fulfill({ status: 500, json: { error: 'Baza nie odpowiada' } })
  })
}

/** A relay whose team has `count` laps waiting in „Do decyzji”, far enough apart to be separate. */
async function relayWithCandidates(count) {
  const { event } = await seedEvent({ name: 'E2E okrążenia', minFinishSeconds: 5 })
  const relay = await api.post(`/events/${event.id}/categories`, { name: 'Sztafeta', slug: 'sztafeta', teamMode: 'relay_free' })
  const teamId = crypto.randomUUID()
  const members = []
  for (const [firstName, lastName] of [['Daria', 'Sosna'], ['Emil', 'Świerk']]) {
    const p = await api.post(`/events/${event.id}/participants`, { firstName, lastName, categoryId: relay.id })
    members.push(await api.patch(`/participants/${p.id}`, { teamId }))
  }
  await checkIn(event.id, members)
  const run = await api.post(`/categories/${relay.id}/races`)
  await addCandidateLaps(run.id, teamId, members[0].id, count)
  return { event, run }
}
const lapsOf = (runId) => api.get(`/races/${runId}/team-laps`)
const pendingCards = (page) => page.getByRole('button', { name: 'Zalicz' })

for (const gap of [150, 300]) {
  for (const [label, touched] of [['Zalicz', (l) => l.status === 'counted'], ['Odrzuć', (l) => l.deletedAt]]) {
    test(`a double tap (${gap} ms) on „${label}” touches one lap`, async ({ page }) => {
      const { event, run } = await relayWithCandidates(4)
      await page.goto(`/events/${event.id}/results`)
      await expect(pendingCards(page)).toHaveCount(4)
      await doubleTap(page, page.getByRole('button', { name: label }).first(), gap)
      await expect(pendingCards(page)).toHaveCount(3)
      await page.waitForTimeout(700)
      expect((await lapsOf(run.id)).filter(touched)).toHaveLength(1)
    })
  }
}

test('a triple tap touches one lap; a tap on the next card 700 ms later counts it too', async ({ page }) => {
  const { event, run } = await relayWithCandidates(4)
  const counted = async () => (await lapsOf(run.id)).filter((l) => l.status === 'counted').length
  await page.goto(`/events/${event.id}/results`)
  await expect(pendingCards(page)).toHaveCount(4)
  const box = await pendingCards(page).first().boundingBox()
  const at = [box.x + box.width / 2, box.y + box.height / 2]
  await page.touchscreen.tap(...at)
  for (const gap of [300, 300]) { await page.waitForTimeout(gap); await page.touchscreen.tap(...at) }
  await page.waitForTimeout(700)
  expect(await counted()).toBe(1)
  await pendingCards(page).first().tap() // where the next one is: it has kept its place
  await expect.poll(counted).toBe(2)
})

test('an impatient second tap after a slow save does not reach the next lap', async ({ page }) => {
  const { event, run } = await relayWithCandidates(4)
  await page.route('**/api/team-laps/*', async (route) => { await new Promise((ok) => setTimeout(ok, 900)); await route.fallback() })
  await page.goto(`/events/${event.id}/results`)
  await expect(pendingCards(page)).toHaveCount(4)
  const first = pendingCards(page).first()
  const box = await first.boundingBox()
  const at = [box.x + box.width / 2, box.y + box.height / 2]
  await page.touchscreen.tap(...at)
  // On the frame it happens: expect() looks up to a second late.
  await page.waitForFunction(() => [...document.querySelectorAll('button')].filter((b) => b.textContent.trim() === 'Zalicz').length === 3, null, { polling: 'raf' })
  await page.waitForTimeout(100) // the next card has just slid under the finger
  await page.touchscreen.tap(...at)
  await page.waitForTimeout(1500)
  expect((await lapsOf(run.id)).filter((l) => l.status === 'counted')).toHaveLength(1)
  // It lets go again.
  await pendingCards(page).first().tap()
  await expect.poll(async () => (await lapsOf(run.id)).filter((l) => l.status === 'counted').length).toBe(2)
})

test('a double tap on „Nadaj czas strzałki” sends one request, and a start time of HH:MM saves', async ({ page }) => {
  const { event, category, people } = await seedEvent({ name: 'E2E audyt', runners: RUNNERS })
  await checkIn(event.id, people)
  const run = await api.post(`/categories/${category.id}/races`)
  const calls = []
  page.on('request', (r) => { if (r.url().includes('assign-gun-start')) calls.push(r.postDataJSON()) })
  await page.goto(`/events/${event.id}/race`)
  await page.getByRole('tab', { name: /Audit/ }).tap()
  const gun = page.getByRole('button', { name: 'Nadaj czas strzałki', exact: true })
  await expect(gun).toHaveCount(3)
  await doubleTap(page, gun.first(), 150)
  await expect(gun).toHaveCount(2)
  await page.waitForTimeout(700)
  expect(calls).toHaveLength(1)
  const started = (await resultsOf(run.id)).filter((r) => r.startTime)
  expect(started).toHaveLength(1)

  await page.getByRole('button', { name: 'Podaj czas startu' }).tap()
  await page.getByRole('textbox', { name: 'Czas startu' }).fill('0815')
  await page.getByRole('button', { name: 'Zapisz' }).tap()
  await expect.poll(async () => (await resultsOf(run.id)).find((r) => r.id === started[0].id).startTimeSource).toBe('manual')
  const saved = new Date((await resultsOf(run.id)).find((r) => r.id === started[0].id).startTime)
  expect([saved.getHours(), saved.getMinutes(), saved.getSeconds()]).toEqual([8, 15, 0])
})

test('two deliberate check-ins 700 ms apart both go through', async ({ page }) => {
  const { event, people } = await seedEvent({ name: 'E2E biuro szybko', runners: RUNNERS })
  const ids = []
  await page.route('**/api/participants/*/checkin', async (route) => {
    const id = route.request().url().split('/').at(-2)
    ids.push(id)
    await checkIn(event.id, people.filter((p) => p.id === id))
    await route.fulfill({ json: { data: {} } })
  })
  await page.goto(`/events/${event.id}?tab=participants`)
  const first = await card(page, 'Borowik').getByRole('button', { name: 'Zamelduj' }).boundingBox()
  const second = await card(page, 'Dąbek').getByRole('button', { name: 'Zamelduj' }).boundingBox()
  await page.touchscreen.tap(first.x + 20, first.y + 20)
  await page.waitForTimeout(700)
  await page.touchscreen.tap(second.x + 20, second.y + 20)
  await expect(page.getByText(/Zameldowany \d/)).toHaveCount(2)
  expect(ids).toEqual([people[0].id, people[2].id])
})

test('a double tap on a menu item does not reach the card below', async ({ page }) => {
  const { event, people } = await seedEvent({ name: 'E2E menu', runners: RUNNERS })
  const writes = []
  page.on('request', (r) => { if (r.method() !== 'GET') writes.push(new URL(r.url()).pathname) })
  await page.route('**/regenerate-emoji', (route) => route.fulfill({ json: { data: {} } }))
  await page.goto(`/events/${event.id}?tab=participants`)
  await page.getByRole('button', { name: 'Więcej: Anna Borowik' }).tap()
  await doubleTap(page, page.getByRole('menuitem', { name: 'Zmień emoji' }), 200)
  await page.waitForTimeout(500)
  expect(writes).toHaveLength(1)
  expect(writes[0]).toContain(people[0].id)
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('a failed countdown start says so on top and can be retried', async ({ page }) => {
  const { event, people } = await seedEvent({ name: 'E2E błąd startu', runners: RUNNERS })
  await checkIn(event.id, people)
  await failOnce(page, '**/api/categories/*/races', 'POST')
  await page.goto(`/events/${event.id}/race`)
  await page.getByRole('button', { name: 'Rozpocznij wyścig' }).tap()
  await page.getByRole('dialog').getByRole('button', { name: 'Rozpocznij odliczanie' }).tap()
  await expectOnTop(page, 'Baza nie odpowiada')
  await expect(page.getByText('Startowanie...')).toHaveCount(0)
  expect(await racesOf(event.id)).toHaveLength(0)
  await page.getByRole('dialog').getByRole('button', { name: /Startuj teraz/ }).tap()
  await expect(page.getByRole('button', { name: 'Zatrzymaj wyścig' })).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
  expect(await racesOf(event.id)).toHaveLength(1)
})

test('starting all: after one category fails, the retry starts only that one', async ({ page }) => {
  const { event, people } = await seedEvent({ name: 'E2E błąd wszystkich', runners: RUNNERS })
  await checkIn(event.id, people)
  const other = await api.post(`/events/${event.id}/categories`, { name: '5 km', slug: '5km' })
  await checkIn(event.id, [await api.post(`/events/${event.id}/participants`, { firstName: 'Ewa', lastName: 'Lis', categoryId: other.id })])
  await failOnce(page, `**/api/categories/${other.id}/races`, 'POST')
  await page.goto(`/events/${event.id}/race`)
  await page.getByRole('button', { name: 'Startuj wszystkie (2)' }).tap()
  await page.getByRole('dialog').getByRole('button', { name: 'Rozpocznij odliczanie' }).tap()
  await expectOnTop(page, 'Baza nie odpowiada')
  await page.getByRole('dialog').getByRole('button', { name: /Startuj teraz/ }).tap()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect((await racesOf(event.id)).map((r) => r.categoryId).sort()).toEqual([people[0].categoryId, other.id].sort())
})

test('a failed manual finish, stop and finish correction say so on top and can be retried', async ({ page }) => {
  const { event, category, people } = await seedEvent({ name: 'E2E błąd mety', runners: RUNNERS })
  await checkIn(event.id, people)
  const run = await api.post(`/categories/${category.id}/races`)
  await api.post(`/races/${run.id}/assign-gun-start`, { participantIds: people.map((p) => p.id) })

  await failOnce(page, '**/api/results/*', 'PATCH')
  await page.goto(`/events/${event.id}/race`)
  await page.getByRole('button', { name: /Ręczna meta/ }).tap()
  const meta = page.getByRole('dialog').getByRole('button', { name: 'META' })
  await meta.first().tap()
  await expectOnTop(page, 'Baza nie odpowiada')
  await page.waitForTimeout(450)
  await meta.first().tap()
  await expect(meta).toHaveCount(2)
  await expect(page.getByRole('alert')).toHaveCount(0)
  expect((await resultsOf(run.id)).filter((r) => r.finishTime)).toHaveLength(1)

  await page.goto(`/events/${event.id}/results`)
  await failOnce(page, '**/api/results/*', 'PATCH')
  await page.getByRole('button', { name: /^Meta .*zmień/ }).tap()
  await page.getByRole('textbox', { name: 'Czas mety' }).fill('235959')
  await page.getByRole('dialog').getByRole('button', { name: 'Zapisz' }).tap()
  await expectOnTop(page, 'Baza nie odpowiada')
  await page.getByRole('dialog').getByRole('button', { name: 'Zapisz' }).tap()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Meta 23:59:59, zmień' })).toBeVisible()

  await page.goto(`/events/${event.id}/race`)
  await failOnce(page, '**/api/races/*', 'PATCH')
  await page.getByRole('button', { name: 'Zatrzymaj wyścig' }).tap()
  await page.getByRole('slider').press('End')
  await page.getByRole('dialog').getByRole('button', { name: 'Zatrzymaj wyścig' }).tap()
  await expectOnTop(page, 'Baza nie odpowiada')
  await page.getByRole('dialog').getByRole('button', { name: 'Zatrzymaj wyścig' }).tap()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect((await racesOf(event.id))[0].status).toBe('finished')
})

test('failures on the participants tab are shown', async ({ page }) => {
  const { event } = await seedEvent({ name: 'E2E błędy listy', runners: RUNNERS })
  await page.route('**/api/**', (route) => route.request().method() === 'GET'
    ? route.fallback() : route.fulfill({ status: 500, json: { error: 'Baza nie odpowiada' } }))
  await page.goto(`/events/${event.id}?tab=participants`)

  await page.getByRole('button', { name: 'Więcej: Anna Borowik' }).tap()
  await page.getByRole('menuitem', { name: 'Zmień emoji' }).tap()
  await expectOnTop(page, 'Nie zmieniono emoji')
  await page.getByRole('alert').getByRole('button', { name: 'Zamknij' }).tap()

  await page.getByRole('button', { name: 'Więcej: Anna Borowik' }).tap()
  await page.getByRole('menuitem', { name: 'Usuń uczestnika' }).tap()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Usuń' }).tap()
  await expectOnTop(page, 'Nie usunięto uczestnika')
  await page.getByRole('alert').getByRole('button', { name: 'Zamknij' }).tap()

  await page.getByRole('button', { name: 'Dodaj uczestnika' }).tap()
  await page.getByRole('dialog').getByLabel('Imię *').fill('Jan')
  await page.getByRole('dialog').getByLabel('Nazwisko *').fill('Lis')
  await page.getByRole('dialog').getByRole('button', { name: 'Dodaj' }).tap()
  await expectOnTop(page, 'Nie dodano uczestnika')
  await expect(page.getByRole('dialog').getByLabel('Imię *')).toHaveValue('Jan')
  await page.getByRole('dialog').getByRole('button', { name: 'Anuluj' }).tap()
  await expect(page.getByRole('alert')).toHaveCount(0)
})

// Taps on two different rows, at the places both had before the first tap, on a slow link.
const slowLink = (page, url, method) => page.route(url, async (route) => {
  if (route.request().method() === method) await new Promise((ok) => setTimeout(ok, 700))
  await route.fallback()
})
const spotsOf = async (locator) => {
  const boxes = []
  for (const el of await locator.all()) { const b = await el.boundingBox(); boxes.push([b.x + b.width / 2, b.y + b.height / 2]) }
  return boxes
}

for (const gap of [200, 1000]) {
  test(`two laps answered ${gap} ms apart both save on a slow link; the one that fails is named`, async ({ page }) => {
    const { event, run } = await relayWithCandidates(4)
    const laps = (await lapsOf(run.id)).sort((a, b) => Date.parse(a.closedAt) - Date.parse(b.closedAt))
    const clock = (l) => new Date(l.closedAt).toLocaleTimeString('pl-PL')
    const counted = async () => (await lapsOf(run.id)).filter((l) => l.status === 'counted').map((l) => l.id).sort()
    await failOnce(page, `**/api/team-laps/${laps[0].id}`, 'PATCH')
    await slowLink(page, '**/api/team-laps/*', 'PATCH')
    await slowLink(page, '**/api/races/*/team-laps', 'GET')
    await page.goto(`/events/${event.id}/results`)
    await expect(pendingCards(page)).toHaveCount(4)
    const at = await spotsOf(pendingCards(page))
    await page.touchscreen.tap(...at[0])
    await page.waitForTimeout(gap)
    await page.touchscreen.tap(...at[1])
    await expect.poll(counted).toEqual([laps[1].id])
    await expectOnTop(page, clock(laps[0]))
    await expect(page.getByRole('alert')).not.toContainText(clock(laps[1]))
    await page.touchscreen.tap(...at[0])
    await expect.poll(counted).toEqual([laps[0].id, laps[1].id].sort())
    await expect(page.getByRole('alert')).toHaveCount(0)
  })

  test(`audit: two runners ${gap} ms apart both get the gun time, and both a finish`, async ({ page }) => {
    const { event, category, people } = await seedEvent({ name: 'E2E audyt dwoje', runners: RUNNERS })
    await checkIn(event.id, people)
    const run = await api.post(`/categories/${category.id}/races`)
    await slowLink(page, '**/api/races/*/assign-gun-start', 'POST')
    await slowLink(page, '**/api/results/*', 'PATCH')
    await slowLink(page, '**/api/races/*/audit', 'GET')
    await page.goto(`/events/${event.id}/race`)
    await page.getByRole('tab', { name: /Audit/ }).tap()
    const gun = page.getByRole('button', { name: 'Nadaj czas strzałki', exact: true })
    await expect(gun).toHaveCount(3)
    const twice = async (buttons) => {
      await buttons.last().evaluate((el) => el.scrollIntoView({ block: 'center' })) // clear of the bottom menu
      const at = await spotsOf(buttons)
      await page.touchscreen.tap(...at.at(-2))
      await page.waitForTimeout(gap)
      await page.touchscreen.tap(...at.at(-1))
    }
    await twice(gun)
    await expect.poll(async () => (await resultsOf(run.id)).filter((r) => r.startTime).length).toBe(2)
    const meta = page.getByRole('button', { name: 'META', exact: true })
    await expect(meta).toHaveCount(2)
    await page.waitForTimeout(1500)
    await twice(meta)
    await expect.poll(async () => (await resultsOf(run.id)).filter((r) => r.finishTime).length).toBe(2)
    const [a, b] = (await resultsOf(run.id)).filter((r) => r.finishTime).map((r) => Date.parse(r.finishTime))
    expect(Math.abs(Math.abs(a - b) - gap)).toBeLessThan(200)
  })
}

test('two check-ins 200 ms apart: the one that fails is named, the other goes through', async ({ page }) => {
  const { event, people } = await seedEvent({ name: 'E2E biuro naraz', runners: RUNNERS })
  await page.route('**/api/participants/*/checkin', async (route) => {
    await new Promise((ok) => setTimeout(ok, 700))
    const id = route.request().url().split('/').at(-2)
    if (id === people[0].id) return route.fulfill({ status: 500, json: { error: 'Baza nie odpowiada' } })
    await checkIn(event.id, people.filter((p) => p.id === id))
    await route.fulfill({ json: { data: {} } })
  })
  await page.goto(`/events/${event.id}?tab=participants`)
  await expect(card(page, 'Dąbek')).toBeVisible()
  const at = await spotsOf(page.getByRole('button', { name: 'Zamelduj', exact: true }))
  await page.touchscreen.tap(...at[0])
  await page.waitForTimeout(200)
  await page.touchscreen.tap(...at.at(-1))
  await expect(card(page, 'Dąbek').getByText(/Zameldowany \d/)).toBeVisible()
  await expectOnTop(page, 'Anna Borowik')
  await expect(page.getByRole('alert')).not.toContainText('Dąbek')
})

test('a lap at 24:00:00 is refused, and a failed undo on the teams tab is shown where the operator looks', async ({ page }) => {
  const { event } = await relayWithCandidates(1)
  await page.goto(`/events/${event.id}/results`)
  await page.getByRole('button', { name: /Dodaj okrążenie/ }).tap()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('textbox', { name: 'Godzina' }).fill('240000')
  await expect(dialog.getByRole('button', { name: 'Zapisz' })).toBeDisabled()
  await dialog.getByRole('textbox', { name: 'Godzina' }).fill('235959')
  await expect(dialog.getByRole('button', { name: 'Zapisz' })).toBeEnabled()

  await page.route('**/checkin', (route) => route.fulfill({ status: 500, json: { error: 'Baza nie odpowiada' } }))
  await page.goto(`/events/${event.id}?tab=teams`)
  await page.getByTitle('Pokaż skład').tap()
  await page.getByRole('button', { name: 'Więcej: Daria Sosna' }).tap()
  await page.getByRole('menuitem', { name: 'Cofnij zameldowanie' }).tap()
  await expectOnTop(page, 'Nie cofnięto zameldowania: Daria Sosna')
})
