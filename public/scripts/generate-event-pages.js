// Post-build script: generates the race pages + sitemap into dist/
// Reads .manifest.json produced by publish-event-pages.js and the Vite-built index.html.
//
// One page per edition of a race series (lib/eventSeries.js): /kalendarz/<series> is the
// current edition, /kalendarz/<series>/<yyyy-mm-dd> every other one, each listing all races of
// that edition (the kids' race beside the adults'). Every old per-race address
// (/kalendarz/<name>-<date>, the manifest key) and every former one redirects to its page.

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'fs'
import { resolve, dirname } from 'path'
import { fileURLToPath, pathToFileURL } from 'url'
import { CALENDAR_FIELDS } from '../src/lib/calendarData.js'
import { buildRedirectHtml } from './lib/formerSlugs.js'
import { seriesPages, seriesRedirects, resultsPathOf } from './lib/eventSeries.js'
import { buildJsonLd, formatPolishDate, editionLabel, pageIndexable } from '../src/lib/racePageSeo.js'
import { raceTabLabels, raceTabId, racesCount } from '../src/lib/raceTabs.js'
import { TYPE_LABELS, typeTagClass, distTagClass, atestDistTagClass, atestDistances, eventTypes, formatDateWithWeekday, infoCells } from '../src/lib/eventFacts.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(__dirname, '..')
const DIST = resolve(ROOT, 'dist')
const MANIFEST_PATH = resolve(ROOT, 'public/kalendarz/.manifest.json')
const BASE_URL = 'https://www.leszy.run'
const TODAY = new Date().toISOString().slice(0, 10)
// How many related events to show on each /kalendarz/:slug page (static <a> links for crawlers).
const RELATED_EVENTS_MAX = 12

const DB_TO_TYPE_SLUG = {
  'trail': 'przelajowe',
  'uliczny': 'uliczne',
  'ultra': 'ultramaratony',
  'nocny': 'nocne',
  'ocr': 'ocr',
  'nordic walking': 'nordic-walking',
  'charytatywny': 'charytatywne',
}

const TYPE_SLUG_LABEL = {
  'przelajowe': 'Biegi przełajowe',
  'uliczne': 'Biegi uliczne',
  'ultramaratony': 'Ultramaratony',
  'nocne': 'Biegi nocne',
  'ocr': 'Biegi OCR',
  'nordic-walking': 'Nordic Walking',
  'charytatywne': 'Biegi charytatywne',
}

const DB_TO_REGION_SLUG = {
  'Dolnośląskie': 'dolnoslaskie',
  'Kujawsko-Pomorskie': 'kujawsko-pomorskie',
  'Lubelskie': 'lubelskie',
  'Lubuskie': 'lubuskie',
  'Łódzkie': 'lodzkie',
  'Małopolskie': 'malopolskie',
  'Mazowieckie': 'mazowieckie',
  'Opolskie': 'opolskie',
  'Podkarpackie': 'podkarpackie',
  'Podlaskie': 'podlaskie',
  'Pomorskie': 'pomorskie',
  'Śląskie': 'slaskie',
  'Świętokrzyskie': 'swietokrzyskie',
  'Warmińsko-Mazurskie': 'warminsko-mazurskie',
  'Wielkopolskie': 'wielkopolskie',
  'Zachodniopomorskie': 'zachodniopomorskie',
}

function escapeHtml(str) {
  if (!str) return ''
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

// Meta/OG/Twitter description \u2014 distinct from the factual JSON-LD buildDescription above.
// "bieg <nazwa> <rok>" searchers are looking for zapisy/trasa/regulamin, so the snippet
// must promise those; the old data-dump format sat at positions 4\u20139 with <3% CTR across
// 240 queries (GSC, 2026-07). City stays in nominative \u2014 templates can't decline Polish
// place names, so no "w <miasto>" phrasing.
function buildMetaDescription(event) {
  const sentences = []
  const opener = [event.name, formatPolishDate(event.date)].filter(Boolean).join(' \u2014 ')
  if (opener) sentences.push(event.location ? `${opener}, ${event.location}.` : `${opener}.`)
  if (Array.isArray(event.distances) && event.distances.length > 0) {
    sentences.push(`Dystanse: ${event.distances.slice(0, 4).join(', ')}.`)
  }
  sentences.push('Zapisy, trasa, regulamin i szczeg\u00F3\u0142y \u2014 sprawd\u017A na Leszy.run.')
  return sentences.join(' ')
}

function buildRelatedNav(event) {
  const links = [{ href: '/listy', label: 'Wszystkie biegi w Polsce' }]

  const types = Array.isArray(event.event_type) ? event.event_type : (event.event_type ? [event.event_type] : [])
  for (const t of types) {
    const slug = DB_TO_TYPE_SLUG[t]
    if (slug) links.push({ href: `/listy/${slug}`, label: TYPE_SLUG_LABEL[slug] })
  }

  const regionSlug = event.voivodeship ? DB_TO_REGION_SLUG[event.voivodeship] : null
  if (regionSlug) links.push({ href: `/listy/${regionSlug}`, label: `Biegi — ${event.voivodeship}` })

  const items = links.map(l => `      <a href="${l.href}" style="color:#AEB59E;font-size:0.8rem;padding:0.25rem 0.625rem;border:1px solid #2E3B27;text-decoration:none;white-space:nowrap">${escapeHtml(l.label)}</a>`).join('\n')
  return `  <nav aria-label="Powiązane kategorie biegów" style="padding:1.25rem 1.5rem;background:#0D110C;border-top:1px solid #222C1D">
    <span style="display:block;font-family:sans-serif;font-size:0.65rem;color:#8C947C;margin-bottom:0.625rem;text-transform:uppercase;letter-spacing:0.08em">Więcej biegów</span>
    <div style="display:flex;flex-wrap:wrap;gap:0.375rem">
${items}
    </div>
  </nav>`
}

// Pick up to RELATED_EVENTS_MAX future events sharing this event's region or type, ranked
// by (sameRegion ? 3 : 0) + (sharesType ? 2 : 0), then by absolute date proximity.
// Renders as static <a href="/kalendarz/:slug"> so Googlebot has a crawlable link from this
// page to siblings \u2014 fixes the "Discovered \u2013 currently not indexed" orphan pattern for events
// that don't yet appear on a small-enough listy page to be reliably crawled.
function buildRelatedEvents(event, page, manifest, pathBySlug, today) {
  const currentTypes = new Set(Array.isArray(event.event_type) ? event.event_type : (event.event_type ? [event.event_type] : []))
  const currentRegion = event.voivodeship || null
  const currentDateStr = event.date ? event.date.slice(0, 10) : today
  const currentTime = new Date(currentDateStr + 'T00:00:00').getTime()

  const candidates = []
  const seen = new Set([page.path])
  for (const slug of Object.keys(manifest)) {
    const e = manifest[slug]
    if (e.series === page.series) continue
    const d = e.date ? e.date.slice(0, 10) : null
    if (!d || d < today) continue
    const types = new Set(Array.isArray(e.event_type) ? e.event_type : (e.event_type ? [e.event_type] : []))
    let sharesType = false
    for (const t of types) { if (currentTypes.has(t)) { sharesType = true; break } }
    const sameRegion = currentRegion && e.voivodeship === currentRegion
    if (!sharesType && !sameRegion) continue
    const score = (sameRegion ? 3 : 0) + (sharesType ? 2 : 0)
    const proximity = Math.abs(new Date(d + 'T00:00:00').getTime() - currentTime)
    candidates.push({ path: pathBySlug[slug], e, score, proximity })
  }
  candidates.sort((a, b) => b.score - a.score || a.proximity - b.proximity)
  // One link per page: a series' adults' and kids' races share one.
  const top = candidates.filter(c => c.path && !seen.has(c.path) && seen.add(c.path)).slice(0, RELATED_EVENTS_MAX)
  if (top.length === 0) return ''

  const items = top.map(({ path, e }) => {
    const dateLabel = e.date ? formatPolishDate(e.date.slice(0, 10)) : ''
    const parts = [e.name]
    if (dateLabel) parts.push(dateLabel)
    if (e.location) parts.push(e.location)
    const label = escapeHtml(parts.join(' \u2014 '))
    return `      <li style="margin:0"><a href="${escapeHtml(path)}" style="color:#AEB59E;text-decoration:none;display:block;padding:0.25rem 0">${label}</a></li>`
  }).join('\n')

  return `  <nav aria-label="Powi\u0105zane biegi" style="padding:1.25rem 1.5rem;background:#0D110C;border-top:1px solid #222C1D;font-family:'Rajdhani',sans-serif">
    <h2 style="font-family:'Barlow Condensed',sans-serif;font-weight:800;font-size:0.85rem;color:#E4E6D6;text-transform:uppercase;letter-spacing:0.08em;margin:0 0 0.625rem">Powi\u0105zane biegi</h2>
    <ul style="list-style:none;padding:0;margin:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:0 1rem;font-size:0.8rem">
${items}
    </ul>
  </nav>`
}

// The page, rendered into #root at build time with EventPage's markup and classes. React's
// createRoot replaces it on load, so visitors see the same page; a crawler that does not run
// JavaScript gets every race of the edition (name, date, place, distances, price, deadline,
// the organizer's links) and the links to the other editions instead of an empty div.
// Time-dependent bits (the "za N dni" badge, the favourite star, the map) are left to the client.
function buildRaceBlock(event, primary, { inTabs = false, index = 0, hidden = false } = {}) {
  const now = new Date()
  const types = eventTypes(event)
  const distances = event.distances || []
  const atest = atestDistances(event)
  const cells = infoCells(event, now)

  const tags = (types.length || distances.length)
    ? `<div class="flex flex-wrap gap-1.5 mb-6">${[
      ...types.map(t => `<span class="${typeTagClass(t)}">${escapeHtml(TYPE_LABELS[t] || t)}</span>`),
      ...distances.map(d => atest.has(d)
        ? `<span class="${atestDistTagClass}" title="Trasa z atestem PZLA">${escapeHtml(d)} ✓ atest</span>`
        : `<span class="${distTagClass}">${escapeHtml(d)}</span>`),
    ].join('')}</div>`
    : ''

  const button = (href, label, isPrimary) => `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer" class="${isPrimary
    ? 'font-display font-bold text-[12px] tracking-widest uppercase px-6 py-2.5 bg-apex-text-bright text-apex-bg hover:bg-apex-text transition-all no-underline whitespace-nowrap'
    : 'font-display font-bold text-[12px] tracking-widest uppercase px-6 py-2.5 border-2 border-apex-border text-apex-text-bright hover:border-apex-text hover:text-apex-yellow transition-all no-underline whitespace-nowrap'}">${label}</a>`
  const buttons = [
    event.status !== 'cancelled' && event.registration_url ? button(event.registration_url, 'Zapisy', true) : '',
    event.website ? button(event.website, 'Strona wydarzenia', false) : '',
    event.regulamin_url ? button(event.regulamin_url, 'Regulamin', false) : '',
    event.results_path ? `<a href="${escapeHtml(event.results_path)}" class="font-display font-bold text-[12px] tracking-widest uppercase px-6 py-2.5 border-2 border-apex-yellow text-apex-yellow hover:bg-apex-yellow hover:text-apex-ink transition-all no-underline whitespace-nowrap">Wyniki</a>` : '',
  ].join('')

  const grid = cells.length
    ? `<div class="grid grid-cols-1 md:grid-cols-2 border-t border-apex-border">${cells.map((cell, i) => {
      const spanFull = i === cells.length - 1 && cells.length % 2 !== 0
      const tone = cell.closed ? 'text-apex-red' : cell.accent ? 'text-apex-yellow' : 'text-apex-text-bright'
      return `<div class="px-5 py-4 border-b border-apex-border ${spanFull ? 'md:col-span-2' : ''}"><div class="font-mono text-[10px] font-semibold tracking-[2px] uppercase text-apex-dim mb-1">${escapeHtml(cell.label)}</div><div class="font-sans text-base font-semibold ${tone}">${escapeHtml(cell.value)}</div></div>`
    }).join('')}</div>`
    : ''

  const location = event.location
    ? `<div class="flex items-center gap-2 text-apex-muted mb-5"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="flex-shrink-0" aria-hidden="true"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg><span class="font-sans text-base">${escapeHtml(event.location)}${event.voivodeship ? `<span class="text-apex-dim">, ${escapeHtml(event.voivodeship)}</span>` : ''}</span></div>`
    : ''

  const cancelled = event.status === 'cancelled'
    ? '<span class="font-mono text-[11px] font-semibold px-2 py-0.5 border border-apex-red/30 text-apex-red bg-apex-red/10 uppercase">Odwołany</span>'
    : ''

  const heading = inTabs
    ? (primary ? '' : `<h2 class="font-sans text-base font-semibold text-apex-text-bright mb-4">${escapeHtml(event.name)}</h2>`)
    : primary
    ? `<h1 class="font-display font-extrabold text-[30px] md:text-[42px] tracking-[3px] uppercase text-apex-text-bright leading-tight mb-3">${escapeHtml(event.name)}</h1>`
    : `<h2 class="font-display font-extrabold text-[22px] md:text-[28px] tracking-[2px] uppercase text-apex-text-bright leading-tight mb-3">${escapeHtml(event.name)}</h2>`

  const attrs = inTabs ? ` id="race-panel-${index}" role="tabpanel" aria-labelledby="race-tab-${index}"${hidden ? ' hidden' : ''}` : ''
  return `<section${attrs} class="${primary || inTabs ? '' : 'mt-12 pt-8 border-t-2 border-apex-border'}">
      <div class="flex items-center gap-3 mb-4"><span class="font-mono text-[13px] font-semibold text-apex-yellow">${escapeHtml(formatDateWithWeekday(event.date))}</span>${cancelled}</div>
      ${heading}
      ${inTabs ? '' : location}
      ${tags}
      ${buttons ? `<div class="flex flex-wrap gap-3 mb-8">${buttons}</div>` : ''}
      ${grid}
    </section>`
}

// The series' editions, newest first. Plain links, so every edition page is reachable
// from the series page; past EDITIONS_SHOWN the older ones fold under „Wszystkie edycje”
// (still links in the HTML). Mirrors EditionsNav in src/pages/EventPage.jsx.
const EDITIONS_SHOWN = 4
function buildEditionsNav(page) {
  if (page.editions.length < 2) return ''
  const item = e => e.path === page.path
    ? `<li class="py-1 text-apex-text-bright font-semibold">${escapeHtml(editionLabel(e))}${e.isMain ? ' <span class="text-apex-yellow">· aktualna</span>' : ''}</li>`
    : `<li class="py-1"><a href="${escapeHtml(e.path)}" class="text-apex-muted hover:text-apex-yellow no-underline">${escapeHtml(editionLabel(e))}</a>${e.isMain ? ' <span class="text-apex-yellow">· aktualna</span>' : ''}</li>`
  const all = [...page.editions].reverse()
  const fold = all.length > EDITIONS_SHOWN + 1
  const shown = fold ? all.slice(0, EDITIONS_SHOWN) : all
  const current = all.find(e => e.path === page.path)
  if (fold && current && !shown.includes(current)) shown.push(current)
  const rest = all.filter(e => !shown.includes(e))
  const more = rest.length
    ? `<details class="mt-1"><summary class="cursor-pointer font-mono text-[11px] tracking-wide uppercase text-apex-muted hover:text-apex-yellow py-1 whitespace-nowrap">Wszystkie edycje (${all.length})</summary><ul class="list-none p-0 m-0 font-sans text-sm">${rest.map(item).join('')}</ul></details>`
    : ''
  return `<nav class="mt-12 pt-8 border-t-2 border-apex-border" aria-label="Edycje"><h2 class="font-display font-extrabold text-sm tracking-widest uppercase text-apex-yellow mb-3">Edycje</h2><ul class="list-none p-0 m-0 font-sans text-sm">${shown.map(item).join('')}</ul>${more}</nav>`
}

// Several races in one edition: a header (dates, the main race's name, place), a tab per
// race, and every race's panel, the others hidden. Mirrors RaceTabs in EventPage.jsx.
function buildTabbedRaces(page, races) {
  const event = races[0]
  const tabs = raceTabLabels(races)
  const location = event.location
    ? `<div class="flex items-center gap-2 text-apex-muted mb-6"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="flex-shrink-0" aria-hidden="true"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg><span class="font-sans text-base">${escapeHtml(event.location)}${event.voivodeship ? `<span class="text-apex-dim">, ${escapeHtml(event.voivodeship)}</span>` : ''}</span></div>`
    : ''
  const tablist = `<p id="race-tabs-label" class="font-mono text-[12px] tracking-wide uppercase text-apex-muted mb-2">W tej edycji: ${racesCount(tabs.length)}</p><div role="tablist" aria-labelledby="race-tabs-label" class="flex gap-2 overflow-x-auto mb-8 -mx-6 px-6 md:mx-0 md:px-0 pb-1">${tabs.map((t, i) => `<button id="race-tab-${i}" type="button" role="tab" aria-selected="${i === 0}" aria-controls="race-panel-${i}" tabindex="${i === 0 ? 0 : -1}" title="${escapeHtml(t.title)}" data-race="${escapeHtml(raceTabId(races[i]))}" class="font-display font-bold text-[14px] tracking-widest uppercase px-5 py-3 whitespace-nowrap border-2 flex-none transition-colors ${i === 0 ? 'border-apex-yellow bg-apex-yellow text-apex-ink' : 'border-apex-border-mid bg-apex-surface text-apex-text-bright hover:border-apex-yellow'}">${escapeHtml(t.label)}</button>`).join('')}</div>`
  return `<div class="flex items-center gap-3 mb-4"><span class="font-mono text-[13px] font-semibold text-apex-yellow">${escapeHtml(editionLabel(page))}</span></div>
      <h1 class="font-display font-extrabold text-[30px] md:text-[42px] tracking-[3px] uppercase text-apex-text-bright leading-tight mb-3">${escapeHtml(event.name)}</h1>
      ${location}
      ${tablist}
      ${races.map((r, i) => buildRaceBlock(r, i === 0, { inTabs: true, index: i, hidden: i !== 0 })).join('\n      ')}`
}

function buildEventBody(page, races) {
  const main = page.editions.find(e => e.isMain)
  const notice = page.isMain || !main
    ? ''
    : `<p class="font-sans text-sm text-apex-muted border border-apex-border px-4 py-3 mb-6">${page.lastDate < main.edition ? 'Archiwalna edycja.' : 'Kolejna edycja.'} Aktualna: <a href="${escapeHtml(main.path)}" class="text-apex-yellow no-underline">${escapeHtml(editionLabel(main))}</a></p>`
  return `<main id="main-content" class="relative"><div class="pt-20 md:pt-24 pb-16 px-6 max-w-[900px] mx-auto relative z-10">
      <nav class="mb-6" aria-label="Nawigacja okruszkowa"><ol class="flex items-center gap-2 font-mono text-[11px] tracking-wide text-apex-muted list-none p-0 m-0"><li><a href="/kalendarz" class="hover:text-apex-yellow transition-colors no-underline text-apex-muted">Kalendarz</a></li><li aria-hidden="true">/</li><li class="text-apex-text-bright truncate max-w-[300px]">${escapeHtml(races[0].name)}</li></ol></nav>
      ${notice}
      ${races.length > 1 ? buildTabbedRaces(page, races) : buildRaceBlock(races[0], true)}
      ${buildEditionsNav(page)}
    </div></main>`
}

/** What a page embeds for EventPage (#event-data): the edition, its races and the series' editions. */
export function pageData(page, races) {
  return { path: page.path, series: page.series, edition: page.edition, lastDate: page.lastDate, isMain: page.isMain, hasResults: !!page.hasResults, races, editions: page.editions }
}

// Read by Vercel at deploy time (vercel.json `bulkRedirectsPath`), relative to the project root (public/).
export const BULK_REDIRECTS_FILE = resolve(__dirname, '..', 'generated', 'kalendarz-redirects.json')

/** Every redirect stub as a bulk redirect row (308). */
export function bulkRedirectRows(stubs) {
  return [...stubs].map(([source, { target }]) => ({ source, destination: target, statusCode: 308 }))
}

function writeBulkRedirects(stubs) {
  mkdirSync(dirname(BULK_REDIRECTS_FILE), { recursive: true })
  writeFileSync(BULK_REDIRECTS_FILE, JSON.stringify(bulkRedirectRows(stubs)))
  console.log(`Wrote ${stubs.size} bulk redirect(s) to generated/kalendarz-redirects.json.`)
}

export const pageRobots = (page, today) => (pageIndexable(page, today) ? 'index, follow' : 'noindex, follow')

function buildEventHtml(page, races, cssLinks, jsScripts, manifest, pathBySlug, today) {
  const event = races[0]
  // City in the title improves matching for "<bieg> <miasto> <rok>" queries where the
  // event name itself doesn't contain the city.
  const titleParts = [event.name, formatPolishDate(event.date), event.location].filter(Boolean)
  const title = `${titleParts.map(escapeHtml).join(' \u2014 ')} \u2014 Leszy.run`
  const others = races.slice(1).map(r => r.name)
  const description = escapeHtml(buildMetaDescription(event) + (others.length ? ` Także: ${others.join(', ')}.` : ''))
  const canonical = `${BASE_URL}${page.path}`
  const ogImage = `${BASE_URL}/kalendarz/${event.slug}/og.png`
  const robotsContent = pageRobots(page, today)

  // Escape </ in JSON to prevent script tag injection
  const eventJson = JSON.stringify(pageData(page, races)).replace(/<\//g, '<\\/')
  const jsonLd = JSON.stringify(buildJsonLd(page, races), null, 2).replace(/<\//g, '<\\/')

  return `<!DOCTYPE html>
<html lang="pl">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${title}</title>
    <meta name="description" content="${description}" />
    <meta name="robots" content="${robotsContent}" />
    <link rel="canonical" href="${canonical}" />

    <!-- Open Graph -->
    <meta property="og:type" content="website" />
    <meta property="og:title" content="${title}" />
    <meta property="og:description" content="${description}" />
    <meta property="og:url" content="${canonical}" />
    <meta property="og:image" content="${ogImage}" />
    <meta property="og:image:width" content="1200" />
    <meta property="og:image:height" content="630" />
    <meta property="og:locale" content="pl_PL" />
    <meta property="og:site_name" content="Leszy.run" />

    <!-- Twitter Card -->
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="${title}" />
    <meta name="twitter:description" content="${description}" />
    <meta name="twitter:image" content="${ogImage}" />

    <!-- Favicon -->
    <link rel="icon" type="image/svg+xml" href="/logo-bez-napisu.svg" />
    <link rel="apple-touch-icon" href="/logo-bez-napisu.svg" />

    <!-- Fonts -->
    <link rel="stylesheet" href="/fonts.css">

    <!-- JSON-LD SportsEvent. The id is useSeo's, so hydration replaces this block
         instead of adding a second SportsEvent beside it. -->
    <script type="application/ld+json" id="seo-page-jsonld">
    ${jsonLd}
    </script>

    <!-- Theme flash prevention -->
    <script>
      (function() {
        var t = localStorage.getItem('leszy-theme');
        if (t === 'dark') document.documentElement.classList.add('dark');
        else if (t === 'light' || !window.matchMedia('(prefers-color-scheme: dark)').matches) document.documentElement.classList.add('light');
      })();
    </script>

    ${cssLinks}
  </head>
  <body>
    <div id="root">${buildEventBody(page, races)}</div>
    ${buildRelatedNav(event)}
${buildRelatedEvents(event, page, manifest, pathBySlug, today)}
    <script id="event-data" type="application/json">${eventJson}</script>
    ${jsScripts}
  </body>
</html>`
}

/**
 * The day a page last changed, for <lastmod>: the latest `changed_at` of its races (publish
 * stamps it when what a race's page shows changes). The series page shows the series' whole
 * edition list and switches to the next edition the day after one ends, so it counts every
 * race of the series and that switch. Null when no race carries a date.
 */
export function pageLastmod(page, pages, manifest, today) {
  const slugs = page.isMain ? pages.filter(p => p.series === page.series).flatMap(p => p.slugs) : page.slugs
  const days = slugs.map(s => manifest[s]?.changed_at || String(manifest[s]?.created_at || '').slice(0, 10)).filter(Boolean)
  // A past edition that gained its results changed the day after it ended at the latest
  // (the „Wyniki” link, and noindex lifted).
  if (page.hasResults && page.lastDate) {
    const after = new Date(`${page.lastDate}T00:00:00Z`)
    after.setUTCDate(after.getUTCDate() + 1)
    days.push(after.toISOString().slice(0, 10))
  }
  if (page.isMain) {
    const ended = (page.editions || []).map(e => e.lastDate).filter(d => d && d < today).sort().at(-1)
    if (ended) {
      const next = new Date(`${ended}T00:00:00Z`)
      next.setUTCDate(next.getUTCDate() + 1)
      days.push(next.toISOString().slice(0, 10))
    }
  }
  const latest = days.filter(d => d <= today).sort().at(-1)
  return latest || null
}

export function buildSitemap(pages, today, manifest = {}) {
  const staticEntries = [
    { loc: `${BASE_URL}/`, priority: '1.0', changefreq: 'weekly' },
    { loc: `${BASE_URL}/kalendarz`, priority: '0.9', changefreq: 'daily' },
  ]

  const entries = staticEntries.map(e =>
    `  <url>\n    <loc>${e.loc}</loc>\n    <changefreq>${e.changefreq}</changefreq>\n    <priority>${e.priority}</priority>\n  </url>`
  )

  let skipped = 0
  for (const page of pages) {
    // Every series page (its address is permanent) and every edition still to come. A past
    // edition is noindex: keeps Google's crawl budget on indexable URLs.
    if (pageRobots(page, today) !== 'index, follow') { skipped++; continue }
    // <lastmod> only from when what the page shows changed (pageLastmod). The race date,
    // used until 2026-11, told Google most pages change in the future, which teaches it to
    // ignore lastmod for the whole sitemap.
    const lastmod = pageLastmod(page, pages, manifest, today)
    entries.push(
      `  <url>\n    <loc>${BASE_URL}${page.path}</loc>\n${lastmod ? `    <lastmod>${lastmod}</lastmod>\n` : ''}    <changefreq>weekly</changefreq>\n    <priority>${page.isMain ? '0.7' : '0.5'}</priority>\n  </url>`
    )
  }

  return { xml: `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries.join('\n')}\n</urlset>\n`, included: entries.length, skipped }
}

// dist/kalendarz/index.html: the SPA rewrite serves the root index.html (homepage title,
// description, and canonical) for /kalendarz until React renders and useSeo swaps them in.
// Googlebot's raw-HTML pass — and any non-rendering crawler — therefore saw homepage meta
// on the calendar hub. Bake a static shell with the same values Kalendarz.jsx's useSeo sets
// at render time (keep the two in sync). The canonical also folds crawled parameter
// variants (e.g. the SearchAction ?q= template) into /kalendarz.
function buildKalendarzShell(indexHtml, upcoming) {
  const title = 'Kalendarz biegów w Polsce — Leszy.run'
  const desc = 'Przeglądaj setki biegów, marszów nordic walking i wydarzeń sportowych z całej Polski. Filtruj po regionie, dystansie, typie i dacie.'
  const url = `${BASE_URL}/kalendarz`
  let html = indexHtml
    .replace(/<title>[^<]*<\/title>/, `<title>${title}</title>`)
    .replace(/(<meta name="description" content=")[^"]*(")/, `$1${desc}$2`)
    .replace(/(<meta property="og:title" content=")[^"]*(")/, `$1${title}$2`)
    .replace(/(<meta property="og:description" content=")[^"]*(")/, `$1${desc}$2`)
    .replace(/(<meta property="og:url" content=")[^"]*(")/, `$1${url}$2`)
    .replace(/(<meta name="twitter:title" content=")[^"]*(")/, `$1${title}$2`)
    .replace(/(<meta name="twitter:description" content=")[^"]*(")/, `$1${desc}$2`)
    .replace(/(<link rel="canonical" href=")[^"]*(")/, `$1${url}$2`)
  if (!html.includes('rel="canonical"')) {
    html = html.replace('</title>', `</title>\n    <link rel="canonical" href="${url}" />`)
  }
  return html.replace('<div id="root"></div>', `<div id="root">${buildKalendarzList(upcoming)}</div>`)
}

// Every upcoming race as a plain link, grouped by month, inside #root: React replaces it
// with the filterable calendar on load, and a crawler that runs no JavaScript gets a link
// to each race page from /kalendarz instead of an empty div.
function buildKalendarzList(upcoming) {
  const months = new Map()
  for (const { path, event } of upcoming) {
    const key = event.date.slice(0, 7)
    if (!months.has(key)) months.set(key, [])
    months.get(key).push({ path, event })
  }
  const sections = [...months.entries()].map(([key, items]) => {
    const [y, m] = key.split('-').map(Number)
    const label = `${POLISH_MONTH_NOMINATIVE[m - 1]} ${y}`
    const li = items.map(({ path, event }) => {
      const parts = [formatPolishDate(event.date.slice(0, 10)), event.location].filter(Boolean).map(escapeHtml).join(' — ')
      return `<li class="py-1"><a href="${escapeHtml(path)}" class="text-apex-text-bright hover:text-apex-yellow no-underline">${escapeHtml(event.name)}</a> <span class="text-apex-muted">— ${parts}</span></li>`
    }).join('')
    return `<section class="mb-6"><h2 class="font-display font-extrabold text-sm tracking-widest uppercase text-apex-yellow mb-2">${label}</h2><ul class="list-none p-0 m-0 font-sans text-sm">${li}</ul></section>`
  }).join('')
  return `<main id="main-content" class="relative"><div class="pt-20 md:pt-24 pb-16 px-6 max-w-[900px] mx-auto"><h1 class="font-display font-extrabold text-[30px] md:text-[42px] tracking-[3px] uppercase text-apex-text-bright leading-tight mb-6">Kalendarz biegów w Polsce</h1>${sections}</div></main>`
}

const POLISH_MONTH_NOMINATIVE = ['Styczeń', 'Luty', 'Marzec', 'Kwiecień', 'Maj', 'Czerwiec', 'Lipiec', 'Sierpień', 'Wrzesień', 'Październik', 'Listopad', 'Grudzień']

// --- Main ---

function main() {
  // 1. Read manifest
  if (!existsSync(MANIFEST_PATH)) {
    console.log(`Manifest not found at ${MANIFEST_PATH} — skipping event page generation.`)
    return
  }

  let manifest
  try {
    manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf-8'))
  } catch (err) {
    console.error(`Could not parse manifest: ${err.message}`)
    process.exit(1)
  }

  const slugs = Object.keys(manifest)
  console.log(`Found ${slugs.length} events in manifest.`)

  // 2. Read dist/index.html to extract Vite's hashed assets
  const indexPath = resolve(DIST, 'index.html')
  if (!existsSync(indexPath)) {
    console.error(`dist/index.html not found at ${indexPath} — did vite build run?`)
    process.exit(1)
  }

  const indexHtml = readFileSync(indexPath, 'utf-8')

  // Extract CSS link tags
  const cssMatches = indexHtml.match(/<link[^>]*rel="stylesheet"[^>]*>/g) || []
  const cssLinks = cssMatches.join('\n    ')

  // Extract JS module script tags (attribute order may vary in Vite output)
  const jsMatches = indexHtml.match(/<script\b[^>]*type="module"[^>]*src="[^"]*"[^>]*><\/script>/g) || []
  const jsScripts = jsMatches.join('\n    ')

  console.log(`Extracted ${cssMatches.length} CSS links, ${jsMatches.length} JS scripts from index.html.`)

  // 3. Generate the series and edition pages. Series slugs come from publish-event-pages.js;
  // a race without one gets a slug here that is never stored, so its address can change.
  const unassigned = slugs.filter(s => !manifest[s].series).length
  if (unassigned) console.warn(`Warning: ${unassigned} race(s) have no series slug in the manifest; run publish-event-pages.js --apply. Their addresses are provisional.`)
  const { pages, pathBySlug } = seriesPages(manifest, TODAY)
  // Races LESZY.RUN timed get a „Wyniki” link, and their past edition stays indexed.
  const eventsPath = resolve(__dirname, '..', 'public', 'events', '.manifest.json')
  const leszyEvents = existsSync(eventsPath) ? Object.values(JSON.parse(readFileSync(eventsPath, 'utf-8'))) : []
  for (const race of Object.values(manifest)) {
    const path = resultsPathOf(race, leszyEvents.filter(e => String(e.date) < TODAY))
    if (path) race.results_path = path
  }
  for (const page of pages) page.hasResults = page.slugs.some(s => manifest[s]?.results_path)
  console.log(`Linked ${Object.values(manifest).filter(r => r.results_path).length} race(s) to their LESZY.RUN results.`)
  const writePage = (path, html) => {
    const dir = resolve(DIST, path.replace(/^\//, ''))
    mkdirSync(dir, { recursive: true })
    writeFileSync(resolve(dir, 'index.html'), html)
  }
  let noindexCount = 0
  for (const page of pages) {
    const races = page.slugs.map(slug => ({ ...manifest[slug], slug }))
    writePage(page.path, buildEventHtml(page, races, cssLinks, jsScripts, manifest, pathBySlug, TODAY))
    if (pageRobots(page, TODAY) !== 'index, follow') noindexCount++
  }
  const seriesCount = new Set(pages.map(p => p.series)).size
  console.log(`Generated ${pages.length} race pages for ${seriesCount} series (${noindexCount} past-edition noindex).`)

  const stubs = seriesRedirects(pages, manifest, pathBySlug)
  for (const [path, { target, event }] of stubs) writePage(path, buildRedirectHtml(event, target, BASE_URL))
  console.log(`Generated ${stubs.size} redirect stub(s) for old and former race addresses.`)
  // The same addresses as real permanent redirects (Vercel bulk redirects, `bulkRedirectsPath`
  // in vercel.json): a crawler gets a 308 and hands the old address's standing to the new
  // page, which a noindex stub does not. The stubs stay for the SPA and as a fallback.
  writeBulkRedirects(stubs)

  // The calendar's data (lib/calendarData.js): every upcoming race with the fields the
  // list, grid and map read, plus the address of its page, so /kalendarz never queries
  // Supabase per visitor.
  const upcoming = slugs
    .map(slug => ({ slug, path: pathBySlug[slug], event: manifest[slug] }))
    .filter(({ event, path }) => path && event.date && event.date.slice(0, 10) >= TODAY && (event.status === 'active' || event.status === 'cancelled'))
    .sort((a, b) => a.event.date.localeCompare(b.event.date))
  const calendarData = upcoming.map(({ event, path }) => ({ ...Object.fromEntries(CALENDAR_FIELDS.map(f => [f, event[f] ?? null])), path }))
  mkdirSync(resolve(DIST, 'kalendarz'), { recursive: true })
  writeFileSync(resolve(DIST, 'kalendarz', 'events.json'), JSON.stringify(calendarData))
  writeFileSync(resolve(DIST, 'kalendarz', 'index.html'), buildKalendarzShell(indexHtml, upcoming))
  console.log(`Generated kalendarz/index.html shell and kalendarz/events.json (${upcoming.length} upcoming races).`)

  // 4. Generate sitemap (past events excluded)
  const { xml, included, skipped } = buildSitemap(pages, TODAY, manifest)
  writeFileSync(resolve(DIST, 'sitemap.xml'), xml)
  console.log(`Generated sitemap.xml with ${included} entries (${skipped} past editions excluded).`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()
