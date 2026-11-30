import { test, expect } from '@playwright/test'
import { seedEvent, participantsOf } from './lib/stack.js'

const RUNNERS = [
  { firstName: 'Anna', lastName: 'Borowik', gender: 'K', club: 'KB Las' },
  { firstName: 'Piotr', lastName: 'Dąbek', club: 'KB Las' },
  { firstName: 'Ewa', lastName: 'Jodłowska', gender: 'K' },
]

const rowOf = (page, lastName) => page.getByRole('row').filter({ hasText: lastName })

test.describe('participants table', () => {
  test('a runner who handed the bib back is marked „Nie startuje”', async ({ page }) => {
    const { event, people } = await seedEvent({ name: 'E2E uczestnicy', runners: RUNNERS })
    const target = people[1]

    await page.goto(`/events/${event.id}?tab=participants`)
    await rowOf(page, 'Dąbek').getByRole('button', { name: 'Nie startuje' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Nie startuje' }).click()

    await expect(page.getByText('1 nie startuje')).toBeVisible()
    await expect(rowOf(page, 'Dąbek').getByText('DNS')).toBeVisible()
    const after = await participantsOf(event.id)
    expect(after.find((p) => p.id === target.id).withdrawnAt).toBeTruthy()
    expect(after.filter((p) => p.withdrawnAt)).toHaveLength(1)
  })

  test('editing a club inline saves it to the backend', async ({ page }) => {
    const { event, people } = await seedEvent({ name: 'E2E klub', runners: RUNNERS })
    const target = people[2]

    await page.goto(`/events/${event.id}?tab=participants`)
    // Columns: emoji, Nr, Zawodnik, Kontakt, Klub.
    const club = rowOf(page, 'Jodłowska').getByRole('cell').nth(4)
    await club.click()
    await club.getByRole('textbox').fill('Leszy Team')
    await club.getByRole('textbox').press('Enter')

    await expect(club).toHaveText('Leszy Team')
    await expect.poll(async () => (await participantsOf(event.id)).find((p) => p.id === target.id).club)
      .toBe('Leszy Team')
    const others = (await participantsOf(event.id)).filter((p) => p.id !== target.id)
    expect(others.map((p) => p.club)).toEqual(['KB Las', 'KB Las'])
  })
})
