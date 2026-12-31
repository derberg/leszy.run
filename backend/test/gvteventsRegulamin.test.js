import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { gvteventsSlug, resolveGvteventsRegulamin } from '../scripts/lib/gvtevents-regulamin.js'

const realFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = realFetch })

const SLUG = '27-toyota-eko-po-maraton-wa-brzych'
const PAGE = `https://gvtevents.pl/event/${SLUG}`
const ROW = {
  name: '27. Toyota EKO Półmaraton Wałbrzych', date: '2027-09-05',
  registration_url: PAGE,
}

// Shortened from the rules gvtevents served on 2026-12-31.
const RULES = `Regulamin XXVII Toyota Eko
Półmaraton Wałbrzych 2027

I. Cel imprezy
Popularyzacja biegania jako najprostszej formy aktywności ruchowej
II. Organizator
Prezydent Miasta Wałbrzycha, Fundacja The Sport
Biuro zawodów: Stara Kopalnia, ul. Piotra Wysockiego 29, 58-304 Wałbrzych
III. Termin
5 września 2027 roku (niedziela). Start Półmaratonu o godz. 10:00.
IV. Dystans i trasa
Dystans: 21,0975 km. Trasa biegnie ulicami Wałbrzycha. Limit czasu wynosi 3:45h.
V. Uczestnictwo
Zgłoszenia przyjmowane są przez stronę zapisów. Opłata startowa zależy od terminu wpłaty.
VI. Klasyfikacje i nagrody
Klasyfikacja generalna kobiet i mężczyzn, kategorie wiekowe.`

const EVENT = { id: SLUG, title: '27. TOYOTA EKO PÓŁMARATON WAŁBRZYCH', status: 'published', dateStart: '2027-09-05', rules: RULES }
// The organizer's archived draft, listed before the real event.
const COPY = { ...EVENT, id: `${SLUG}-kopia-mxsxoxw4`, status: 'archived', rules: 'Regulamin do uzupełnienia.' }

function stub(events, { ok = true } = {}) {
  const calls = []
  globalThis.fetch = async (url) => {
    calls.push(String(url))
    return { ok, json: async () => ({ ok: true, data: { events } }) }
  }
  return calls
}

test('the slug comes from a gvtevents event page, in either URL field', () => {
  assert.equal(gvteventsSlug(ROW), SLUG)
  assert.equal(gvteventsSlug({ website: `https://www.gvtevents.pl/event/${SLUG}/?x=1#regulamin` }), SLUG)
  assert.equal(gvteventsSlug({ registration_url: 'https://gvtevents.pl/events' }), null)
  assert.equal(gvteventsSlug({ registration_url: `https://notgvtevents.pl/event/${SLUG}` }), null)
  assert.equal(gvteventsSlug({}), null)
})

test('27. Toyota EKO Półmaraton Wałbrzych: the event page is the regulamin', async () => {
  const calls = stub([COPY, EVENT])
  assert.equal(await resolveGvteventsRegulamin(ROW), PAGE)
  assert.deepEqual(calls, ['https://gvtevents.pl/api/index.php?route=app/state'])
})

test('the placeholder is not a regulamin', async () => {
  stub([{ ...EVENT, rules: 'Regulamin do uzupełnienia.' }])
  assert.equal(await resolveGvteventsRegulamin(ROW), null)
})

test('the id must equal the slug, a copy of the event does not count', async () => {
  stub([{ ...EVENT, id: COPY.id }])
  assert.equal(await resolveGvteventsRegulamin(ROW), null)
})

test('an event gvtevents does not show publicly is left to the search', async () => {
  stub([{ ...EVENT, status: 'archived' }])
  assert.equal(await resolveGvteventsRegulamin(ROW), null)
})

test('rules still holding last year\'s date are dropped', async () => {
  stub([{ ...EVENT, rules: RULES.replaceAll('2027', '2026') }])
  assert.equal(await resolveGvteventsRegulamin(ROW), null)
})

test('rules of another race are dropped', async () => {
  stub([EVENT])
  assert.equal(await resolveGvteventsRegulamin({ ...ROW, name: 'Świebodzicki Bieg Muflona' }), null)
})

test('a row on another platform, or with no date, costs no request', async () => {
  const calls = stub([EVENT])
  assert.equal(await resolveGvteventsRegulamin({ ...ROW, registration_url: 'https://dostartu.pl/x-v1' }), null)
  assert.equal(await resolveGvteventsRegulamin({ ...ROW, date: null }), null)
  assert.deepEqual(calls, [])
})

test('a failing API leaves the field to the search', async () => {
  stub([], { ok: false })
  assert.equal(await resolveGvteventsRegulamin(ROW), null)
  globalThis.fetch = async () => { throw new Error('down') }
  assert.equal(await resolveGvteventsRegulamin(ROW), null)
})

// main() talks to Supabase, so this guards the script's text.
test('run-enrich-search asks gvtevents before paying for a web search', () => {
  const src = readFileSync(fileURLToPath(new URL('../scripts/run-enrich-search.js', import.meta.url)), 'utf8')
  const call = src.indexOf('await resolveGvteventsRegulamin(row)')
  assert.ok(call > 0)
  assert.ok(call < src.indexOf('callClaude(prompt)', src.indexOf('async function main')))
})
