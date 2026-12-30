import crypto from 'node:crypto'
import { test, expect } from './fixtures.js'
import { admin, resetThrottle, sessionFor } from '../helpers/stack.js'
import { POLICY_VERSION } from '../../../public/src/lib/policyVersion.js'

// CL-1…CL-3: what the public app files in consent_log. The server side is tests/registration/consent-log.test.js.

test.beforeEach(async () => { await resetThrottle() })

/** A new person signed in in a browser context of their own, before their first-login screen. */
async function newPerson(browser) {
  const tag = crypto.randomBytes(5).toString('hex')
  const session = await sessionFor(`logzgody-${tag}@test.local`)
  const context = await browser.newContext({ viewport: { width: 390, height: 900 } })
  await context.addCookies([{ name: 'leszy_session', value: session.token, domain: 'localhost', path: '/', httpOnly: true, secure: false, sameSite: 'Lax' }])
  return { tag, ...session, context, page: await context.newPage() }
}

/** What the log holds for the person: ['terms/accepted/<version>', …]. */
async function log({ profileId }) {
  const { data, error } = await admin().from('consent_log').select('kind, decision, policy_version').eq('user_id', profileId).order('created_at')
  if (error) throw error
  return data.map((r) => `${r.kind}/${r.decision}/${r.policy_version}`)
}

async function finishFirstLogin({ page, tag }) {
  await page.goto('/onboarding')
  await page.getByLabel('nazwa użytkownika', { exact: true }).fill(`log_${tag}`)
  await page.getByRole('checkbox', { name: /Akceptuję Regulamin/ }).check()
  await page.getByRole('button', { name: 'Zapisz i przejdź dalej' }).click()
  await expect(page).toHaveURL(/\/profil/)
}

test('CL-1 finishing the first-login screen files the regulamin acceptance; a cookie choice files that choice', async ({ browser }) => {
  const person = await newPerson(browser)
  const { page } = person
  await finishFirstLogin(person)
  await expect.poll(() => log(person)).toEqual([`terms/accepted/${POLICY_VERSION}`])

  const cookies = [`terms/accepted/${POLICY_VERSION}`]
  for (const [button, decision] of [['Odrzuć', 'rejected'], ['Akceptuję', 'accepted']]) {
    await page.evaluate(() => localStorage.removeItem('leszy-cookie-consent'))
    await page.reload()
    await page.getByRole('button', { name: button, exact: true }).click()
    cookies.push(`cookies/${decision}/${POLICY_VERSION}`)
    await expect.poll(() => log(person)).toEqual(cookies)
  }
  await person.context.close()
})

test('CL-2 the log fails or gets no answer: the account is created and the person goes on', async ({ browser }) => {
  for (const how of ['500', 'no answer']) {
    const person = await newPerson(browser)
    let asked = 0
    await person.page.route('**/edge/log-consent', (route) => {
      asked += 1
      if (how === '500') return route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"x"}' })
    })
    await finishFirstLogin(person)
    await expect(person.page.getByTestId('profil-page')).toBeVisible()
    await expect.poll(() => asked).toBe(how === '500' ? 2 : 1)
    expect(await log(person)).toEqual([])
    await person.context.close()
  }
})

test('CL-3 a cookie choice by a visitor who is not logged in is not sent again', async ({ page }) => {
  const statuses = []
  page.on('response', (r) => { if (r.url().endsWith('/edge/log-consent')) statuses.push(r.status()) })
  await page.goto('/')
  await page.getByRole('button', { name: 'Odrzuć', exact: true }).click()
  await expect.poll(() => statuses).toEqual([401])
  await page.waitForLoadState('networkidle')
  expect(statuses).toEqual([401])
})
