import { test, expect } from '@playwright/test'
import { seedEvent, participantsOf, publishReads, api } from './lib/stack.js'

const RUNNERS = [
  { firstName: 'Anna', lastName: 'Borowik', gender: 'K' },
  { firstName: 'Piotr', lastName: 'Dąbek' },
  { firstName: 'Ewa', lastName: 'Jodłowska', gender: 'K' },
]

// A chip held at the antenna: a second of strong reads.
const hold = (epc) => Array.from({ length: 10 }, (_, i) => ({ epc, atMs: i * 100, rssi: -3500 }))

test('the RFID dialog checks the current chip and moves on to the next bib', async ({ page }) => {
  const { event, people } = await seedEvent({ name: 'E2E rfid', runners: RUNNERS })
  for (const [i, p] of people.entries()) await api.patch(`/participants/${p.id}`, { bibNumber: i + 1 })
  await api.patch(`/participants/${people[1].id}`, { rfidEpc: null })
  const [anna, piotr, ewa] = people
  const fresh = `E2E${Math.floor(Math.random() * 0xffffff).toString(16).toUpperCase().padStart(6, '0')}${'9'.repeat(15)}`

  await page.goto(`/events/${event.id}?tab=participants`)
  await page.getByRole('row').filter({ hasText: 'Borowik' }).getByTitle(anna.rfidEpc).click()
  const dialog = page.getByText('Przypisz RFID').locator('xpath=ancestor::div[contains(@class,"max-w-md")]')
  await expect(dialog.getByText(`Obecny chip: ${anna.rfidEpc}`)).toBeVisible()

  // #1's own chip: it matches, and „Dalej” moves on without saving.
  await publishReads(hold(anna.rfidEpc))
  await expect(dialog.getByText('Zgadza się z obecnym chipem')).toBeVisible()
  await dialog.getByRole('button', { name: 'Dalej → #2' }).click()

  // #2 has no chip: a free one is saved and the dialog moves to #3.
  await expect(dialog.getByText('#2 Piotr Dąbek')).toBeVisible()
  await expect(dialog.getByText('Obecny chip: brak')).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Pomiń → #3' })).toBeVisible()
  await publishReads(hold(fresh))
  await dialog.getByRole('button', { name: 'Zapisz i dalej → #3' }).click()
  await expect(dialog.getByText('#3 Ewa Jodłowska')).toBeVisible()
  await expect.poll(async () => (await participantsOf(event.id)).find((p) => p.id === piotr.id).rfidEpc).toBe(fresh)

  // At #3, another runner's chip is named, and the last bib offers no „dalej”.
  await publishReads(hold(anna.rfidEpc))
  await expect(dialog.getByText('#1 Anna Borowik')).toBeVisible()
  await expect(dialog.getByRole('button', { name: /dalej/i })).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Anuluj' }).click()

  const after = await participantsOf(event.id)
  expect(after.find((p) => p.id === anna.id).rfidEpc).toBe(anna.rfidEpc)
  expect(after.find((p) => p.id === ewa.id).rfidEpc).toBe(ewa.rfidEpc)
})
