import { test } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { useBundledFonts } from '../../src/lib/ogFonts.js'

// The function's own fonts, before anything draws text (as in voucherOg.test.js).
process.env.PANGOCAIRO_BACKEND = 'fc'
useBundledFonts()
const { renderLeszyrunEventOg } = await import('../../scripts/generate-event-og.js')

const SIZE = { link: [1200, 630], story: [1080, 1920] }
const EVENTS = {
  short: { name: 'Nocny Zew Wilka', date: '2027-08-07', location: 'Rybnik', slug: 'nocny-zew-wilka' },
  'the longest of 2026': { name: 'II Sztafeta Mikołajów - Wataha i Przyjaciele', date: '2026-12-06', location: 'Szubin', slug: 'ii-sztafeta-mikolajow-wataha-i-przyjaciele' },
  'a long charity and a short': {
    name: 'Nocny Zew Wilka', date: '2027-08-07', location: 'Rybnik', slug: 'nocny-zew-wilka', charity: 'Fundacja Pomocy Dzieciom z Chorobami Nowotworowymi',
  },
  extreme: {
    name: 'Międzynarodowy Półmaraton Górski Śnieżnik Wołomińskie Źródła Memoriał', date: '2026-10-31', location: 'Czechowice-Dziedzice, Wojewódzki Park',
    slug: 'miedzynarodowy-polmaraton-gorski-snieznik-wolominskie-zrodla-memorial-2026',
  },
}

/** The columns between the top bar and the bottom line that hold ink, as [first, last]. */
async function inkColumns(png, W, H) {
  const { data, info } = await sharp(png).greyscale().raw().toBuffer({ resolveWithObject: true })
  let [first, last] = [W, -1]
  for (let y = 10; y < H - 55; y++) {
    for (let x = 0; x < W; x++) {
      if (data[(y * W + x) * info.channels] < 170) { first = Math.min(first, x); last = Math.max(last, x) }
    }
  }
  return [first, last]
}

for (const [format, [W, H]] of Object.entries(SIZE)) {
  for (const [what, { slug, ...event }] of Object.entries(EVENTS)) {
    test(`„Jestem na liście startowej”, ${format}, ${what} name: nothing reaches the edges`, async () => {
      const png = await renderLeszyrunEventOg(event, { signedUp: true, format, footer: `leszy.run/events/${slug}` })
      const m = await sharp(png).metadata()
      assert.deepEqual([m.format, m.width, m.height], ['png', W, H])
      const [first, last] = await inkColumns(png, W, H)
      assert.ok(first >= 40 && last <= W - 40, `ink from ${first} to ${last} of ${W}`)
    })
  }
}
