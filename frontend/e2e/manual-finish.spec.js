// Two runners crossing the line together: both are saved, each with the time of its own tap, on a
// slow link too. The rows are pressed at the place they had before the first press, as a hand does.
import { test, expect } from '@playwright/test'
import { api, seedEvent, checkIn, publishReads, pass, resultsOf } from './lib/stack.js'

const RUNNERS = [
  { firstName: 'Anna', lastName: 'Borowik', gender: 'K' },
  { firstName: 'Celina', lastName: 'Czyż', gender: 'K' },
  { firstName: 'Piotr', lastName: 'Dąbek' },
  { firstName: 'Ewa', lastName: 'Lis', gender: 'K' },
]
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms))

async function runningRace(name) {
  const { event, category, people } = await seedEvent({ name, runners: RUNNERS })
  for (const [i, p] of people.entries()) await api.patch(`/participants/${p.id}`, { bibNumber: i + 1 })
  await checkIn(event.id, people)
  const run = await api.post(`/categories/${category.id}/races`)
  await api.post(`/races/${run.id}/assign-gun-start`, { participantIds: people.map((p) => p.id) })
  return { event, category, people, run }
}

/** Records every finish sent, by surname; `slow` holds back the saves and the lists. */
async function watch(page, run, people, { slow = false } = {}) {
  const nameOf = Object.fromEntries((await resultsOf(run.id)).map((r) => [r.id, people.find((p) => p.id === r.participantId).lastName]))
  const sent = []
  await page.route('**/api/results/*', async (route) => {
    if (route.request().method() === 'PATCH') sent.push({ who: nameOf[route.request().url().split('/').at(-1)], at: Date.parse(route.request().postDataJSON().finishTime) })
    if (slow) await wait(700)
    await route.fallback()
  })
  if (slow) await page.route(/\/api\/(races|events)\/[^/]+\/results/, async (route) => { await wait(800); await route.fallback().catch(() => {}) })
  return sent
}
const finishers = async (run, people) => (await resultsOf(run.id)).filter((r) => r.finishTime).map((r) => people.find((p) => p.id === r.participantId).lastName).sort()

const PLACES = {
  'Ręczna meta': async (page, event) => {
    await page.goto(`/events/${event.id}/race`)
    await page.getByRole('button', { name: /Ręczna meta/ }).click()
    return page.getByRole('dialog').getByRole('button', { name: 'META', exact: true })
  },
  'Przegląd trasy': async (page, event) => {
    await page.goto(`/events/${event.id}/results`)
    return page.getByRole('button', { name: 'META', exact: true })
  },
}
const DEVICES = {
  phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
  desktop: { viewport: { width: 1440, height: 900 }, hasTouch: false, isMobile: false },
}

for (const [device, use] of Object.entries(DEVICES)) {
  test.describe(device, () => {
    test.use(use)
    const press = (page, { at }) => (use.hasTouch ? page.touchscreen.tap(...at) : page.mouse.click(...at))
    const spots = async (page, meta) => {
      await expect(meta).toHaveCount(4)
      await page.waitForTimeout(300)
      // With who is there: runners with the same start time come in any order.
      return meta.evaluateAll((els, names) => els.map((el) => {
        let row = el
        while (!names.some((n) => row.textContent.includes(n))) row = row.parentElement
        const b = el.getBoundingClientRect()
        return { at: [b.x + b.width / 2, b.y + b.height / 2], who: names.find((n) => row.textContent.includes(n)) }
      }), RUNNERS.map((x) => x.lastName))
    }

    for (const [place, open] of Object.entries(PLACES)) {
      // Both ways: a finisher leaves the list of the dialog and moves to the top of the overview.
      // 200 ms: both saves overlap; 1000: the list is being read; 1700 on a slow link, 450 on a fast
      // one: the first finish is already on the screen.
      for (const [slow, gap, [first, second]] of [[true, 200, [0, 1]], [true, 1000, [1, 0]], [true, 1700, [0, 1]], [false, 450, [1, 0]]]) {
        test(`${place}: two runners ${gap} ms apart${slow ? ', slow link' : ''}, row ${first} then ${second}`, async ({ page }) => {
          const { event, people, run } = await runningRace('E2E dwie mety')
          const sent = await watch(page, run, people, { slow })
          const rows = await spots(page, await open(page, event))
          await press(page, rows[first])
          await page.waitForTimeout(gap)
          await press(page, rows[second])
          await expect.poll(() => finishers(run, people)).toEqual([rows[0].who, rows[1].who].sort())
          expect(sent.map((s) => s.who)).toEqual([rows[first].who, rows[second].who])
          expect(Math.abs(sent[1].at - sent[0].at - gap)).toBeLessThan(150)
          await page.waitForTimeout(500)
          expect(sent).toHaveLength(2)
        })
      }

      test(`${place}: the same runner twice 1000 ms apart, slow link: one finish`, async ({ page }) => {
        const { event, people, run } = await runningRace('E2E jedna meta')
        const sent = await watch(page, run, people, { slow: true })
        const rows = await spots(page, await open(page, event))
        await press(page, rows[1])
        await page.waitForTimeout(1000)
        await press(page, rows[1])
        await page.waitForTimeout(2500)
        expect(sent.map((s) => s.who)).toEqual([rows[1].who])
        expect(await finishers(run, people)).toEqual([rows[1].who])
      })

      test(`${place}: of two overlapping finishes one fails and is named, the other is saved`, async ({ page }) => {
        const { event, people, run } = await runningRace('E2E błąd jednej mety')
        await watch(page, run, people, { slow: true })
        const rows = await spots(page, await open(page, event))
        const failing = (await resultsOf(run.id)).find((r) => r.participantId === people.find((p) => p.lastName === rows[0].who).id).id
        let failed = false
        await page.route(`**/api/results/${failing}`, async (route) => {
          if (failed) return route.fallback()
          failed = true
          await wait(700)
          await route.fulfill({ status: 500, json: { error: 'Baza nie odpowiada' } })
        })
        await press(page, rows[0])
        await page.waitForTimeout(200)
        await press(page, rows[1])
        const alert = page.getByRole('alert')
        await expect(alert).toContainText(rows[0].who)
        await expect.poll(() => finishers(run, people)).toEqual([rows[1].who])
        await expect(alert).toContainText(rows[0].who)
        await expect(alert).not.toContainText(rows[1].who)
        await press(page, rows[0])
        await expect.poll(() => finishers(run, people)).toEqual([rows[0].who, rows[1].who].sort())
        await expect(alert).toHaveCount(0)
      })
    }

    const dialog = (page) => page.getByRole('dialog')
    const metas = (page) => dialog(page).getByRole('button', { name: 'META', exact: true })
    const finishOf = async (run, person) => (await resultsOf(run.id)).find((r) => r.participantId === person.id).finishTime
    const openManual = (page) => page.getByRole('button', { name: /Ręczna meta/ }).click()
    const rowOf = (page, person) => dialog(page).locator('div.border-b').filter({ hasText: person.lastName })

    test('„Ręczna meta” starts from the runners of now after closing it and after a search', async ({ page }) => {
      const { event, people } = await runningRace('E2E ponownie')
      const [anna, celina] = people
      await page.goto(`/events/${event.id}/race`)
      await openManual(page)
      await rowOf(page, anna).getByRole('button').click()
      await expect(rowOf(page, anna)).toContainText('✓')

      // A search typed and cleared again starts from now as well.
      const search = dialog(page).getByPlaceholder(/Numer startowy/)
      await search.fill('Czy')
      await expect(metas(page)).toHaveCount(1)
      await search.fill('')
      await expect(metas(page)).toHaveCount(3)
      await expect(rowOf(page, anna)).toHaveCount(0)
      await rowOf(page, celina).getByRole('button').click()
      await expect(rowOf(page, celina)).toContainText('✓')

      await dialog(page).getByRole('button', { name: 'Zamknij' }).last().click()
      await openManual(page)
      await expect(metas(page)).toHaveCount(2)
      await expect(rowOf(page, anna)).toHaveCount(0)
      await expect(rowOf(page, celina)).toHaveCount(0)
    })

    test('„Ręczna meta” after stop and resume: META goes to the new run, the old finish stays', async ({ page }) => {
      const { event, category, people, run } = await runningRace('E2E wznowienie')
      const [anna] = people
      await page.goto(`/events/${event.id}/race`)
      await openManual(page)
      await rowOf(page, anna).getByRole('button').click()
      await expect(rowOf(page, anna)).toContainText('✓')
      await dialog(page).getByRole('button', { name: 'Zamknij' }).last().click()

      const old = await finishOf(run, anna)
      expect(old).toBeTruthy()
      await page.getByRole('button', { name: 'Zatrzymaj wyścig' }).click()
      await page.getByRole('slider').press('End')
      await dialog(page).getByRole('button', { name: 'Zatrzymaj wyścig' }).click()
      await page.getByRole('button', { name: 'Wznów' }).click()
      await dialog(page).getByRole('button', { name: /Startuj teraz/ }).click()
      await expect(page.getByRole('button', { name: 'Zatrzymaj wyścig' })).toBeVisible()
      const resumed = (await api.get(`/events/${event.id}/races`)).find((r) => r.id !== run.id)
      expect(resumed.categoryId).toBe(category.id)
      await api.post(`/races/${resumed.id}/assign-gun-start`, { participantIds: people.map((p) => p.id) })
      await openManual(page)
      await expect(metas(page)).toHaveCount(4)
      for (const p of people) await expect(rowOf(page, p)).toHaveCount(1)
      await rowOf(page, anna).getByRole('button').click()
      await expect.poll(() => finishOf(resumed, anna)).toBeTruthy()
      expect(await finishOf(run, anna)).toBe(old)
    })

    test('„Ręczna meta”: a chip finish takes the META away and moves nobody', async ({ page }) => {
      const { event, people, run } = await runningRace('E2E meta z chipa')
      await page.goto(`/events/${event.id}/race`)
      await openManual(page)
      const rows = await spots(page, metas(page))
      const first = people.find((p) => p.lastName === rows[0].who)
      await publishReads(pass(first.rfidEpc, 6000))
      await expect(rowOf(page, first)).toContainText('✓', { timeout: 15_000 })
      await expect(rowOf(page, first).getByRole('button')).toHaveCount(0)
      const finish = await finishOf(run, first)
      await press(page, rows[0])
      await press(page, rows[1])
      await expect.poll(() => finishers(run, people)).toEqual([rows[0].who, rows[1].who].sort())
      expect(await finishOf(run, first)).toBe(finish)
    })

    test('the run open in „Ręczna meta” is stopped and resumed elsewhere: only the new run is offered', async ({ page }) => {
      const { event, category, people, run } = await runningRace('E2E wznowienie obok')
      await page.goto(`/events/${event.id}/race`)
      await openManual(page)
      await rowOf(page, people[0]).getByRole('button').click()
      await expect(rowOf(page, people[0])).toContainText('✓')
      const old = await finishOf(run, people[0])
      await api.patch(`/races/${run.id}`, { status: 'finished', markRemainingDnf: true })
      const resumed = await api.post(`/categories/${category.id}/races`)
      await api.post(`/races/${resumed.id}/assign-gun-start`, { participantIds: people.map((p) => p.id) })
      await expect(metas(page)).toHaveCount(4, { timeout: 10_000 })
      await rowOf(page, people[0]).getByRole('button').click()
      await expect.poll(() => finishOf(resumed, people[0])).toBeTruthy()
      expect(await finishOf(run, people[0])).toBe(old)
    })

    test('Przegląd trasy and the audit offer nothing of a run that was resumed', async ({ page }) => {
      const { event, category, people, run } = await runningRace('E2E wznowienie audyt')
      await page.goto(`/events/${event.id}/results`)
      const meta = page.getByRole('button', { name: 'META', exact: true })
      await expect(meta).toHaveCount(4)
      const late = (await resultsOf(run.id)).map((r) => r.id)
      const writes = []
      page.on('request', (r) => { if (r.method() === 'PATCH') writes.push(r.url().split('/').at(-1)) })
      await meta.first().click()
      await api.patch(`/races/${run.id}`, { status: 'finished', markRemainingDnf: false })
      const resumed = await api.post(`/categories/${category.id}/races`)
      await api.post(`/races/${resumed.id}/assign-gun-start`, { participantIds: people.map((p) => p.id) })
      await expect(meta).toHaveCount(4)
      await meta.first().click()
      await expect.poll(() => writes.length).toBe(2)
      expect(late).toContain(writes[0])
      expect(late).not.toContain(writes[1])

      await page.goto(`/events/${event.id}/race`)
      await page.getByRole('tab', { name: /Audit/ }).click()
      await expect(page.getByRole('button', { name: 'Podaj czas startu' })).toHaveCount(4)
      await expect(meta).toHaveCount(3)
      await meta.first().click()
      await expect.poll(() => writes.length).toBe(3)
      expect(late).not.toContain(writes[2])
    })

    test('a race started by the countdown can be resumed', async ({ page }) => {
      const { event, people } = await seedEvent({ name: 'E2E odliczanie', runners: RUNNERS })
      await checkIn(event.id, people)
      await page.goto(`/events/${event.id}/race`)
      await page.getByRole('button', { name: 'Rozpocznij wyścig' }).click()
      await dialog(page).getByRole('button', { name: 'Rozpocznij odliczanie' }).click()
      await expect(page.getByRole('button', { name: 'Zatrzymaj wyścig' })).toBeVisible({ timeout: 15_000 })
      const [run] = await api.get(`/events/${event.id}/races`)
      await api.patch(`/races/${run.id}`, { status: 'finished' })
      await page.getByRole('button', { name: 'Wznów' }).click()
      await expect(dialog(page).getByRole('button', { name: /Startuj teraz/ })).toBeEnabled()
      await expect(dialog(page).getByText('Startowanie...')).toHaveCount(0)
    })

    test('„Startuj wszystkie” that fails after its dialog was closed says so', async ({ page }) => {
      const { event, people } = await seedEvent({ name: 'E2E start wszystkich', runners: RUNNERS })
      const other = await api.post(`/events/${event.id}/categories`, { name: '5 km', slug: '5km' })
      await checkIn(event.id, [...people, await api.post(`/events/${event.id}/participants`, { firstName: 'Ola', lastName: 'Pusta', categoryId: other.id })])
      await page.route('**/api/categories/*/races', async (route) => {
        if (route.request().method() !== 'POST') return route.fallback()
        await wait(700)
        await route.fulfill({ status: 500, json: { error: 'Baza nie odpowiada' } })
      })
      await page.goto(`/events/${event.id}/race`)
      await page.getByRole('button', { name: /Startuj wszystkie/ }).click()
      await dialog(page).getByRole('button', { name: /Startuj teraz/ }).click()
      await dialog(page).getByRole('button', { name: 'Anuluj' }).click()
      await expect(page.getByRole('alert')).toContainText('Baza nie odpowiada')
    })

    test('audit: a start time saved slowly leaves the editor opened meanwhile for another runner', async ({ page }) => {
      const { event, run } = await runningRace('E2E dwa edytory')
      await page.route('**/api/results/*', async (route) => { await wait(1200); await route.fallback() })
      await page.goto(`/events/${event.id}/race`)
      await page.getByRole('tab', { name: /Audit/ }).click()
      const box = use.hasTouch ? page.getByRole('textbox', { name: 'Czas startu' }) : page.getByPlaceholder('HH:MM:SS')
      await page.getByRole('button', { name: 'Podaj czas startu' }).first().click()
      await box.fill('08:05:30')
      await page.getByRole('button', { name: use.hasTouch ? 'Zapisz' : 'OK', exact: true }).click()
      await page.getByRole('button', { name: 'Podaj czas startu' }).last().click()
      await box.fill('08:06')
      await expect.poll(async () => (await resultsOf(run.id)).filter((r) => r.startTimeSource === 'manual').length).toBe(1)
      await page.waitForTimeout(500)
      await expect(box).toHaveValue('08:06')
    })

    test('Przegląd trasy: a correction saved slowly leaves the editor opened meanwhile for another runner', async ({ page }) => {
      const { event, people, run } = await runningRace('E2E dwie poprawki')
      for (const r of await resultsOf(run.id)) await api.patch(`/results/${r.id}`, { finishTime: new Date().toISOString() })
      await page.route('**/api/results/*', async (route) => { await wait(1500); await route.fallback() })
      await page.goto(`/events/${event.id}/results`)
      const edit = (p) => use.hasTouch
        ? page.locator('li').filter({ hasText: p.lastName }).getByRole('button', { name: /^Meta / }).click()
        : page.locator('tr').filter({ hasText: p.lastName }).locator('td').getByText(/^\d\d:\d\d:\d\d$/).last().click()
      const box = use.hasTouch ? page.getByRole('textbox', { name: 'Czas mety' }) : page.locator('table input')
      await edit(people[0])
      await box.fill('23:30:00')
      await page.getByRole('button', { name: use.hasTouch ? 'Zapisz' : 'OK', exact: true }).click()
      if (use.hasTouch) await page.getByRole('button', { name: 'Anuluj' }).click()
      await edit(people[1])
      await box.fill('23:45:10')
      await expect.poll(async () => new Date(await finishOf(run, people[0])).getMinutes()).toBe(30)
      await page.waitForTimeout(500)
      await expect(box).toHaveValue('23:45:10')
    })
  })
}

for (const apart of [39, 30, 24]) {
  test.describe(`off centre ${apart} px`, () => {
    test.use(DEVICES.phone)
    test(`„Ręczna meta”: low on one META, high on the next, ${apart} px apart: two finishes`, async ({ page }) => {
      const { event, people, run } = await runningRace('E2E blisko')
      const sent = await watch(page, run, people)
      const meta = await PLACES['Ręczna meta'](page, event)
      await expect(meta).toHaveCount(4)
      await page.waitForTimeout(300)
      const [a, b] = [await meta.nth(1).boundingBox(), await meta.nth(2).boundingBox()]
      const x = a.x + a.width / 2
      const low = a.y + a.height - 2 - Math.max(0, apart - (b.y - a.y - a.height) - 5)
      expect(low).toBeGreaterThan(a.y)
      expect(low + apart).toBeGreaterThan(b.y)
      await page.touchscreen.tap(x, low)
      await page.waitForTimeout(300)
      await page.touchscreen.tap(x, low + apart)
      await expect.poll(async () => (await finishers(run, people)).length).toBe(2)
      expect(new Set(sent.map((s) => s.who)).size).toBe(2)
    })
  })
}

test('desktop audit: a start time takes a one-digit hour, and a text that is no time says so', async ({ page }) => {
  const { event, run } = await runningRace('E2E audyt desktop')
  await page.goto(`/events/${event.id}/race`)
  await page.getByRole('tab', { name: /Audit/ }).click()
  const box = page.getByPlaceholder('HH:MM:SS')
  const ok = page.getByRole('button', { name: 'OK', exact: true })
  const starts = async () => (await resultsOf(run.id)).filter((r) => r.startTimeSource === 'manual')
    .map((r) => new Date(r.startTime).toLocaleTimeString('pl-PL', { hour12: false })).sort()

  await page.getByRole('button', { name: 'Podaj czas startu' }).first().click()
  await expect(ok).toBeEnabled()
  for (const bad of ['abc', '', '24:00:00', '8:5']) {
    await box.fill(bad)
    await ok.click()
    await expect(page.getByRole('alert')).toContainText('HH:MM')
  }
  expect(await starts()).toEqual([])
  await box.fill('8:05:30')
  await expect(page.getByRole('alert')).toHaveCount(0)
  await ok.click()
  await expect.poll(starts).toEqual(['08:05:30'])
  await page.getByRole('button', { name: 'Podaj czas startu' }).first().click()
  await box.fill('8:06')
  await ok.click()
  await expect.poll(starts).toEqual(['08:05:30', '08:06:00'])
})
