import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { resultShareText, resultShareUrl, shareLinks, signedUpShareText, signedUpShareUrl, storyImagePath } from '../../src/lib/shareLinks.js'

describe('shareLinks („Pochwal się”)', () => {
  const url = signedUpShareUrl('bieg-leszego')
  const text = signedUpShareText('Bieg Leszego & przyjaciół', '6 grudnia 2026')

  it('the shared address is the event page with ?z=1, nothing about the person', () => {
    assert.equal(url, 'https://www.leszy.run/events/bieg-leszego?z=1')
    assert.equal(text, 'Jestem na liście startowej: Bieg Leszego & przyjaciół (6 grudnia 2026)! Zapisz się też 👉')
    assert.equal(signedUpShareText('X', null), 'Jestem na liście startowej: X! Zapisz się też 👉')
  })

  it('Facebook gets the address only, WhatsApp the text and the address', () => {
    const links = shareLinks({ url, text })
    assert.deepEqual(links.map((l) => l.id), ['facebook', 'whatsapp'])
    assert.equal(new URL(links[0].href).searchParams.get('u'), url)
    assert.equal(new URL(links[1].href).searchParams.get('text'), `${text} ${url}`)
  })

  it('the story image is the event-og variant', () => {
    assert.equal(storyImagePath('bieg-leszego'), '/api/event-og?slug=bieg-leszego&v=story')
  })

  it('a result is shared as the results page on the bib, with a short text', () => {
    assert.equal(resultShareUrl('bieg-leszego', 7), 'https://www.leszy.run/events/bieg-leszego/results?nr=7')
    assert.equal(resultShareText(), 'Zobacz mój wynik 👉')
    const links = shareLinks({ url: resultShareUrl('x', 7), text: resultShareText() })
    assert.equal(new URL(links[1].href).searchParams.get('text'), 'Zobacz mój wynik 👉 https://www.leszy.run/events/x/results?nr=7')
  })
})
