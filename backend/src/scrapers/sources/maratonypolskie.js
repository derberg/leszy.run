import * as cheerio from 'cheerio'

const BASE_URL = 'https://maratonypolskie.pl'
const SEARCH_URL = `${BASE_URL}/mp_index.php?dzial=3&action=1&grp=13&trgr=1&bieganie&wyswietl=Tekstowo&region=Polska`

const MONTHS_PL = [
  'styczen', 'luty', 'marzec', 'kwiecien', 'maj', 'czerwiec',
  'lipiec', 'sierpien', 'wrzesien', 'pazdziernik', 'listopad', 'grudzien'
]

const MAX_RETRIES = 3

// Event names to skip (substring match, case-insensitive, whitespace-insensitive —
// the site renders both "ITMBWieczorem" and "Itmb Wieczorem").
// "WtorkiBiegowe" = "Wtorki Biegowe - Maraton na Raty", a recurring weekly training
// run series (one entry per Tuesday) — repeatedly rejected spam, also blocked at
// merge level.
const IGNORED_NAMES = ['ITMBWieczorem', 'WtorkiBiegowe']

// Discipline icons (the cell before the date) of rows that are not running.
// ik_19.gif is the icon the detail page labels "Biegi narciarskie": the running
// search lists cross-country ski races too, and their names often carry no ski
// word (XI Memoriał Stanisława Michonia, code 91455, the 15 km of Bieg Piastów).
const NON_RUNNING_ICONS = new Set(['ik_19.gif'])

// Discipline icons that name a type, as the detail page labels them:
// ik_63 "Biegi przełajowe", ik_61 "Biegi górskie", ik_70 "Ultra". ik_01 is the
// plain running icon, used on road 5 km and forest cross runs alike, so it gives
// no type; neither do ik_62 (Wings for Life) and ik_103 (rogaining). Checked on
// the January–May 2027 listing, 2026-12-22.
const ICON_TYPES = {
  'ik_61.gif': ['trail'],
  'ik_63.gif': ['trail'],
  'ik_70.gif': ['ultra'],
}

function disciplineIcon($, cell) {
  const src = $(cell).find('img').attr('src') || ''
  return src.split('/').pop()
}

function parseSearchResults(html, today) {
  const $ = cheerio.load(html)
  const events = []
  const seen = new Set()

  const allCells = $('td')
  let inSearchResults = false

  for (let i = 0; i < allCells.length; i++) {
    const cellText = $(allCells[i]).text().trim()

    if (cellText.includes('wyszukane')) {
      inSearchResults = true
      while (i < allCells.length) {
        if ($(allCells[i]).text().trim() === 'NAZWA') { i++; break }
        i++
      }
      continue
    }

    if (!inSearchResults) continue

    const dateMatch = cellText.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})/)
    if (!dateMatch) continue

    const date = `${dateMatch[3]}-${dateMatch[2].padStart(2, '0')}-${dateMatch[1].padStart(2, '0')}`
    if (date < today) continue
    const icon = i > 0 ? disciplineIcon($, allCells[i - 1]) : ''
    if (NON_RUNNING_ICONS.has(icon)) continue

    i++
    if (i >= allCells.length) break
    // City cell structure: "Spała<p align="right">21.097 km, 5 km</p>" — distances live in
    // a nested <p>, so extract it separately instead of regexing the concatenated text
    // (the old regex only peeled off the last distance, leaving "Spała21.097 km," as location).
    const cityCell = $(allCells[i])
    const distP = cityCell.find('p')
    let location, distance
    if (distP.length) {
      distance = distP.text().trim()
      distP.remove()
      location = cityCell.text().trim()
    } else {
      const cityText = cityCell.text().trim()
      const cityDistMatch = cityText.match(/^(.+?)(\d+[\.,]?\d*\s*km\.?)$/i)
      location = cityDistMatch ? cityDistMatch[1].trim() : cityText
      distance = cityDistMatch ? cityDistMatch[2].trim() : ''
    }

    i++
    if (i >= allCells.length) break
    // Name cell can contain a <br> subtitle ("V RUNda Żubra<br>Biegi i Nordic Walking") —
    // join with a space so words don't glue together ("ŻubraBiegi").
    const nameCell = $(allCells[i])
    nameCell.find('br').replaceWith(' ')
    const nameLink = nameCell.find('a').first()
    const name = (nameLink.text().trim() || nameCell.text().trim()).replace(/\s+/g, ' ')

    if (!name || name.length < 3) continue

    if (IGNORED_NAMES.some(ignored => name.toLowerCase().replace(/\s+/g, '').includes(ignored.toLowerCase()))) continue

    const key = `${name}-${date}`
    if (seen.has(key)) continue
    seen.add(key)

    const href = nameLink.attr('href') || ''
    const codeMatch = href.match(/code=(\d+)/)
    const sourceId = codeMatch ? codeMatch[1] : key

    events.push({
      name,
      date,
      location: location.length > 1 && location.length < 40 ? location : '',
      distances: distance,
      event_types: [...(ICON_TYPES[icon] || [])],
      registration_url: null,
      source: 'maratonypolskie',
      source_url: SEARCH_URL,
      source_id: sourceId,
    })
  }

  return events
}

// The listing cuts names at 40 characters and appends "..." ("VII Charytatywny
// ZwariOWany Trip Nocny d..."), with no other copy of the full name on the row.
// The detail page shows it in its orange heading. robots.txt disallows every
// crawler but Googlebot; the operator chose on 2026-11-26 to keep this source
// (about 1/6 of upcoming calendar events come from it alone) and to read the
// detail page only for a cut name, about ten a month.
function isTruncatedName(name) {
  return /\.\.\.$/.test(name || '')
}

// A known row is skipped, except one whose stored name is still cut: its detail
// read failed, or ran on code from before the read existed (the stale pipeline
// image kept "XX Integracyjny Biegu Świąteczno–S..." from 2026-12-07 on). It is
// listed again so the detail page is read again; once the full name is stored,
// the row is skipped like any other, so this stays at a few reads a month.
// A known row whose icon gives a type it has not stored yet is listed again too,
// once: the listing is already read, so this costs no request.
function wantsEvent(event, knownIds, knownRows) {
  if (!knownIds.has(event.source_id)) return true
  const known = knownRows.get(event.source_id)
  if (isTruncatedName(known?.name)) return true
  return (event.event_types?.length || 0) > 0 && !(known?.event_types?.length)
}

function parseDetailName(html) {
  const $ = cheerio.load(html)
  const heading = $('font[size="6"][color="orange"]').first()
  if (!heading.length) return null
  const name = heading.text().replace(/ /g, ' ').replace(/\s+/g, ' ').trim()
  return name.length >= 3 ? name : null
}

function detailUrl(sourceId) {
  return `${BASE_URL}/mp_index.php?dzial=3&action=5&code=${sourceId}&bieganie`
}

async function scrape({ knownIds = new Set(), knownRows = new Map() } = {}) {
  const allEvents = []
  const allSeen = new Set()
  const now = new Date()
  const today = now.toISOString().split('T')[0]
  const startMonth = now.getMonth()
  const startYear = now.getFullYear()

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    let browser
    try {
      const { chromium } = await import('playwright')
      browser = await chromium.launch({ headless: true })
      const page = await browser.newPage()
      page.setDefaultTimeout(15000)

      await page.goto(SEARCH_URL, { waitUntil: 'domcontentloaded' })
      await page.waitForTimeout(1000)

      for (let i = 0; i < 12; i++) {
        let monthIdx = startMonth + i
        let year = startYear
        if (monthIdx >= 12) {
          monthIdx -= 12
          year++
        }

        const monthValue = MONTHS_PL[monthIdx]

        try {
          const currentYear = await page.$eval('select[name="czasr1"]', el => el.value)
          if (currentYear !== String(year)) {
            await page.selectOption('select[name="czasr1"]', String(year))
            await page.waitForLoadState('domcontentloaded')
            await page.waitForTimeout(1000)
          }

          await page.selectOption('select[name="czasm1"]', monthValue)
          await page.waitForLoadState('domcontentloaded')
          await page.waitForTimeout(1500)

          const html = await page.content()
          const events = parseSearchResults(html, today)

          let added = 0
          for (const event of events) {
            const key = `${event.name}-${event.date}`
            if (!allSeen.has(key) && wantsEvent(event, knownIds, knownRows)) {
              allSeen.add(key)
              allEvents.push(event)
              added++
            }
          }

          console.log(`[maratonypolskie] ${monthValue} ${year}: ${added} new events (total: ${allEvents.length})`)
        } catch (err) {
          console.error(`[maratonypolskie] Failed for ${monthValue} ${year}:`, err.message?.slice(0, 100))
        }
      }

      // Full names for the rows the listing cut. A detail page that fails or
      // has no heading leaves the listing's name: a cut name is still a race.
      const detail = await browser.newPage()
      detail.setDefaultTimeout(15000)
      let fixed = 0
      for (const event of allEvents) {
        if (!isTruncatedName(event.name) || !/^\d+$/.test(event.source_id)) continue
        try {
          await detail.goto(detailUrl(event.source_id), { waitUntil: 'domcontentloaded' })
          const full = parseDetailName(await detail.content())
          if (full) { event.name = full; fixed++ }
          await detail.waitForTimeout(1000)
        } catch (err) {
          console.error(`[maratonypolskie] Detail ${event.source_id} failed:`, err.message?.slice(0, 100))
        }
      }
      if (fixed) console.log(`[maratonypolskie] Full names read from detail pages: ${fixed}`)

      // Success — break retry loop
      break

    } catch (err) {
      console.error(`[maratonypolskie] Attempt ${attempt}/${MAX_RETRIES} failed:`, err.message?.slice(0, 200))
      if (attempt === MAX_RETRIES) {
        console.error(`[maratonypolskie] ❌ ALL ${MAX_RETRIES} ATTEMPTS FAILED — check Playwright installation and maratonypolskie.pl availability`)
      }
    } finally {
      if (browser) await browser.close()
    }
  }

  console.log(`[maratonypolskie] Scraped ${allEvents.length} events total`)
  return allEvents
}

export { scrape, parseSearchResults, parseDetailName, isTruncatedName, wantsEvent }
