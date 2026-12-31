import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync, chmodSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { statedSignupLink } from '../scripts/lib/regulaminSignupLink.js'

// 42 Bieg Sylwestrowy (maratonypolskie:91888, 2026-12-31) published with
// registration_url null. Its regulamin, https://bslodz.pl/regulamin/, was mined
// for the price and the deadline, and says entries are taken only through the
// form at cronochip.pl/42-bieg-sylwestrowy. That host answers 403 to a script.

const SCRIPT = fileURLToPath(new URL('../scripts/run-enrich-from-regulamin.js', import.meta.url))

const page = (signup) => `<!doctype html><html><head><meta charset="utf-8"><title>Regulamin</title></head><body>
<nav><a href="/zapisy-dzieci">Zapisy dzieci</a></nav>
<h1>Regulamin 42. Biegu Sylwestrowego</h1>
<h2>Cel imprezy</h2><p>Popularyzacja biegania.</p>
<h2>Organizator</h2><p>Regionalna Rada Olimpijska w Łodzi.</p>
<h2>Termin i miejsce</h2><p>Bieg odbędzie się 31 grudnia 2026 w Łodzi.</p>
<h2>Uczestnictwo</h2><p>Startują osoby pełnoletnie.</p>
<h2>Zgłoszenia</h2><p>${signup}</p>
<h2>Opłata startowa</h2><p>77 zł do 16 listopada 2026, potem 130 zł.</p>
<h2>Nagrody</h2><p>Puchary za miejsca 1-3.</p>
<h2>Postanowienia końcowe</h2><p>Wyniki na stronie <a href="https://www.cronochip.pl/wyniki/42">wyniki</a>.</p>
</body></html>`

/** Runs the real script on one row, against a fake Supabase and a fake claude. */
async function mine({ registration_url = null, signupStatus = 403 } = {}) {
  const patches = []
  const server = createServer((req, res) => {
    const base = `http://127.0.0.1:${server.address().port}`
    const json = (body) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(body)) }
    if (req.url === '/regulamin/') {
      res.setHeader('content-type', 'text/html; charset=utf-8')
      const link = `${base}/42-bieg-sylwestrowy`
      return res.end(page(`Zgłoszenia przyjmowane są wyłącznie poprzez formularz zgłoszeniowy na stronie <a href="${link}">${link}</a>.`))
    }
    if (req.url === '/42-bieg-sylwestrowy') { res.statusCode = signupStatus; return res.end('x') }
    if (req.method === 'PATCH') {
      let body = ''
      req.on('data', (c) => { body += c })
      req.on('end', () => { patches.push(JSON.parse(body)); res.statusCode = 204; res.end() })
      return
    }
    if (req.url.startsWith('/rest/v1/scraper_all')) {
      return json([{
        id: 1, source: 'maratonypolskie', source_id: '91888', name: '42 Bieg Sylwestrowy', date: '2026-12-31',
        location: 'Łódź', voivodeship: 'Łódzkie', distances: '10 km', event_types: ['uliczny'],
        price_from: 77, price_to: 130, registration_deadline: '2026-12-27',
        regulamin_url: `${base}/regulamin/`, registration_url, website: null,
      }])
    }
    return json([])
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const bin = mkdtempSync(join(tmpdir(), 'fake-claude-'))
  writeFileSync(join(bin, 'claude'), `#!/bin/sh\necho '{"result":"{\\"distances_km\\":[10]}"}'\n`)
  chmodSync(join(bin, 'claude'), 0o755)
  try {
    const child = spawn(process.execPath, [SCRIPT, '--only', 'maratonypolskie:91888'], {
      env: {
        ...process.env,
        PATH: `${bin}${delimiter}${process.env.PATH}`,
        SUPABASE_URL: `http://127.0.0.1:${server.address().port}`,
        SUPABASE_SERVICE_ROLE_KEY: 'test',
      },
    })
    let out = ''
    child.stdout.on('data', (c) => { out += c })
    child.stderr.on('data', (c) => { out += c })
    await new Promise((r) => child.on('close', r))
    assert.equal(patches.length, 1, out)
    return { patch: patches[0], signup: `http://127.0.0.1:${server.address().port}/42-bieg-sylwestrowy` }
  } finally {
    server.close()
    rmSync(bin, { recursive: true, force: true })
  }
}

test('step 8.1 stores the sign-up link the regulamin states, though its host answers 403', async () => {
  const { patch, signup } = await mine()
  assert.equal(patch.registration_url, signup)
  assert.equal(patch.enriched_at, null, 'the enricher has not read this page yet')
  assert.ok(patch.enriched_regulamin_at)
})

test('step 8.1 drops a sign-up link that answers 404', async () => {
  const { patch } = await mine({ signupStatus: 404 })
  assert.equal('registration_url' in patch, false)
})

test('step 8.1 keeps a registration_url the row already has', async () => {
  const { patch } = await mine({ registration_url: 'https://dostartu.pl/permalink-v1' })
  assert.equal('registration_url' in patch, false)
})

const row = { date: '2027-03-06', regulamin_url: 'https://klub.pl/regulamin.pdf', website: null }
const stated = (text, r = row) => statedSignupLink({ text }, r)

test('a link is taken from the sentence about sign-up, also when a PDF wraps it', () => {
  assert.equal(stated('Zgłoszenia przyjmowane są\nprzez formularz na stronie\nwww.pomiar.pl/bieg-wiosny.'), 'https://www.pomiar.pl/bieg-wiosny')
  assert.equal(stated('Adres strony zapisów:\n\nhttps://pomiar.pl/event/bieg-wiosny\n\nOpłata startowa'), 'https://pomiar.pl/event/bieg-wiosny')
})

test('a link about something else is not a sign-up link', () => {
  assert.equal(stated('Wyniki na stronie https://pomiar.pl/bieg-wiosny'), null)
  assert.equal(stated('Zgłoszenia do 1 marca, a opłatę wnosi się na https://pay.pl/bieg-wiosny'), null)
  assert.equal(stated('Zgłoszenia w biurze zawodów.\n2. Strona biegu: https://pomiar.pl/bieg-wiosny'), null)
  assert.equal(stated('Zgodnie z zapisami regulaminu https://pomiar.pl/bieg-wiosny'), null)
})

test('a home page, a platform list, a document and another year are refused', () => {
  // The Bieg Piastów, Kąty Wrocławskie and Dwumaraton Olęderski regulamins.
  assert.equal(stated('formularz zgłoszeniowy umieszczony na stronie www.bieg-piastow.pl.'), null)
  assert.equal(stated('Elektronicznie przez stronę zapisów: https://ultimasport.pl/zapisy/ ,\nhttps://formularz.ultimasport.pl/'), null)
  assert.equal(stated('Zapisy: https://pomiar.pl/karta.pdf'), null)
  assert.equal(stated('Zapisy: https://pomiar.pl/bieg-wiosny-2025'), null)
  assert.equal(stated('Zapisy: https://klub.pl/regulamin.pdf'), null)
})

test('the organizer\'s own /zapisy is the sign-up page', () => {
  // Grand Prix CITY TRAIL (maratonypolskie:90135).
  const city = { ...row, regulamin_url: 'https://citytrail.pl/strony/stat/id/8/regulamin-bieg-glowny' }
  assert.equal(stated('po rejestracji na stronie internetowej: www.citytrail.pl/zapisy;', city), 'https://www.citytrail.pl/zapisy')
})

test('two different links, or half of one, give nothing', () => {
  assert.equal(stated('Zapisy: https://pomiar.pl/bieg-5 oraz https://pomiar.pl/bieg-10'), null)
  assert.equal(stated('Zapisy: https://pomiar.pl/bieg-\nwiosny'), null)
  assert.equal(stated('Zapisy: https://pomiar.pl/bieg\nwiosny-10km'), null)
})

test('wrong links measured on 236 regulamins on 2026-12-31 are refused', () => {
  // zmierzymyczas:2691, protiming24's list and E0216C47, V Lubliniecki Bieg WOŚP, XXI CYBORG.
  assert.equal(stated('Zgłoszenia przez stronę https://www.zmierzymyczas.pl/zapisy.html'), null)
  assert.equal(stated('Zapisy na stronie https://www.protiming24.pl/startmeta/'), null)
  assert.equal(stated('Zasady rejestracji: https://www.protiming24.pl/startmeta/E0216C47/doc/zasady-rejestracji'), null)
  assert.equal(stated('Zapisy i datki: https://eskarbonka.wosp.org.pl/tusejuteru'), null)
  const cyborg = { ...row, name: 'XXI Śląski Maraton Noworoczny - CYBORG' }
  assert.equal(stated('Zapisy: https://dostartu.pl/xx-jubileuszowy-slaski-maraton-noworoczny-cyborg-v14328', cyborg), null)
  assert.equal(stated('Zapisy: https://dostartu.pl/xxi-slaski-maraton-noworoczny-v15610', cyborg), 'https://dostartu.pl/xxi-slaski-maraton-noworoczny-v15610')
})
