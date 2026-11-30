import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  cleanImageName, imageMarker, markerNames, renderOrganizerMessage,
} from '../../../supabase/functions/_shared/registration/organizerMessageHtml.js'
import { linkParts } from '../../../public/src/lib/linkify.js'

const render = (body, extra = {}) => renderOrganizerMessage({ body, clubName: 'Klub', eventName: 'Bieg', ...extra })
const hrefs = (html) => [...html.matchAll(/<a href="([^"]*)"/g)].map((m) => m[1].replace(/&amp;/g, '&'))

test('escapes markup', () => {
  const { html } = render('<script>alert(1)</script> & "x"')
  assert.match(html, /&lt;script&gt;/)
  assert.match(html, /&amp;/)
  assert.doesNotMatch(html, /<script/)
})

test('paragraphs and line breaks', () => {
  for (const body of ['a\nb\n\n\nc', 'a\r\nb\r\n\r\n\r\nc']) {
    const { html } = render(body)
    assert.equal((html.match(/<p[ >]/g) || []).length, 2)
    assert.match(html, /a<br>b/)
  }
})

test('links', () => {
  const { html } = render('Mapa: https://x.pl/m?a=1&b=2.')
  assert.match(html, /<a href="https:\/\/x\.pl\/m\?a=1&amp;b=2"/)
  assert.match(html, /<\/a>\./)
  assert.doesNotMatch(render('javascript:alert(1)').html, /<a /)
})

test('known marker becomes img', () => {
  const images = [{ name: 'mapa.jpg', url: 'https://s/x.jpg', width: 1200 }]
  const { html, text } = render('Trasa:\n[obraz: mapa.jpg]\nDo zobaczenia', { images })
  assert.match(html, /<img src="https:\/\/s\/x\.jpg"/)
  assert.match(html, /alt="mapa\.jpg"/)
  assert.match(html, /width="560"/)
  assert.ok(text.split('\n').includes('https://s/x.jpg'))
  assert.doesNotMatch(text, /\[obraz:/)
})

test('small image keeps its own width', () => {
  const { html } = render('[obraz: a.png]', { images: [{ name: 'a.png', url: 'https://s/a.png', width: 300 }] })
  assert.match(html, /width="300"/)
})

test('a wide image cannot widen the message past a phone screen (fixed table layout)', () => {
  const { html } = render(imageMarker('a.jpg'), { images: [{ name: 'a.jpg', url: 'https://x/a.jpg', width: 1200 }] })
  assert.match(html, /max-width:600px;table-layout:fixed/)
  assert.match(html, /max-width:100%/)
})

test('unknown marker stays text', () => {
  const { html } = render('[obraz: brak.jpg]')
  assert.match(html, /\[obraz: brak\.jpg\]/)
  assert.doesNotMatch(html, /<img/)
})

test('marker with extra spaces', () => {
  const { html } = render('  [obraz:   mapa.jpg ]  ', { images: [{ name: 'mapa.jpg', url: 'https://s/m.jpg' }] })
  assert.match(html, /<img src="https:\/\/s\/m\.jpg"/)
})

test('template', () => {
  const { html, text } = renderOrganizerMessage({ body: 'x', clubName: 'Klub <A>', eventName: 'Bieg & Co' })
  assert.match(html, /Klub &lt;A&gt;/)
  assert.match(html, /Bieg &amp; Co/)
  assert.match(html, /LESZY\.RUN/)
  assert.ok(text.endsWith('LESZY.RUN'))
})

test('markerNames counts marker lines only', () => {
  assert.deepEqual(markerNames('[obraz: a.jpg]\ntekst [obraz: x.jpg] dalej\n\n  [obraz: b.png]'), ['a.jpg', 'b.png'])
  assert.equal(imageMarker('a.jpg'), '[obraz: a.jpg]')
})

test('cleanImageName', () => {
  assert.equal(cleanImageName('mapa [1].jpg', ['mapa 1.jpg']), 'mapa 1-2.jpg')
  assert.equal(cleanImageName('mapa.jpg', ['mapa.jpg', 'mapa-2.jpg']), 'mapa-3.jpg')
  assert.equal(cleanImageName('', []), 'obraz')
  assert.ok(cleanImageName('a'.repeat(200) + '.jpg', []).length <= 80)
})

test('linkify parity with the page', () => {
  for (const s of ['Zobacz https://a.pl/x.', 'Dwa (https://a.pl/b) i https://c.pl/d?q=1&r=2;', 'brak linków', 'http://x https://']) {
    const expected = linkParts(s).filter((p) => p.href).map((p) => p.href)
    assert.deepEqual(hrefs(render(s).html), expected, s)
  }
})

test('Outlook conditional wraps the card; img carries a scaled height', () => {
  const { html } = render('[obraz: a.png]', { images: [{ name: 'a.png', url: 'https://s/a.png', width: 1200, height: 600 }] })
  assert.ok(html.includes('<!--[if mso]><table role="presentation" width="600" align="center"'))
  assert.ok(html.includes('<!--[if mso]></td></tr></table><![endif]-->'))
  assert.match(html, /width="560" height="280"/)
  assert.match(html, /height:auto/)
})
