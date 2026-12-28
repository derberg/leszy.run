import { test, expect } from './fixtures.js'
import { opensAtTop } from './screen.js'

// The calendar's „Dodaj wydarzenie”: a long form whose thank-you replaces it at the same address.
// Nothing is sent: the submission and the geocoder are answered here.
test('G-95 390 px: after „Dodaj wydarzenie” the thank-you is on the screen', async ({ actors }) => {
  const page = await actors.runner.newPage()
  await page.setViewportSize({ width: 390, height: 700 })
  await page.route('**/nominatim.openstreetmap.org/**', (r) => r.fulfill({ json: [] }))
  await page.route('**/submit-contribution', (r) => r.fulfill({ json: { data: { id: 'x' } } }))
  await page.goto('/kalendarz/dodaj')
  await page.locator('form input[type="text"]:not([tabindex="-1"])').first().fill('Bieg Próbny')
  await page.locator('input[type="date"]').first().fill('2027-05-01')
  await page.locator('form button[type="submit"]').click()
  await opensAtTop(page, 'Wydarzenie zgłoszone')
})
