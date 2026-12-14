// Rendered-page verification for JavaScript single-page apps (2026-12-14,
// portal.zmierzymyczas.pl): the server answers every address with the same
// shell, so step 8 and check-rendered-url.js judge what a headless browser
// renders. No browser runs here: renderPage is stubbed.
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { controlUrl, looksNotFound, differsFromControl } from '../scripts/lib/renderedPage.js'
import { verifySearchUrls, isAppShell, resetRenderBudget, RENDER_CAP } from '../scripts/lib/verify-url.js'
import { judgeRendered, parseArgs } from '../scripts/check-rendered-url.js'

const URL_REAL = 'https://portal.zmierzymyczas.pl/events/xxiv-maraton-komandosa'
const EVENT = { name: 'XXIV Maraton Komandosa', date: '2027-11-27', location: 'Lubliniec' }
const SHELL = '<!doctype html><html><head><title>ZmierzymyCzas</title><script type="module" src="/assets/index-abc.js"></script></head><body><div id="root"></div></body></html>'
const BODY = 'XXIV Maraton Komandosa 2027. Lubliniec, 27 listopada 2027. Zapisz się na bieg. ' +
  'Dystans maratonu w mundurze z plecakiem, limit czasu 7 godzin, pomiar czasu elektroniczny, opłata startowa 200 zł. '
const REAL = { finalUrl: URL_REAL, status: 200, title: 'XXIV Maraton Komandosa - Lubliniec | ZmierzymyCzas', h1: ['XXIV Maraton Komandosa'], text: BODY.repeat(3), html: `<html><body><div id="root"><h1>XXIV Maraton Komandosa</h1><p>${BODY}</p><button>Zapisz się</button></div></body></html>` }
const MISSING = { finalUrl: 'x', status: 200, title: 'ZmierzymyCzas - zapisy na zawody', h1: ['Wydarzenie nie zostało znalezione'], text: 'Wydarzenie nie zostało znalezione. Wróć do listy wydarzeń.', html: '<html></html>' }

function runner(verdicts) {
  const calls = []
  const run = async prompt => { calls.push(prompt); return { text: JSON.stringify(verdicts), costUsd: 0 } }
  run.calls = calls
  return run
}
const shellRead = async () => ({ ok: false, kind: 'html', text: '', html: SHELL })

beforeEach(() => { resetRenderBudget(); delete process.env.RENDERED_VERIFY })

test('controlUrl replaces the last path segment and drops the query', () => {
  const c = controlUrl(`${URL_REAL}?a=1`)
  assert.match(c, /^https:\/\/portal\.zmierzymyczas\.pl\/events\/nieistniejace-wydarzenie-[a-z0-9]+$/)
  assert.match(controlUrl('https://x.pl/events/slug/'), /^https:\/\/x\.pl\/events\/nieistniejace-wydarzenie-[a-z0-9]+\/$/)
})

test('a not-found render is recognised, a real one is not', () => {
  assert.equal(looksNotFound(MISSING), true)
  assert.equal(looksNotFound(REAL), false)
  assert.equal(looksNotFound({ error: 'x' }), false)
})

test('the real page differs from the made-up control; the same shell does not', () => {
  assert.equal(differsFromControl(REAL, MISSING), true)
  assert.equal(differsFromControl(REAL, REAL), false)
  assert.equal(differsFromControl(REAL, { error: 'timeout' }), false)
})

test('isAppShell: an empty mount with a script, not a page with content', () => {
  assert.equal(isAppShell(SHELL), true)
  assert.equal(isAppShell(`<html><body><main>${BODY.repeat(5)}</main><script src="/a.js"></script></body></html>`), false)
  assert.equal(isAppShell(''), false)
})

test('judgeRendered verifies name words, year and control', () => {
  const v = judgeRendered(REAL, { name: EVENT.name, date: EVENT.date, control: MISSING })
  assert.equal(v.verified, true, v.reasons.join('; '))
  assert.deepEqual(v.missingWords, [])
  const bad = judgeRendered(MISSING, { name: EVENT.name, date: EVENT.date, control: MISSING })
  assert.equal(bad.verified, false)
  assert.equal(bad.notFound, true)
  const wrongYear = judgeRendered({ ...REAL, text: REAL.text.replaceAll('2027', '2026') }, { name: EVENT.name, date: EVENT.date })
  assert.equal(wrongYear.verified, false)
  assert.equal(judgeRendered({ error: 'boom' }, {}).verified, false)
})

test('parseArgs reads the URL and the flags', () => {
  assert.deepEqual(parseArgs([URL_REAL, '--name', 'A B', '--date', '2027-01-01', '--control']),
    { url: URL_REAL, name: 'A B', date: '2027-01-01', control: true })
})

test('step 8 renders an app shell and gives the model the rendered text', async () => {
  const runClaude = runner({ registration_url: { verdict: 'match', confidence: 0.9, reasoning: 'ok' } })
  const rendered = []
  const res = await verifySearchUrls(EVENT, { registration_url: URL_REAL }, {
    runClaude, readPage: shellRead, renderPage: async (u) => { rendered.push(u); return REAL },
  })
  assert.deepEqual(rendered, [URL_REAL])
  assert.equal(res.kept.registration_url, URL_REAL)
  assert.match(runClaude.calls[0], /H1: XXIV Maraton Komandosa/)
  assert.match(runClaude.calls[0], /read for you/)
})

test('step 8 rejects a page that renders as not found, without the model', async () => {
  const runClaude = runner({})
  const res = await verifySearchUrls(EVENT, { registration_url: URL_REAL }, {
    runClaude, readPage: shellRead, renderPage: async () => MISSING,
  })
  assert.equal(runClaude.calls.length, 0)
  assert.equal(res.dropped[0].verdict, 'mismatch')
  assert.match(res.dropped[0].reasoning, /not found/)
})

test('a failed render leaves the candidate unread, as before', async () => {
  const runClaude = runner({ registration_url: { verdict: 'uncertain', confidence: 0.3, reasoning: 'shell' } })
  const res = await verifySearchUrls(EVENT, { registration_url: URL_REAL }, {
    runClaude, readPage: shellRead, renderPage: async () => ({ error: 'Executable doesn\'t exist' }),
  })
  assert.equal(res.unread.length, 1)
  assert.equal(Object.keys(res.kept).length, 0)
})

test('RENDERED_VERIFY=off and the per-run cap stop rendering', async () => {
  let n = 0
  const renderPage = async () => { n++; return REAL }
  const runClaude = runner({ registration_url: { verdict: 'uncertain', confidence: 0.3, reasoning: 'shell' } })
  process.env.RENDERED_VERIFY = 'off'
  await verifySearchUrls(EVENT, { registration_url: URL_REAL }, { runClaude, readPage: shellRead, renderPage })
  assert.equal(n, 0)
  delete process.env.RENDERED_VERIFY
  for (let i = 0; i < RENDER_CAP + 3; i++) {
    await verifySearchUrls(EVENT, { registration_url: URL_REAL }, { runClaude: runner({ registration_url: { verdict: 'match', confidence: 1, reasoning: 'x' } }), readPage: shellRead, renderPage })
  }
  assert.equal(n, RENDER_CAP)
})

test('a document or a readable page is never rendered', async () => {
  let n = 0
  const renderPage = async () => { n++; return REAL }
  const runClaude = runner({ regulamin_url: { verdict: 'match', confidence: 1, reasoning: 'x' }, registration_url: { verdict: 'match', confidence: 1, reasoning: 'x' } })
  await verifySearchUrls(EVENT, { regulamin_url: 'https://x.pl/regulamin.pdf' }, { runClaude, readPage: async () => ({ ok: false, error: 'pdf failed' }), renderPage })
  await verifySearchUrls(EVENT, { registration_url: 'https://x.pl/zapisy' }, {
    runClaude, readPage: async () => ({ ok: true, kind: 'html', text: BODY.repeat(3), html: `<html><body><form><input name=a><input name=b></form><p>${BODY.repeat(3)}</p></body></html>` }), renderPage,
  })
  assert.equal(n, 0)
})

test('with readPage injected and no renderPage, nothing is rendered', async () => {
  const runClaude = runner({ registration_url: { verdict: 'uncertain', confidence: 0.3, reasoning: 'shell' } })
  const res = await verifySearchUrls(EVENT, { registration_url: URL_REAL }, { runClaude, readPage: shellRead })
  assert.equal(res.unread.length, 1)
})

test('a render answering an HTTP error stays unread', async () => {
  const runClaude = runner({ registration_url: { verdict: 'uncertain', confidence: 0.3, reasoning: 'x' } })
  const res = await verifySearchUrls(EVENT, { registration_url: URL_REAL }, {
    runClaude, readPage: shellRead, renderPage: async () => ({ ...REAL, status: 404 }),
  })
  assert.equal(res.unread.length, 1)
  assert.doesNotMatch(runClaude.calls[0], /read for you/)
})
