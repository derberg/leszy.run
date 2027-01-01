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
  await expect(page.getByRole('alert')).toContainText('Baza nie odpowiada')
  await expect(button(page, 'Cofnij')).toHaveCount(0)
  await expect(button(card(page, 'Nocny Bieg Leśny'), 'Zatwierdź')).toBeEnabled()
  // a repeat that works takes the message away
  fail.clear()
  await button(card(page, 'Nocny Bieg Leśny'), 'Zatwierdź').tap()
  await expect(page.getByRole('status')).toContainText('Zatwierdzono')
  await expect(page.getByRole('alert')).toHaveCount(0)
})

const TWIN = { id: 'a7', name: 'Leśny Bieg Nocny', date: '2027-05-16', location: 'Kielce', source: 'dostartu', registration_url: 'https://zapisy.example.test/7' }

for (const width of [360, 1280]) {
  test(`approving a race that is live already asks first at ${width} px`, async ({ page }) => {
    const { calls, twins } = await mockApi(page)
    twins.set('p2', [TWIN])
    await page.setViewportSize({ width, height: 844 })
    await page.goto('/')
    const row = width < 1024 ? card(page, 'Nocny Bieg Leśny') : page.getByRole('row').filter({ hasText: 'Nocny Bieg Leśny' })
    const ok = button(row, width < 1024 ? 'Zatwierdź' : 'OK')
    const dialog = page.getByRole('dialog')
    await ok.click()
    await expect(dialog).toContainText('Leśny Bieg Nocny')
    for (const name of ['Anuluj', 'Odrzuć', 'Zatwierdź']) {
      const fits = await button(dialog, name).evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth)
      expect(fits, name).toBe(true)
    }
    await button(dialog, 'Anuluj').click()
    await expect(dialog).toHaveCount(0)
    await expect(page.getByRole('status')).toHaveCount(0)
    await page.waitForTimeout(600)
    await ok.click()
    await button(dialog, 'Zatwierdź').click()
    await expect(row).toHaveCount(0)
    expect(calls.map(c => [c.path, c.body])).toEqual([
      ['/calendar-events/p2/approve', null], ['/calendar-events/p2/approve', null], ['/calendar-events/p2/approve', { force: true }],
    ])
  })
}

test('two refused approvals are asked about one after the other', async ({ page }) => {
  const { calls, twins, slow } = await mockApi(page)
  for (const id of ['p2', 'p3']) {
    twins.set(id, [TWIN])
    slow.set(`/calendar-events/${id}/approve`, id === 'p2' ? 1500 : 1000)
  }
  await page.goto('/')
  await button(card(page, 'Nocny Bieg Leśny'), 'Zatwierdź').tap()
  await page.waitForTimeout(600)
  await button(card(page, 'Kaszubska Dycha'), 'Zatwierdź').tap()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('Duplikat? Nocny Bieg Leśny')
  await page.waitForTimeout(800) // the second answer is in
  await expect(dialog).toContainText('Duplikat? Nocny Bieg Leśny')
  await button(dialog, 'Anuluj').click()
  await expect(dialog).toContainText('Duplikat? Kaszubska Dycha')
  await button(dialog, 'Zatwierdź').click()
  await expect(dialog).toHaveCount(0)
  await expect(card(page, 'Kaszubska Dycha')).toHaveCount(0)
  expect(calls.at(-1)).toMatchObject({ path: '/calendar-events/p3/approve', body: { force: true } })
})

test('a duplicate can be rejected from the question', async ({ page }) => {
  const { calls, twins } = await mockApi(page)
  twins.set('p2', [TWIN])
  await page.goto('/')
  await button(card(page, 'Nocny Bieg Leśny'), 'Zatwierdź').tap()
  await button(page.getByRole('dialog'), 'Odrzuć').click()
  await expect(page.getByRole('status')).toContainText('Odrzucono')
  await expect(card(page, 'Nocny Bieg Leśny')).toHaveCount(0)
  expect(calls.map(c => c.path)).toEqual(['/calendar-events/p2/approve', '/calendar-events/p2/reject'])
})

test('overlapping approvals: each failure stays on screen, and its race can be repeated', async ({ page }) => {
  const { fail, slow, calls } = await mockApi(page)
  for (const id of ['p1', 'p2']) {
    fail.add(`/calendar-events/${id}/approve`)
    slow.set(`/calendar-events/${id}/approve`, 2000)
  }
  slow.set('/calendar-events/p3/approve', 2000)
  await page.goto('/')
  for (const name of ['Ogólnopolski', 'Nocny Bieg Leśny', 'Kaszubska Dycha']) {
    await button(card(page, name), 'Zatwierdź').tap()
    await page.waitForTimeout(600) // the taps land at the same place: slower than a double tap
  }
  await expect(page.getByRole('status')).toContainText('Kaszubska Dycha')
  await expect(page.getByRole('alert').filter({ hasText: 'Ogólnopolski' })).toBeVisible()
  await expect(page.getByRole('alert').filter({ hasText: 'Nocny Bieg Leśny' })).toBeVisible()
  await expect(button(card(page, 'Ogólnopolski'), 'Zatwierdź')).toBeEnabled()
  await page.getByRole('alert').filter({ hasText: 'Ogólnopolski' }).getByRole('button', { name: 'Zamknij' }).tap()
  await expect(page.getByRole('alert')).toHaveCount(1)
  fail.clear()
  slow.clear()
  await button(card(page, 'Ogólnopolski'), 'Zatwierdź').tap()
  await expect(card(page, 'Ogólnopolski')).toHaveCount(0)
  expect(calls.filter(c => c.path === '/calendar-events/p1/approve')).toHaveLength(2)
})

test('desktop: a race whose approval failed under another one can be clicked again', async ({ page }) => {
  const { fail, slow, calls } = await mockApi(page)
  fail.add('/calendar-events/p2/approve')
  slow.set('/calendar-events/p2/approve', 400)
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto('/')
  const row = (name) => page.getByRole('row').filter({ hasText: name })
  await button(row('Nocny Bieg Leśny'), 'OK').click()
  await button(row('Kaszubska Dycha'), 'OK').click()
  await expect(row('Kaszubska Dycha')).toHaveCount(0)
  await page.waitForTimeout(600)
  fail.clear()
  await button(row('Nocny Bieg Leśny'), 'OK').click()
  await expect(row('Nocny Bieg Leśny')).toHaveCount(0)
  expect(calls.filter(c => c.path === '/calendar-events/p2/approve')).toHaveLength(2)
})

test('duplicates and suggestions report the first of two overlapping failures too', async ({ page }) => {
  const { fail, slow } = await mockApi(page)
  for (const path of ['/calendar-events/d1', '/calendar-events/d4', '/website-feedback/f1/review', '/website-feedback/f2/review']) {
    fail.add(path)
    slow.set(path, 1500)
  }
  await page.goto('/')
  await page.getByRole('button', { name: /^Duplikaty/ }).tap()
  for (const name of ['Ogólnopolski', 'Jesienny Bieg']) {
    await button(card(page, name), 'Więcej').tap()
    await button(page, 'Usuń…').tap()
    await button(page, 'Usuń').tap()
  }
  await expect(page.getByRole('alert')).toHaveCount(2)
  await button(page, 'Zamknij').first().tap()
  await button(page, 'Zamknij').first().tap()
  await page.getByRole('button', { name: /^Sugestie/ }).tap()
  await button(page, 'Przeczytane').nth(0).tap()
  await button(page, 'Przeczytane').nth(1).tap()
  await expect(page.getByRole('alert')).toHaveCount(2)
})

for (const width of [360, 390, 820, 1280]) {
  test(`two quick taps on a delete never pass its confirmation at ${width} px`, async ({ page }) => {
    const { calls } = await mockApi(page)
    await page.setViewportSize({ width, height: 800 })
    await page.goto('/')
    const twice = async (locator) => {
      await locator.scrollIntoViewIfNeeded()
      const { x, y, width: w, height: h } = await locator.boundingBox()
      for (const at of [0.1, 0.5, 0.9]) {
        await page.touchscreen.tap(x + w * at, y + h / 2)
        await page.touchscreen.tap(x + w * at, y + h / 2)
        await page.waitForTimeout(100)
        expect(calls, `at ${at}`).toEqual([])
        // back to the state before the taps
        for (const back of ['Anuluj', 'Esc']) {
          if (await button(page, back).count()) await button(page, back).first().click()
        }
      }
    }
    await page.getByRole('button', { name: /^Zgłoszenia/ }).click()
    await button(page, 'Edytuj wydarzenie').first().click()
    await twice(button(page, 'Usuń'))
    await button(page, 'Usuń').click()
    await expect(button(page, 'Potwierdź')).toBeVisible()

    await page.getByRole('button', { name: /^Wszystkie/ }).first().click()
    if (width >= 1024) await twice(page.getByRole('row').nth(1).getByTitle('Usuń'))
    else {
      const menu = button(card(page, 'Zawody 2').first(), 'Więcej')
      await menu.click()
      await twice(button(page, 'Usuń…'))
    }
    await page.goto('/')
    await page.getByRole('button', { name: /^Duplikaty/ }).click()
    if (width >= 1024) await twice(button(page, 'Usuń').first())
  })
}

/** Two taps of a finger at the same place, `gap` ms apart, whatever is under the second one. */
async function doubleTap(page, locator, gap, { scroll = true } = {}) {
  if (scroll) await locator.evaluate(el => el.scrollIntoView({ block: 'center' }))
  const { x, y, width, height } = await locator.boundingBox()
  const at = [x + width / 2, y + height / 2]
  await page.touchscreen.tap(...at)
  await page.waitForTimeout(gap)
  await page.touchscreen.tap(...at)
}

for (const gap of [150, 300]) {
  test(`the second tap of a double tap never acts on the row that moved up (${gap} ms)`, async ({ page }) => {
    const { calls } = await mockApi(page, { delay: gap === 150 ? 20 : 120 })
    await page.goto('/')
    await doubleTap(page, button(card(page, 'Bieg Gminny nr 4').first(), 'Zatwierdź'), gap)
    await expect(button(page, 'Bieg Gminny nr 4')).toHaveCount(0)
    await page.waitForTimeout(500)
    await page.getByRole('button', { name: /^Duplikaty/ }).tap()
    await page.waitForTimeout(600)
    await doubleTap(page, button(page, 'Nie duplikat').first(), gap)
    await expect(button(page, 'Nie duplikat')).toHaveCount(1)
    await page.waitForTimeout(500)
    await page.getByRole('button', { name: /^Sugestie/ }).tap()
    await page.waitForTimeout(600)
    await doubleTap(page, button(page, 'Przeczytane').nth(1), gap)
    await expect(button(page, 'Przeczytane')).toHaveCount(2)
    await page.waitForTimeout(500)
    expect(calls.map(c => c.path)).toEqual(['/calendar-events/q0/approve', '/calendar-events/dismiss-duplicates', '/website-feedback/f2/review'])
  })
}

test('the second tap on „Cofnij” does not reach the card under the toast', async ({ page }) => {
  const { calls } = await mockApi(page)
  await page.goto('/')
  await button(card(page, 'Nocny Bieg Leśny'), 'Zatwierdź').tap()
  const undo = button(page, 'Cofnij')
  const { y, height } = await undo.boundingBox()
  // put a card's „Odłóż” exactly under the button of the toast
  await button(card(page, 'Kaszubska Dycha'), 'Odłóż').evaluate((el, to) => {
    const r = el.getBoundingClientRect()
    window.scrollBy(0, r.top + r.height / 2 - to)
  }, y + height / 2)
  await page.waitForTimeout(600)
  await doubleTap(page, undo, 200, { scroll: false })
  await page.waitForTimeout(500)
  expect(calls.map(c => c.path)).toEqual(['/calendar-events/p2/approve', '/calendar-events/p2/revert'])
})

test('a double tap in the delete sheet stays on Kalendarz, and a failure follows the operator', async ({ page }) => {
  const { calls, fail, slow } = await mockApi(page)
  fail.add('/calendar-events/a1')
  slow.set('/calendar-events/a1', 800)
  await page.goto('/')
  await page.getByRole('button', { name: /^Wszystkie/ }).tap()
  await button(card(page, 'Zawody 2').first(), 'Więcej').tap()
  await button(page, 'Usuń…').tap()
  await page.waitForTimeout(600)
  await doubleTap(page, button(page, 'Usuń'), 200)
  await page.waitForTimeout(200)
  await expect(page).toHaveURL(/calendar-events/)
  expect(calls).toHaveLength(1)
  await page.waitForTimeout(300)
  await page.getByRole('link', { name: 'Kluby' }).tap()
  await expect(page.getByRole('heading', { name: 'Kluby', exact: true })).toBeVisible()
  await expect(page.getByRole('alert')).toContainText('Baza nie odpowiada')
  await expect(page.getByRole('alert')).toContainText('Zawody 2')
})

test('two deliberate taps at the same place act on both rows', async ({ page }) => {
  const { calls } = await mockApi(page, { delay: 50 })
  await page.goto('/')
  await doubleTap(page, button(card(page, 'Bieg Gminny nr 4').first(), 'Zatwierdź'), 700)
  await expect(button(page, 'Bieg Gminny nr 5')).toHaveCount(0)
  expect(calls.map(c => c.path)).toEqual(['/calendar-events/q0/approve', '/calendar-events/q1/approve'])
})

test('a swallowed tap neither focuses a field nor follows a link', async ({ page }) => {
  await mockApi(page)
  await page.goto('/')
  for (const [tag, html] of [['input', '<input id="fresh">'], ['a', '<a id="fresh" href="/stats">x</a>']]) {
    // a button that a tap replaces with a field or a link at the same place
    await page.evaluate((fresh) => {
      document.body.insertAdjacentHTML('beforeend', '<div id="spot" style="position:fixed;left:100px;top:300px;z-index:99"><button>zamień</button></div>')
      const spot = document.getElementById('spot')
      spot.firstChild.addEventListener('click', () => {
        spot.innerHTML = fresh
        spot.firstChild.style.cssText = 'display:block;width:120px;height:44px'
      })
      spot.firstChild.style.cssText = 'display:block;width:120px;height:44px'
    }, html)
    await doubleTap(page, button(page, 'zamień'), 150, { scroll: false })
    await page.waitForTimeout(200)
    expect(await page.evaluate(() => document.activeElement.id)).toBe('')
    await expect(page).toHaveURL(/calendar-events/)
    // a tap that comes later is meant
    await page.waitForTimeout(500)
    await page.locator('#fresh').tap()
    if (tag === 'input') {
      expect(await page.evaluate(() => document.activeElement.id)).toBe('fresh')
      await page.evaluate(() => document.getElementById('spot').remove())
      await page.waitForTimeout(600)
    } else await expect(page).toHaveURL(/stats/)
  }
})

test('three taps in a row are one', async ({ page }) => {
  const { calls } = await mockApi(page, { delay: 20 })
  await page.goto('/')
  const approve = button(card(page, 'Bieg Gminny nr 4').first(), 'Zatwierdź')
  await approve.evaluate(el => el.scrollIntoView({ block: 'center' }))
  const { x, y, width, height } = await approve.boundingBox()
  for (let i = 0; i < 4; i++) {
    await page.touchscreen.tap(x + width / 2, y + height / 2)
    await page.waitForTimeout(250)
  }
  expect(calls.map(c => c.path)).toEqual(['/calendar-events/q0/approve'])
})

test('a failed report save is shown on the report itself', async ({ page }) => {
  const { fail } = await mockApi(page)
  fail.add('/calendar-event-reports/r3/reject')
  await page.goto('/')
  await page.getByRole('button', { name: /^Zgłoszenia/ }).tap()
  await button(page, 'Odrzuć').last().tap()
  await expect(page.getByRole('alert')).toContainText('Baza nie odpowiada')
  await expect(page.getByRole('alert')).toBeInViewport({ ratio: 1 })
})

test('a half-cleared date is not saved, and decimal distances survive', async ({ page }) => {
  const { calls } = await mockApi(page)
  await page.goto('/')
  await card(page, 'Kaszubska Dycha').getByRole('button', { name: /^Data/ }).tap()
  await page.keyboard.press('Backspace')
  await button(page, 'Zapisz').tap()
  await expect(page.getByRole('alert')).toHaveText('Niepełna data')
  await button(page, 'Anuluj').tap()
  const distances = card(page, 'Ogólnopolski').getByRole('button', { name: /^Dystanse/ })
  await distances.tap()
  await button(page, 'Zapisz').tap()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(calls).toEqual([])
  await distances.tap()
  await page.getByRole('textbox', { name: 'Dystanse' }).fill('21,0975 km,10 km, 5,5 km')
  await button(page, 'Zapisz').tap()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(calls.at(-1).body).toEqual({ distances: ['21,0975 km', '10 km', '5,5 km'] })
})

test('„Zapisz” on distances from the previous edition confirms them, with nothing changed', async ({ page }) => {
  const { calls } = await mockApi(page)
  await page.goto('/')
  const confirmCopied = async (name, id) => {
    const bieg = card(page, name)
    await expect(bieg.getByText('z poprzedniej edycji')).toBeVisible()
    await bieg.getByRole('button', { name: /^Dystanse/ }).tap()
    await button(page, 'Zapisz').tap()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    expect(calls).toEqual([{ method: 'PATCH', path: `/calendar-events/${id}`, body: { distances: ['10 km'] } }])
    await expect(bieg.getByText('z poprzedniej edycji')).toHaveCount(0)
    calls.length = 0
  }
  await confirmCopied('Kaszubska Dycha', 'p3')
  await page.getByRole('button', { name: /^Duplikaty/ }).tap()
  await confirmCopied('Jesienny Bieg', 'd4')
})

for (const leave of ['Enter', 'blur']) {
  test(`desktop: a list cell left unchanged closes and sends nothing, unless it confirms a copy (${leave})`, async ({ page }) => {
    const { calls } = await mockApi(page)
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto('/')
    const input = page.locator('main input')
    const leaveCell = async (scope, text) => {
      await scope.getByText(text, { exact: true }).first().click()
      await expect(input).toBeFocused()
      if (leave === 'Enter') await input.press('Enter')
      else await page.getByRole('heading', { name: 'Wydarzenia w kalendarzu' }).click()
      await expect(input).toHaveCount(0)
      await page.waitForTimeout(100)
    }
    const row = (name) => page.getByRole('row').filter({ hasText: name }).first()
    await leaveCell(row('Bieg Gminny nr 4'), 'uliczny')
    await leaveCell(row('Bieg Gminny nr 4'), '10 km')
    await leaveCell(row('Kaszubska Dycha'), 'uliczny') // the marker is about distances only
    expect(calls).toEqual([])
    await leaveCell(row('Kaszubska Dycha'), '10 km')
    expect(calls[0]).toEqual({ method: 'PATCH', path: '/calendar-events/p3', body: { distances: ['10 km'] } })
    await expect(row('Kaszubska Dycha').getByText('z poprzedniej edycji')).toHaveCount(0)
    calls.length = 0

    await page.getByRole('button', { name: /^Duplikaty/ }).click()
    const entry = (name) => page.locator('main div.px-3.py-3').filter({ has: page.getByText(name, { exact: true }) })
    await leaveCell(entry('Bieg Jesienny'), 'uliczny')
    await leaveCell(entry('Bieg Jesienny'), '10 km')
    await leaveCell(entry('Jesienny Bieg'), 'uliczny')
    expect(calls).toEqual([])
    await leaveCell(entry('Jesienny Bieg'), '10 km')
    expect(calls[0]).toEqual({ method: 'PATCH', path: '/calendar-events/d4', body: { distances: ['10 km'] } })
    await expect(entry('Jesienny Bieg').getByText('z poprzedniej edycji')).toHaveCount(0)
    expect(errors).toEqual([])
  })
}

for (const width of [390, 1280]) {
  test(`a half-cleared date in the report form is not saved at ${width} px`, async ({ page }) => {
    const { calls } = await mockApi(page)
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/')
    await page.getByRole('button', { name: /^Zgłoszenia/ }).click()
    await button(page, 'Edytuj wydarzenie').first().click()
    await button(page, 'Edytuj').click()
    const date = page.locator('input[type=date]')
    await date.focus()
    await page.keyboard.press('Backspace')
    await button(page, 'Zapisz').click()
    await expect(page.getByRole('alert')).toHaveText('Niepełna data')
    expect(calls).toEqual([])
    await date.fill('2027-05-23')
    await button(page, 'Zapisz').click()
    await expect(button(page, 'Edytuj wydarzenie')).toHaveCount(1)
    expect(calls[0]).toEqual({ method: 'PATCH', path: '/calendar-events/a0', body: { date: '2027-05-23' } })
  })
}

test('a failed refresh leaves an open form and a typed note alone', async ({ page }) => {
  const { fail } = await mockApi(page)
  await page.goto('/')
  await page.getByRole('button', { name: /^Zgłoszenia/ }).tap()
  await button(page, 'Edytuj wydarzenie').first().tap()
  await button(page, 'Edytuj').tap()
  await page.getByRole('textbox').first().fill('Nowa nazwa w połowie')
  fail.add('/calendar-event-reports')
  await button(page, 'Odrzuć').last().tap()
  await page.waitForTimeout(2000) // the refetch and its one retry
  await expect(page.getByRole('textbox').first()).toHaveValue('Nowa nazwa w połowie')

  await page.getByRole('button', { name: /^Sugestie/ }).tap()
  const note = page.getByPlaceholder('Notatka (opcjonalnie)').nth(1)
  await note.fill('notatka w połowie')
  fail.add('/website-feedback')
  await button(page, 'Przeczytane').first().tap()
  await page.waitForTimeout(2000)
  await expect(note).toHaveValue('notatka w połowie')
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

for (const width of [390, 1180]) {
  test(`a tap opens a hint and a second one closes it at ${width} px`, async ({ page }) => {
    await mockApi(page)
    await page.setViewportSize({ width, height: 820 })
    await page.goto('/stats')
    const tip = page.getByRole('tooltip')
    for (const label of [page.getByText('Nowe konta').first(), page.getByText('Członkowie klubów')]) {
      await label.tap()
      await expect(tip).toBeVisible()
      await page.waitForTimeout(600)
      await label.tap()
      await page.waitForTimeout(100)
      await expect(tip).toHaveCount(0)
      await page.waitForTimeout(600)
    }
    await expect(page.locator('#club-details')).toHaveCount(0)
    // from one hint straight to another
    await page.getByText('Nowe konta').first().tap()
    await page.getByText('Członkowie klubów').tap()
    await expect(tip).toHaveCount(1)
    await page.getByText('1893').tap()
    await expect(tip).toHaveCount(0)
    await expect(page.locator('#club-details')).toBeVisible()
  })
}

test('desktop: a mouse click on the label of the club tile opens the list, with the hint', async ({ page }) => {
  await mockApi(page)
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto('/stats')
  await page.getByText('Członkowie klubów').click()
  await expect(page.locator('#club-details')).toBeVisible()
  await expect(page.getByRole('tooltip')).toBeVisible()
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
