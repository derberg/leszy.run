import { test, expect } from '@playwright/test'
import { api, seedEvent, checkIn, publishReads, pass, resultsOf } from './lib/stack.js'

const RUNNERS = [
  { firstName: 'Anna', lastName: 'Borowik', gender: 'K' },
  { firstName: 'Piotr', lastName: 'Dąbek' },
  { firstName: 'Ewa', lastName: 'Jodłowska', gender: 'K' },
]

const activeRun = async (eventId) =>
  (await api.get(`/events/${eventId}/races`)).find((r) => r.status === 'active')

test.describe('race day', () => {
  test('a race started from race control times chip starts and finishes', async ({ page }) => {
    const { event, people } = await seedEvent({ name: 'E2E wyścig', runners: RUNNERS, minFinishSeconds: 5 })
    const [anna, piotr, ewa] = people // Ewa never crosses the line
    await checkIn(event.id, people)

    await page.goto(`/events/${event.id}/race`)
    await page.getByRole('button', { name: 'Rozpocznij wyścig' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Rozpocznij odliczanie' }).click()
    await expect(page.getByRole('button', { name: 'Zatrzymaj wyścig' })).toBeVisible({ timeout: 15_000 })
    const run = await activeRun(event.id)
    expect(run).toBeTruthy()

    // Start passes right after the gun, finish passes after min_finish_seconds.
    await publishReads([
      ...pass(anna.rfidEpc, 0), ...pass(piotr.rfidEpc, 200),
      ...pass(anna.rfidEpc, 6000), ...pass(piotr.rfidEpc, 7000),
    ])

    await expect.poll(async () => (await resultsOf(run.id)).filter((r) => r.status === 'finished').length,
      { timeout: 20_000 }).toBe(2)
    const byId = Object.fromEntries((await resultsOf(run.id)).map((r) => [r.participantId, r]))
    expect(byId[anna.id].startTimeSource).toBe('chip')
    expect(Date.parse(byId[anna.id].finishTime)).toBeLessThan(Date.parse(byId[piotr.id].finishTime))
    expect(byId[ewa.id].finishTime).toBeFalsy()

    await page.goto(`/events/${event.id}/results`)
    const rows = page.locator('tbody tr')
    await expect(rows.nth(0)).toContainText('Borowik')
    await expect(rows.nth(0)).toContainText('Ukończony')
    await expect(rows.nth(1)).toContainText('Dąbek')
    await expect(rows.nth(1)).toContainText('Ukończony')
    await expect(page.getByRole('row').filter({ hasText: 'Jodłowska' })).not.toContainText('Ukończony')
  })

  test('an operator orders a chip tie by hand', async ({ page }) => {
    const { event, category, people } = await seedEvent({ name: 'E2E remis', runners: RUNNERS.slice(0, 2), minFinishSeconds: 5 })
    const [anna, piotr] = people
    const run = await api.post(`/categories/${category.id}/races`)

    // Anna's finish peak comes 100 ms before Piotr's: a tie the chip cannot order.
    await publishReads([
      ...pass(anna.rfidEpc, 0), ...pass(piotr.rfidEpc, 0),
      ...pass(anna.rfidEpc, 6000), ...pass(piotr.rfidEpc, 6100),
    ])
    await expect.poll(async () => (await resultsOf(run.id)).filter((r) => r.finishTime).length,
      { timeout: 20_000 }).toBe(2)

    await page.goto(`/events/${event.id}/results`)
    await expect(page.getByText('Remisy chipowe: 1')).toBeVisible()
    await page.getByText(/⇅/).first().click()
    await page.getByRole('button', { name: `#${piotr.bibNumber} pierwszy` }).click()

    await expect.poll(async () => {
      const rs = await resultsOf(run.id)
      const p = rs.find((r) => r.participantId === piotr.id)
      const a = rs.find((r) => r.participantId === anna.id)
      return p.manualOverride && Date.parse(p.finishTime) < Date.parse(a.finishTime)
    }).toBe(true)
    await expect(page.getByText(/Remisy chipowe/)).toBeHidden()
  })
})
