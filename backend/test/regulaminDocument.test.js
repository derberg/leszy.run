import { test } from 'node:test'
import assert from 'node:assert/strict'
import { raceresultConfigUrl } from '../scripts/lib/regulaminDocument.js'

test('a raceresult content tab is read from its config', () => {
  // Koliba Łomnicka 2027: the regulamin is InfoText in /429910/regulamin/config.
  assert.equal(raceresultConfigUrl('https://my.raceresult.com/429910/regulamin'), 'https://my.raceresult.com/429910/regulamin/config')
  assert.equal(raceresultConfigUrl('https://my.raceresult.com/412049/extcontent/'), 'https://my.raceresult.com/412049/extcontent/config')
  assert.equal(raceresultConfigUrl('https://my.raceresult.com/429910/rejestracja'), null)
  assert.equal(raceresultConfigUrl('https://my.raceresult.com/429910/registration'), null)
  assert.equal(raceresultConfigUrl('https://my.raceresult.com/429910/'), null)
  assert.equal(raceresultConfigUrl('https://example.com/429910/regulamin'), null)
})

import { htmlToText, decodeHtml } from '../scripts/lib/regulaminDocument.js'

test('htmlToText keeps the page text a line per block, without scripts', () => {
  const t = htmlToText('<html><head><style>p{}</style></head><body><nav>Menu</nav><h1>REGULAMIN</h1><h2>CEL IMPREZY</h2><p>Popularyzacja <b>biegania</b>.</p><script>var x=1</script><table><tr><td>5 km</td><td>50 zł</td></tr></table></body></html>')
  assert.equal(t, 'Menu\nREGULAMIN\nCEL IMPREZY\nPopularyzacja biegania.\n5 km 50 zł')
})

test('decodeHtml reads the charset the page declares', () => {
  const latin2 = Buffer.from([0x3c, ...Buffer.from('meta charset="iso-8859-2"><p>Bieg '), 0xb3, 0xb1, 0x6b, 0x61])
  assert.match(decodeHtml(latin2), /Bieg łąka/)
})

import { acquireRegulamin, detectKind, isDocumentAddress } from '../scripts/lib/regulaminDocument.js'

// dostartu's answer for a statute file the organizer never uploaded
// (statute_files/17751_pl.pdf, Zima Małych Mistrzów, 2026-12-17): 200 text/html,
// the JavaScript shell of the site.
const SPA_SHELL = '<!DOCTYPE html><html lang="pl"><head><meta charset="utf-8"><title>DO:ST:AR:TU</title>' +
  '<style>.loading{z-index:34;background-color:rgb(247,249,249);display:grid}</style></head>' +
  '<body><noscript><strong>We are sorry, but the page doesn\'t work properly without JavaScript enabled. ' +
  'Please enable JavaScript in your browser.</strong></noscript><div id="app"><div class="loading"></div></div>' +
  '<script src="/js/app.js"></script></body></html>'

async function withFetch(answer, fn) {
  const real = globalThis.fetch
  globalThis.fetch = async (url) => answer(String(url))
  try { return await fn() } finally { globalThis.fetch = real }
}
const htmlResponse = (body) => new Response(body, { status: 200, headers: { 'content-type': 'text/html' } })

test('an HTML body is a page even at a .pdf address', () => {
  assert.equal(detectKind(Buffer.from(SPA_SHELL), 'text/html', 'https://dostartu.pl/statute_files/17751_pl.pdf'), 'html')
  assert.equal(detectKind(Buffer.from('<!-- served by nginx --><html><body>404</body></html>'), '', 'https://x.pl/r.pdf'), 'html')
  assert.equal(detectKind(Buffer.from('%PDF-1.7 ...'), 'text/html', 'https://x.pl/r.pdf'), 'pdf')
  // A PDF served with no content type and no magic in the first bytes still goes by its name
  assert.equal(detectKind(Buffer.from('\n\n%PDF-1.4'), '', 'https://x.pl/r.pdf'), 'pdf')
})

test('isDocumentAddress reads the path, not the query', () => {
  assert.equal(isDocumentAddress('https://dostartu.pl/statute_files/17751_pl.pdf'), true)
  assert.equal(isDocumentAddress('https://x.pl/Regulamin.DOCX'), true)
  assert.equal(isDocumentAddress('https://x.pl/regulamin/'), false)
  assert.equal(isDocumentAddress('https://x.pl/view?file=r.pdf'), false)
  assert.equal(isDocumentAddress('not a url'), false)
})

test('a .pdf address serving a page with no document is a dead link, not unknown', async () => {
  const doc = await withFetch(() => htmlResponse(SPA_SHELL), () =>
    acquireRegulamin('https://dostartu.pl/statute_files/17751_pl.pdf', { name: 'Zima Małych Mistrzów', date: '2026-12-19' }))
  assert.equal(doc.error, undefined)
  assert.equal(doc.identity.verdict, 'not-regulamin')
  assert.match(doc.identity.reason, /file is missing/)
})

test('an ordinary regulamin page keeps its own verdict', async () => {
  const page = '<!doctype html><html><body><h1>Wiosenny bieg — informacje</h1><p>' + 'Zapraszamy na bieg. '.repeat(40) + '</p></body></html>'
  const doc = await withFetch(() => htmlResponse(page), () =>
    acquireRegulamin('https://x.pl/wiosenny-bieg/', { name: 'Wiosenny bieg', date: '2027-04-01' }))
  assert.notEqual(doc.identity.reason, 'a document address that serves a web page: the file is missing')
})
