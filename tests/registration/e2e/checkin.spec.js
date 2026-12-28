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

// The office's side: the participant's card replaces the panel and back.
test('G-99 390 px: „Zamelduj” in the office: a refusal shows by the button, the success at the top of the panel', async ({ actors }) => {
  const page = await actors.runner.newPage()
  await page.setViewportSize({ width: 390, height: 600 })
  const documents = ['Regulamin zawodów', 'Oświadczenie o stanie zdrowia', 'Zgoda na wizerunek', 'Karta startowa']
    .map((name, i) => ({ id: `d${i}`, name, url: null, type: 'acknowledge', required_for: 'all' }))
  const participant = { id: 'p1', first_name: 'Ola', last_name: 'Testowa', bib_number: 7, category_id: 'c1', birth_date: '2012-03-01' }
  let refuse = true
  await page.addInitScript(() => localStorage.setItem('leszyrun_checkin_pin', '1234'))
  await page.route('**/rest/v1/events?**', (r) => r.fulfill({ json: { id: 'e1', slug: 'bieg-probny', name: 'Bieg Próbny', date: '2027-05-01', location: 'Nieborowice' } }))
  await page.route('**/rest/v1/categories?**', (r) => r.fulfill({ json: [{ id: 'c1', name: 'Bieg 9 km' }] }))
  await page.route('**/rest/v1/event_documents?**', (r) => r.fulfill({ json: documents }))
  await page.route('**/rest/v1/checkins?**', (r) => r.fulfill({ json: [] }))
  await page.route('**/rest/v1/rpc/check_checkin_pin', (r) => r.fulfill({ json: true }))
  await page.route('**/rest/v1/rpc/get_participant_admin', (r) => r.fulfill({ json: participant }))
  await page.route('**/rest/v1/rpc/checkin_confirm', (r) => r.fulfill({ json: refuse ? { error: 'Invalid PIN' } : { ok: true } }))
  await page.goto('/events/bieg-probny/admin/checkin?p=p1')
  await page.getByRole('checkbox', { name: /Potwierdzam odbiór/ }).check()
  await page.getByRole('button', { name: 'Zamelduj' }).click()
  await expect(page.getByRole('alert')).toHaveText('Błąd: Invalid PIN')
  await expect(page.getByRole('alert')).toBeInViewport({ ratio: 1 })
  refuse = false
  await page.getByRole('button', { name: 'Zamelduj' }).click()
  await opensAtTop(page, 'Ola Testowa (#7) zameldowany!')
})
