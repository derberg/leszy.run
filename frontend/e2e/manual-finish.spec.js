// Two runners crossing the line together: both are saved, each with the time of its own tap, on a
// slow link too. The rows are pressed at the place they had before the first press, as a hand does.
import { test, expect } from '@playwright/test'
import { api, seedEvent, checkIn, resultsOf } from './lib/stack.js'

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
  return { event, people, run }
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
      for (const [slow, gap] of [[false, 200], [false, 450], [true, 200], [true, 1000], [true, 1700]]) {
        // Both ways: a finisher leaves the list of the dialog and moves to the top of the overview.
        for (const [first, second] of [[0, 1], [1, 0]]) {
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
      }

      for (const gap of [200, 1000]) {
        test(`${place}: the same runner twice ${gap} ms apart, slow link: one finish`, async ({ page }) => {
          const { event, people, run } = await runningRace('E2E jedna meta')
          const sent = await watch(page, run, people, { slow: true })
          const rows = await spots(page, await open(page, event))
          await press(page, rows[1])
          await page.waitForTimeout(gap)
          await press(page, rows[1])
          await page.waitForTimeout(2500)
          expect(sent.map((s) => s.who)).toEqual([rows[1].who])
          expect(await finishers(run, people)).toEqual([rows[1].who])
        })
      }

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
