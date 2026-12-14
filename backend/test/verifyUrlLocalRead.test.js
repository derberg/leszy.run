// Step 8's verifier, cases from the 2026-12-14 audit of 15 calendar events
// published without full details:
// - Zimowy Bieg Zbója's regulamin is a .docx, which WebFetch cannot read; the
//   verifier answered "uncertain" and the URL was recorded as rejected.
// - Bieg Tatara's regulamin is a Google Doc (an editor shell to any fetcher).
// - Suwałki and Nałęczów got news articles as their registration_url.
// - IX Półmaraton Świebody i Sulecha (2027) got the VIII edition's page.
// - turbacztrail.pl/regulaminy/ lists several races' regulamins.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildVerifyPrompt,
  verifySearchUrls,
  isDocumentUrl,
  pageNamesOtherEdition,
  pageMissesEventYear,
  isRegulaminListing,
  offersRegistration,
} from '../scripts/lib/verify-url.js'
import { googleDocExportUrl } from '../scripts/lib/regulaminDocument.js'

const ZBOJ = { name: 'Zimowy Bieg Zbója', date: '2027-01-10', location: 'Szczyrk' }
const DOCX = 'https://www.biegzboja.pl/files/REGULAMIN%20ZIMOWY%20BIEG%20ZB%C3%93JA%2010.01.27%20(3).docx'
const ZBOJ_TEXT = 'REGULAMIN Zimowy Bieg Zbója 2027\n§1 Organizator\nSzczyrk, 10 stycznia 2027.\n§2 Opłaty: 169 zł, 199 zł, 219 zł.\n' +
  '§3 Trasa biegu prowadzi szlakiem na Skrzyczne i z powrotem do mety pod wyciągiem.\n' +
  '§4 Pomiar czasu elektroniczny, limit 3 godziny, zapisy przez formularz online.\n'

function runner(verdicts) {
  const calls = []
  const run = async prompt => { calls.push(prompt); return { text: JSON.stringify(verdicts), costUsd: 0 } }
  run.calls = calls
  return run
}

test('a document URL is read locally and its text goes into the prompt', async () => {
  const runClaude = runner({ regulamin_url: { verdict: 'match', confidence: 0.9, reasoning: 'ok' } })
  const res = await verifySearchUrls(ZBOJ, { regulamin_url: DOCX }, {
    runClaude,
    readPage: async () => ({ ok: true, kind: 'docx', text: ZBOJ_TEXT }),
  })
  assert.equal(res.kept.regulamin_url, DOCX)
  assert.match(runClaude.calls[0], /169 zł, 199 zł, 219 zł/)
})

test('uncertain on a page nothing could read is "unread", not a rejection', async () => {
  const runClaude = runner({ regulamin_url: { verdict: 'uncertain', confidence: 0.3, reasoning: 'cannot read the docx' } })
  const res = await verifySearchUrls(ZBOJ, { regulamin_url: DOCX }, {
    runClaude,
    readPage: async () => ({ ok: false, error: 'HTTP 403' }),
  })
  assert.deepEqual(res.kept, {})
  assert.deepEqual(res.dropped, [])
  assert.equal(res.unread.length, 1)
  assert.equal(res.unread[0].field, 'regulamin_url')
})

test('uncertain on a page that was read is still a rejection', async () => {
  const runClaude = runner({ regulamin_url: { verdict: 'uncertain', confidence: 0.3, reasoning: 'x' } })
  const res = await verifySearchUrls(ZBOJ, { regulamin_url: DOCX }, {
    runClaude,
    readPage: async () => ({ ok: true, kind: 'docx', text: ZBOJ_TEXT }),
  })
  assert.equal(res.dropped.length, 1)
  assert.deepEqual(res.unread, [])
})

test('document URLs are recognised', () => {
  assert.equal(isDocumentUrl(DOCX), true)
  assert.equal(isDocumentUrl('https://x.pl/regulamin.pdf?v=2'), true)
  assert.equal(isDocumentUrl('https://drive.google.com/file/d/1AbC/view'), true)
  assert.equal(isDocumentUrl('https://docs.google.com/document/d/1AbC/edit'), true)
  assert.equal(isDocumentUrl('https://x.pl/zapisy'), false)
})

test('a Google Doc is fetched through its PDF export', () => {
  assert.equal(
    googleDocExportUrl('https://docs.google.com/document/d/1AbCdEf_-9/edit?usp=sharing'),
    'https://docs.google.com/document/d/1AbCdEf_-9/export?format=pdf',
  )
  assert.equal(googleDocExportUrl('https://docs.google.com/forms/d/e/1FAIpQ/viewform'), null)
  assert.equal(googleDocExportUrl('https://x.pl/regulamin.pdf'), null)
})

const SWIEBODA = { name: 'IX Półmaraton Świebody i Sulecha', date: '2027-03-21', location: 'Sulechów' }

test('another edition named on the page is rejected without the model', async () => {
  const runClaude = runner({})
  const res = await verifySearchUrls(SWIEBODA, { registration_url: 'https://x.pl/zapisy' }, {
    runClaude,
    readPage: async () => ({ ok: true, kind: 'html', text: 'Start Zapisy\nVIII Półmaraton Świebody i Sulecha\nStart 29.03.2026 w Sulechowie. Zapisy online.', html: '<a href="/zapisy">Zapisy</a>' }),
  })
  assert.equal(runClaude.calls.length, 0)
  assert.equal(res.dropped[0].verdict, 'mismatch')
})

test('edition and year rules', () => {
  assert.equal(pageNamesOtherEdition(SWIEBODA, 'VIII Półmaraton Świebody i Sulecha 2026'), true)
  assert.equal(pageNamesOtherEdition(SWIEBODA, 'IX Półmaraton Świebody i Sulecha. Wyniki VIII Półmaratonu Świebody'), false)
  assert.equal(pageNamesOtherEdition(SWIEBODA, 'Półmaraton i Bieg'), false)
  assert.equal(pageMissesEventYear(SWIEBODA, 'Start 29.03.2026'), true)
  assert.equal(pageMissesEventYear(SWIEBODA, 'Start 21.03.2027'), false)
  assert.equal(pageMissesEventYear(SWIEBODA, 'Start 21 marca'), false)
  assert.equal(pageMissesEventYear(ZBOJ, 'Sezon 2026/27'), false)
  assert.equal(pageMissesEventYear(ZBOJ, 'ustawą z dnia 10 maja 2026 r.\n© 2026 biegzboja.pl'), false)
})

test('a list of several races\' regulamins is not a regulamin', () => {
  const list = 'Regulaminy\nRegulamin Turbacz Summer Trail - 3 lipca 2027\nRegulamin Turbacz Winter Trail - 13-14 lutego 2027\n'
  assert.equal(isRegulaminListing(list), true)
  assert.equal(isRegulaminListing(ZBOJ_TEXT + 'Regulamin Zimowy Bieg Zbója Kids\n§3 Nagrody\n'), false)
})

test('a news article offers no sign-up, a page with a form or platform link does', () => {
  const article = '<html><body><h1>Suwalska Dycha</h1><p>Bieg 14 lutego 2027.</p><a href="/sport">Sport</a></body></html>'
  assert.equal(offersRegistration('https://miastosuwalki.pl/artykul/123', article), false)
  assert.equal(offersRegistration('https://miastosuwalki.pl/artykul/123', article.replace('</body>', '<form><input name="imie"><input name="nazwisko"></form></body>')), true)
  assert.equal(offersRegistration('https://miastosuwalki.pl/artykul/123', article.replace('</body>', '<a href="https://dostartu.pl/x-v1">tutaj</a></body>')), true)
  assert.equal(offersRegistration('https://miastosuwalki.pl/artykul/123', article.replace('</body>', '<iframe src="https://forms.office.com/x"></iframe></body>')), true)
  assert.equal(offersRegistration('https://mosir.pl/zapisy', article), true)
})

test('a registration candidate with no sign-up on the page is rejected before the model', async () => {
  const runClaude = runner({})
  const html = '<html><body><h1>Suwalska Dycha 2027</h1><p>Bieg 14 lutego 2027 w Suwałkach.</p></body></html>'
  const res = await verifySearchUrls(
    { name: 'Suwalska Dycha', date: '2027-02-14', location: 'Suwałki' },
    { registration_url: 'https://miastosuwalki.pl/artykul/123' },
    { runClaude, readPage: async () => ({ ok: true, kind: 'html', text: 'Suwalska Dycha 2027. Bieg 14 lutego 2027 w Suwałkach.', html }) },
  )
  assert.equal(runClaude.calls.length, 0)
  assert.equal(res.dropped.length, 1)
})

test('the prompt states the registration and regulamin tests and the year rule', () => {
  const p = buildVerifyPrompt(SWIEBODA, { registration_url: 'https://x.pl/a', regulamin_url: 'https://x.pl/b' })
  assert.match(p, /sign up for THIS edition/)
  assert.match(p, /news article/)
  assert.match(p, /lists several regulamins/)
  assert.match(p, /never "match"/)
})
