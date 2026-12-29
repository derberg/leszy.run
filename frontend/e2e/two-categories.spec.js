// Two categories running side by side: every write goes to the race run of its own runner, and a
// failure says which one it was.
import { test, expect } from '@playwright/test'
import { api, seedEvent, checkIn, addCandidateLaps, resultsOf } from './lib/stack.js'

const DEVICES = {
  phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
  desktop: { viewport: { width: 1440, height: 900 }, hasTouch: false, isMobile: false },
}
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms))
const RUNNERS = [{ firstName: 'Anna', lastName: 'Borowik' }, { firstName: 'Celina', lastName: 'Czyż' }]
const startedIn = async (run) => (await resultsOf(run.id)).filter((r) => r.startTime).map((r) => r.participantId).sort()
const ids = (people) => people.map((p) => p.id).sort()

async function twoRaces(name) {
  const { event, category, people } = await seedEvent({ name, runners: RUNNERS })
  const second = await api.post(`/events/${event.id}/categories`, { name: '5 km', slug: '5km' })
  const others = []
  for (const [i, lastName] of ['Dąbek', 'Lis'].entries()) {
    const p = await api.post(`/events/${event.id}/participants`, { firstName: 'Piotr', lastName, categoryId: second.id })
    others.push(await api.patch(`/participants/${p.id}`, { rfidEpc: `F0${Date.now().toString(16).toUpperCase()}${i}`.padEnd(24, '0') }))
  }
  await checkIn(event.id, [...people, ...others])
  const run = await api.post(`/categories/${category.id}/races`)
  const run2 = await api.post(`/categories/${second.id}/races`)
  return { event, people, others, run, run2 }
}

for (const [device, use] of Object.entries(DEVICES)) {
  test.describe(device, () => {
    test.use(use)
    const row = (page, person) => page.locator(use.hasTouch ? 'li' : 'div.grid').filter({ hasText: person.lastName }).last()
    const gun = (page) => page.getByRole('button', { name: 'Nadaj czas strzałki', exact: true })
    const audit = async (page, event) => {
      await page.goto(`/events/${event.id}/race`)
      await page.getByRole('tab', { name: /Audit/ }).click()
      await expect(gun(page)).toHaveCount(4)
    }

    test('„Nadaj czas strzałki” goes to the race of the runner', async ({ page }) => {
      const { event, people, others, run, run2 } = await twoRaces('E2E strzałka')
      await audit(page, event)
      await row(page, others[0]).getByRole('button', { name: 'Nadaj czas strzałki' }).click()
      await expect.poll(() => startedIn(run2)).toEqual([others[0].id])
      await row(page, people[1]).getByRole('button', { name: 'Nadaj czas strzałki' }).click()
      await expect.poll(() => startedIn(run)).toEqual([people[1].id])
      expect((await resultsOf(run.id)).map((r) => r.participantId).sort()).toEqual(ids(people))
      expect((await resultsOf(run2.id)).map((r) => r.participantId).sort()).toEqual(ids(others))
      expect(await startedIn(run2)).toEqual([others[0].id])
    })

    test('„…wszystkim” goes to both races, each with its own runners', async ({ page }) => {
      const { event, people, others, run, run2 } = await twoRaces('E2E strzałka wszystkim')
      await audit(page, event)
      await page.getByRole('button', { name: 'Nadaj czas strzałki wszystkim (4)' }).click()
      await expect.poll(() => startedIn(run)).toEqual(ids(people))
      await expect.poll(() => startedIn(run2)).toEqual(ids(others))
      expect((await resultsOf(run.id)).map((r) => r.participantId).sort()).toEqual(ids(people))
      expect((await resultsOf(run2.id)).map((r) => r.participantId).sort()).toEqual(ids(others))
    })

    test('„…wszystkim”: the category that failed is named, the other one is saved', async ({ page }) => {
      const { event, others, run, run2 } = await twoRaces('E2E strzałka błąd')
      await page.route(`**/api/races/${run.id}/assign-gun-start`, (r) => r.fulfill({ status: 500, json: { error: 'Baza nie odpowiada' } }))
      await audit(page, event)
      await page.getByRole('button', { name: /wszystkim/ }).click()
      await expect(page.getByRole('alert')).toContainText('10 km')
      await expect(page.getByRole('alert')).not.toContainText('5 km')
      await expect.poll(() => startedIn(run2)).toEqual(ids(others))
      expect(await startedIn(run)).toEqual([])
    })
  })
}

test.describe('phone', () => {
  test.use(DEVICES.phone)

  async function relayWithLaps(event, n) {
    const relay = await api.post(`/events/${event.id}/categories`, { name: 'Sztafeta', slug: 'sztafeta', teamMode: 'relay_free' })
    const teamId = crypto.randomUUID()
    const members = []
    for (const lastName of ['Sosna', 'Świerk']) {
      const p = await api.post(`/events/${event.id}/participants`, { firstName: 'Ola', lastName, categoryId: relay.id })
      members.push(await api.patch(`/participants/${p.id}`, { teamId }))
    }
    const run = await api.post(`/categories/${relay.id}/races`)
    if (n) await addCandidateLaps(run.id, teamId, members[0].id, n)
    return run
  }
  const failSlowly = (page, url, method) => page.route(url, async (route) => {
    if (route.request().method() !== method) return route.fallback()
    await wait(1200)
    await route.fulfill({ status: 500, json: { error: 'Baza nie odpowiada' } })
  })

  test('a lap that fails after its dialog was closed says so, and not in the next dialog', async ({ page }) => {
    const { event } = await seedEvent({ name: 'E2E okrążenie po czasie' })
    await relayWithLaps(event, 0)
    await failSlowly(page, '**/api/races/*/team-laps', 'POST')
    await page.goto(`/events/${event.id}/results`)
    const add = page.getByRole('button', { name: /Dodaj okrążenie/ })
    const dialog = page.getByRole('dialog')
    await add.tap()
    await dialog.getByRole('button', { name: 'Zapisz' }).tap()
    await dialog.getByRole('button', { name: 'Anuluj' }).tap()
    await expect(page.getByRole('alert')).toContainText(/Nie zapisano okrążenia.*Baza nie odpowiada/)
    await add.tap()
    await expect(dialog.getByRole('button', { name: 'Zapisz' })).toBeEnabled()
    await expect(dialog.getByText('Baza nie odpowiada')).toHaveCount(0)
  })

  test('a lap saved slowly leaves the dialog opened meanwhile', async ({ page }) => {
    const { event } = await seedEvent({ name: 'E2E okrążenie wolno' })
    const run = await relayWithLaps(event, 0)
    await page.route('**/api/races/*/team-laps', async (route) => { if (route.request().method() === 'POST') await wait(1200); await route.fallback() })
    await page.goto(`/events/${event.id}/results`)
    const add = page.getByRole('button', { name: /Dodaj okrążenie/ })
    const dialog = page.getByRole('dialog')
    await page.waitForTimeout(1500) // the time offered is the whole second, and it must be after the gun
    await add.tap()
    await dialog.getByRole('button', { name: 'Zapisz' }).tap()
    await dialog.getByRole('button', { name: 'Anuluj' }).tap()
    await add.tap()
    await expect.poll(async () => (await api.get(`/races/${run.id}/team-laps`)).length).toBe(1)
    await page.waitForTimeout(600)
    await expect(dialog).toBeVisible()
  })

  test('a check-in from the T-shirt dialog saved slowly leaves the dialog of another runner; a failure names its own', async ({ page }) => {
    const { event, people } = await seedEvent({ name: 'E2E koszulki', runners: RUNNERS })
    for (const p of people) await api.patch(`/participants/${p.id}`, { tshirtSize: 'M' })
    let fail = false
    await page.route('**/api/participants/*/checkin', async (route) => {
      await wait(1000)
      if (fail) return route.fulfill({ status: 500, json: { error: 'Baza nie odpowiada' } })
      await checkIn(event.id, people.filter((p) => route.request().url().includes(p.id)))
      await route.fulfill({ json: { data: {} } })
    })
    await page.goto(`/events/${event.id}?tab=participants`)
    const card = (p) => page.getByRole('listitem').filter({ hasText: p.lastName })
    const dialog = page.getByRole('dialog')
    const open = async (p) => { await card(p).getByRole('button', { name: 'Zamelduj' }).tap(); await dialog.getByRole('checkbox').check() }
    await open(people[0])
    await dialog.getByRole('button', { name: 'Zamelduj' }).tap()
    await dialog.getByRole('button', { name: 'Anuluj' }).tap()
    await open(people[1])
    await expect(page.getByText(/Zameldowany \d/)).toBeAttached()
    await expect(dialog).toContainText('Czyż')

    fail = true
    await dialog.getByRole('button', { name: 'Zamelduj' }).tap()
    await dialog.getByRole('button', { name: 'Anuluj' }).tap()
    await expect(page.getByRole('alert')).toContainText(/Celina Czyż.*Baza nie odpowiada/)
  })

  test('a finish correction that fails does not show in the dialog of another runner', async ({ page }) => {
    const { event, category, people } = await seedEvent({ name: 'E2E poprawka cudza', runners: RUNNERS })
    await checkIn(event.id, people)
    const run = await api.post(`/categories/${category.id}/races`)
    await api.post(`/races/${run.id}/assign-gun-start`, { participantIds: ids(people) })
    for (const r of await resultsOf(run.id)) await api.patch(`/results/${r.id}`, { finishTime: new Date().toISOString() })
    await failSlowly(page, '**/api/results/*', 'PATCH')
    await page.goto(`/events/${event.id}/results`)
    const edit = (p) => page.getByRole('listitem').filter({ hasText: p.lastName }).getByRole('button', { name: /^Meta / }).tap()
    const dialog = page.getByRole('dialog')
    await edit(people[0])
    await dialog.getByRole('button', { name: 'Zapisz' }).tap()
    await dialog.getByRole('button', { name: 'Anuluj' }).tap()
    await edit(people[1])
    await page.waitForTimeout(1600)
    await expect(dialog).toContainText('Czyż')
    await expect(dialog.getByText('Baza nie odpowiada')).toHaveCount(0)
    await dialog.getByRole('button', { name: 'Anuluj' }).tap()
    await expect(page.getByRole('alert')).toContainText(/Anna Borowik.*Baza nie odpowiada/)
  })

  test('two failures at once are both in sight', async ({ page }) => {
    const { event, category, people } = await seedEvent({ name: 'E2E dwa błędy', runners: RUNNERS })
    await relayWithLaps(event, 1)
    await checkIn(event.id, people)
    const run = await api.post(`/categories/${category.id}/races`)
    await api.post(`/races/${run.id}/assign-gun-start`, { participantIds: ids(people) })
    await page.route('**/api/{results,team-laps}/*', (r) => (r.request().method() === 'PATCH' ? r.fulfill({ status: 500, json: { error: 'Baza nie odpowiada' } }) : r.fallback()))
    await page.goto(`/events/${event.id}/results`)
    await page.getByRole('button', { name: 'Zalicz' }).tap()
    await page.getByRole('button', { name: 'META', exact: true }).first().tap()
    for (const text of ['Nie zapisano okrążenia', 'Nie zapisano mety']) {
      await expect.poll(() => page.getByText(text).evaluate((el) => {
        const r = el.getBoundingClientRect()
        return document.elementFromPoint(r.left + 5, r.top + r.height / 2) === el
      })).toBe(true)
    }
  })
})
