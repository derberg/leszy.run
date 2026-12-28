import { test, expect } from './fixtures.js'
import { opensAtTop } from './screen.js'

// The self check-in link from the SMS: the QR replaces the form at the same address. Every read and
// the write are answered here, so no timing event is needed.
test('G-96 390 px: after „Potwierdzam” the check-in confirmation is on the screen', async ({ actors }) => {
  const page = await actors.runner.newPage()
  await page.setViewportSize({ width: 390, height: 700 })
  const documents = ['Regulamin zawodów', 'Oświadczenie o stanie zdrowia', 'Zgoda na wizerunek']
    .map((name, i) => ({ id: `d${i}`, name, url: null, type: 'acknowledge', required_for: 'all' }))
  await page.route('**/rest/v1/events?**', (r) => r.fulfill({ json: { id: 'e1', slug: 'bieg-probny', name: 'Bieg Próbny', date: '2027-05-01', location: 'Nieborowice' } }))
  await page.route('**/rest/v1/categories?**', (r) => r.fulfill({ json: [{ id: 'c1', name: 'Bieg 9 km' }] }))
  await page.route('**/rest/v1/event_documents?**', (r) => r.fulfill({ json: documents }))
  await page.route('**/self-checkin', (r) => r.fulfill({
    json: r.request().postDataJSON().action === 'get'
      ? { data: { checkedIn: false, participant: { first_name: 'Ola', last_name: 'Testowa', bib_number: 7, category_id: 'c1', minor: true } } }
      : { data: { ok: true } },
  }))
  await page.goto('/events/bieg-probny/checkin?p=p1&t=t1')
  for (const { name } of documents) await page.getByRole('checkbox', { name }).check()
  await page.getByRole('button', { name: 'Potwierdzam' }).click()
  await opensAtTop(page, 'Zameldowano!')
})
