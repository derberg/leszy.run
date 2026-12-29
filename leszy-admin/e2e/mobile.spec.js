import { test, expect } from '@playwright/test'
import { mockApi } from './fixtures.js'

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

const card = (page, name) => page.getByRole('article').filter({ hasText: name })
const button = (scope, name) => scope.getByRole('button', { name, exact: true })

test('approve sends one request for a double tap, and undo puts the race back', async ({ page }) => {
  const { calls } = await mockApi(page, { delay: 150 })
  await page.goto('/')
  const bieg = card(page, 'Nocny Bieg Leśny')
  await button(bieg, 'Zatwierdź').dblclick()
  await expect(page.getByRole('status')).toContainText('Zatwierdzono')
  await expect(bieg).toHaveCount(0)
  expect(calls.map(c => c.path)).toEqual(['/calendar-events/p2/approve'])
  await button(page, 'Cofnij').tap()
  await expect(bieg).toHaveCount(1)
  expect(calls.at(-1)).toMatchObject({ path: '/calendar-events/p2/revert', body: { from: 'active', to: 'pending' } })
  await expect(button(bieg, 'Zatwierdź')).toBeEnabled()
})

test('reject and later leave the queue, and a later race can come back', async ({ page }) => {
  const { calls } = await mockApi(page)
  await page.goto('/')
  await button(card(page, 'Nocny Bieg Leśny'), 'Odrzuć').tap()
  await expect(page.getByRole('status')).toContainText('Odrzucono')
  await button(card(page, 'Kaszubska Dycha'), 'Odłóż').tap()
  await expect(card(page, 'Kaszubska Dycha')).toHaveCount(0)
  await page.getByRole('button', { name: /^Odłożone/ }).tap()
  await button(card(page, 'Kaszubska Dycha'), 'Wróć').tap()
  await expect(card(page, 'Kaszubska Dycha')).toHaveCount(0)
  await page.getByRole('button', { name: /^Do przeglądu/ }).tap()
  await expect(button(card(page, 'Kaszubska Dycha'), 'Zatwierdź')).toBeEnabled()
  expect(calls.map(c => c.path)).toEqual(['/calendar-events/p2/reject', '/calendar-events/p3/snooze', '/calendar-events/p3/unsnooze'])
})

test('a failed approve says so and can be repeated', async ({ page }) => {
  const { fail } = await mockApi(page)
  fail.add('/calendar-events/p2/approve')
  await page.goto('/')
  await button(card(page, 'Nocny Bieg Leśny'), 'Zatwierdź').tap()
  await expect(page.getByRole('status')).toContainText('Baza nie odpowiada')
  await expect(button(page, 'Cofnij')).toHaveCount(0)
  await expect(button(card(page, 'Nocny Bieg Leśny'), 'Zatwierdź')).toBeEnabled()
})

test('a tap on a field edits it, and „Brak” locks it empty', async ({ page }) => {
  const { calls, fail } = await mockApi(page)
  await page.goto('/')
  const bieg = card(page, 'Kaszubska Dycha')
  await bieg.getByRole('button', { name: /^Cena od/ }).tap()
  const price = page.getByRole('textbox', { name: 'Cena od' })
  await expect(price).toBeFocused()
  await expect(price).toHaveAttribute('inputmode', 'decimal')
  await price.fill('1.2.3')
  await button(page, 'Zapisz').tap()
  await expect(page.getByRole('alert')).toHaveText('To nie jest liczba')
  expect(calls).toEqual([])
  await price.fill('64,50')
  await button(page, 'Zapisz').tap()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(bieg.getByRole('button', { name: /^Cena od/ })).toContainText('64.5')
  expect(calls.at(-1)).toEqual({ method: 'PATCH', path: '/calendar-events/p3', body: { price_from: 64.5 } })

  await bieg.getByRole('button', { name: 'Edytuj: WWW' }).tap()
  await button(page, 'Brak').tap()
  await expect(bieg.getByRole('button', { name: /^WWW/ })).toContainText('brak')
  expect(calls.at(-1).body).toEqual({ website: null })

  // an error keeps the sheet and the text
  fail.add('/calendar-events/p3')
  await bieg.getByRole('button', { name: 'Kaszubska Dycha', exact: true }).tap()
  await page.getByRole('textbox', { name: 'Nazwa' }).fill('Kaszubska Dycha 2027')
  await button(page, 'Zapisz').tap()
  await expect(page.getByRole('alert')).toHaveText('Baza nie odpowiada')
  await expect(page.getByRole('textbox', { name: 'Nazwa' })).toHaveValue('Kaszubska Dycha 2027')
})

test('turning a tablet during an edit keeps the text and saves nothing', async ({ page }) => {
  const { calls } = await mockApi(page)
  await page.setViewportSize({ width: 820, height: 1180 })
  await page.goto('/')
  await button(page, 'Kaszubska Dycha').tap()
  await page.getByRole('textbox', { name: 'Nazwa' }).fill('Kaszubska pół')
  await page.setViewportSize({ width: 1180, height: 820 })
  await expect(page.getByRole('table')).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'Nazwa' })).toHaveValue('Kaszubska pół')
  await page.setViewportSize({ width: 820, height: 1180 })
  await expect(page.getByRole('textbox', { name: 'Nazwa' })).toHaveValue('Kaszubska pół')
  await button(page, 'Anuluj').tap()

  // the other way: a desktop cell being edited is dropped, not saved
  await page.setViewportSize({ width: 1180, height: 820 })
  await page.getByRole('table').getByText('Kaszubska Dycha').click()
  await page.getByRole('textbox').fill('Kaszubska niedokończona')
  await page.setViewportSize({ width: 820, height: 1180 })
  await expect(card(page, 'Kaszubska Dycha')).toHaveCount(1)
  expect(calls).toEqual([])
})

test('the buttons of the edit sheet stay above the keyboard', async ({ page }) => {
  await mockApi(page)
  await page.goto('/')
  await card(page, 'Ogólnopolski').getByRole('button', { name: 'Edytuj: Zapisy' }).tap()
  await page.setViewportSize({ width: 390, height: 360 })
  await expect(button(page, 'Zapisz')).toBeInViewport({ ratio: 1 })
  await expect(page.getByRole('textbox', { name: 'Zapisy' })).toBeInViewport({ ratio: 1 })
})

test('delete sits behind ⋯ and asks first', async ({ page }) => {
  const { calls } = await mockApi(page)
  await page.goto('/')
  await page.getByRole('button', { name: /^Wszystkie/ }).tap()
  const zawody = page.getByRole('article').filter({ has: button(page, 'Zawody 2') })
  await button(zawody, 'Więcej').tap()
  await button(page, 'Usuń…').tap()
  await button(page, 'Anuluj').tap()
  expect(calls).toEqual([])
  await button(zawody, 'Więcej').tap()
  await button(page, 'Usuń…').tap()
  await button(page, 'Usuń').tap()
  await expect(zawody).toHaveCount(0)
  expect(calls).toEqual([{ method: 'DELETE', path: '/calendar-events/a1', body: null }])
})

test('pages, and an empty page is never shown for an error', async ({ page }) => {
  const { fail } = await mockApi(page)
  fail.add('/calendar-events')
  await page.goto('/')
  await expect(page.getByRole('alert')).toContainText('Nie udało się pobrać danych')
  await expect(page.getByText('Brak wydarzeń do przeglądu!')).toHaveCount(0)
  fail.clear()
  await button(page, 'Spróbuj ponownie').tap()
  await expect(page.getByText('1/2')).toBeVisible()
  await button(page, 'Następna strona').tap()
  await expect(page.getByText('2/2')).toBeVisible()
  await expect(page.getByRole('article')).toHaveCount(8)
  await expect(button(page, 'Następna strona')).toBeDisabled()
  expect(await page.evaluate(() => window.scrollY)).toBe(0)
})

test('duplicates, reports, suggestions and clubs can be settled', async ({ page }) => {
  const { calls } = await mockApi(page, { delay: 100 })
  page.on('dialog', d => d.accept())
  await page.goto('/')
  await page.getByRole('button', { name: /^Duplikaty/ }).tap()
  await button(page, 'Nie duplikat').first().dblclick()
  await expect(button(page, 'Nie duplikat')).toHaveCount(1)
  await page.getByRole('button', { name: /^Zgłoszenia/ }).tap()
  await button(page, 'Odrzuć').last().dblclick()
  await expect(button(page, 'Odrzuć')).toHaveCount(1)
  await button(page, 'Edytuj wydarzenie').tap()
  await button(page, 'Edytuj').tap()
  // a comma typed by hand stays in the field
  const distances = page.getByRole('textbox').nth(2)
  await distances.fill('')
  await distances.pressSequentially('5 km, 10,5 km')
  await expect(distances).toHaveValue('5 km, 10,5 km')
  await button(page, 'Zapisz').dblclick()
  await expect(page.getByText('Brak zgłoszeń do przejrzenia.')).toBeVisible()
  await page.getByRole('button', { name: /^Sugestie/ }).tap()
  await page.getByPlaceholder('Notatka (opcjonalnie)').first().fill('zrobione')
  await button(page, 'Przeczytane').first().dblclick()
  await expect(button(page, 'Przeczytane')).toHaveCount(2)
  await page.getByRole('link', { name: 'Kluby' }).tap()
  await button(page, 'Połącz').first().dblclick()
  await expect(button(page, 'Połącz')).toHaveCount(1)
  expect(calls.map(c => `${c.method} ${c.path}`)).toEqual([
    'POST /calendar-events/dismiss-duplicates',
    'PATCH /calendar-event-reports/r3/reject',
    'PATCH /calendar-events/a0',
    'PATCH /calendar-event-reports/r1/accept',
    'PATCH /calendar-event-reports/r2/accept',
    'PATCH /website-feedback/f1/review',
    'POST /clubs/c1/merge',
  ])
})

test('what a mouse shows on hover opens on tap', async ({ page }) => {
  await mockApi(page)
  await page.goto('/')
  await page.getByRole('button', { name: 'Dystanse: organizator nie podał' }).tap()
  await expect(page.getByText('Strona organizatora nie podaje dystansów.')).toBeVisible()
  await page.getByRole('link', { name: 'Statystyki' }).tap()
  await page.getByText('Nowe konta').first().tap()
  await expect(page.getByRole('tooltip')).toBeVisible()
  await page.getByRole('heading', { name: 'Statystyki' }).tap()
  await expect(page.getByRole('tooltip')).toHaveCount(0)
  // the label of a club tile explains it, the rest of the tile opens the list
  await page.getByText('Członkowie klubów').tap()
  await expect(page.getByRole('tooltip')).toBeVisible()
  await expect(page.locator('#club-details')).toHaveCount(0)
  await page.getByText('1893').tap()
  await expect(page.locator('#club-details')).toContainText('Aleksandra Przykładowa-Wielonazwiskowa')
})

const VIEWS = [
  ['/calendar-events', /^Do przeglądu/], ['/calendar-events', /^Odłożone/], ['/calendar-events', /^Wszystkie/],
  ['/calendar-events', /^Duplikaty/], ['/calendar-events', /^Zgłoszenia/], ['/calendar-events', /^Sugestie/],
  ['/clubs'], ['/stats'],
]

for (const width of [360, 390, 768, 820]) {
  test(`nothing scrolls sideways and no button is out of reach at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 })
    await mockApi(page)
    for (const [path, tab] of VIEWS) {
      await page.goto(path)
      if (tab) await page.getByRole('button', { name: tab }).tap()
      await expect(page.locator('.animate-pulse')).toHaveCount(0)
      const edit = button(page, 'Edytuj wydarzenie').first()
      if (String(tab).includes('Zgłoszenia')) {
        await edit.tap()
        await button(page, 'Edytuj').tap()
      }
      if (path === '/stats') await page.getByText('1893').tap()
      const bad = await page.evaluate(() => {
        const out = []
        const width = document.documentElement.clientWidth
        if (document.documentElement.scrollWidth > width) out.push(`page ${document.documentElement.scrollWidth}`)
        for (const el of document.querySelectorAll('main button, main input, main select, main a, nav a')) {
          const r = el.getBoundingClientRect()
          const inScroller = el.closest('.overflow-x-auto')
          const name = `${el.tagName} ${el.textContent.slice(0, 30)}`
          if (!inScroller && (r.left < 0 || r.right > width + 0.5)) out.push(`outside: ${name}`)
          if (el.tagName === 'BUTTON' && r.height < 35.5) out.push(`${r.height} px high: ${name}`)
          if (/INPUT|SELECT/.test(el.tagName) && parseFloat(getComputedStyle(el).fontSize) < 16) out.push(`small text: ${name}`)
        }
        return out
      })
      expect(bad, `${path} ${tab ?? ''}`).toEqual([])
    }
  })
}
