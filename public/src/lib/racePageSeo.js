// What search engines read on a race page (/kalendarz/<series>[/<date>]): the structured data
// and the date wording. Shared by the static page (scripts/generate-event-pages.js) and
// src/pages/EventPage.jsx, so the page a crawler gets and the one React renders agree.

export const BASE_URL = 'https://www.leszy.run'

const POLISH_MONTHS = [
  'stycznia', 'lutego', 'marca', 'kwietnia', 'maja', 'czerwca',
  'lipca', 'sierpnia', 'września', 'października', 'listopada', 'grudnia',
]

/** '2026-05-01' → '1 maja 2026'. */
export function formatPolishDate(dateStr) {
  if (!dateStr) return ''
  const d = new Date(String(dateStr).slice(0, 10) + 'T00:00:00')
  if (isNaN(d.getTime())) return ''
  return `${d.getDate()} ${POLISH_MONTHS[d.getMonth()]} ${d.getFullYear()}`
}

/** An edition's dates: '1 maja 2026', '1–2 maja 2026', or '30 kwietnia – 2 maja 2026'. */
export function editionLabel(e) {
  const first = String(e.edition).slice(0, 10)
  const last = String(e.lastDate || first).slice(0, 10)
  if (first === last) return formatPolishDate(first)
  const [from, to] = [formatPolishDate(first).split(' '), formatPolishDate(last).split(' ')]
  if (from[2] !== to[2]) return `${formatPolishDate(first)} – ${formatPolishDate(last)}`
  if (from[1] !== to[1]) return `${from[0]} ${from[1]} – ${to.join(' ')}`
  return `${from[0]}–${to.join(' ')}`
}

/**
 * Index a series page always (its address is the series'), an edition page until it is over,
 * and a past edition with LESZY.RUN results: that one has content of its own (a search with
 * the year, „… 2026 wyniki”, lands on it). A past edition without results is a near copy of
 * the series page, so it stays noindex.
 */
export const pageIndexable = (page, today) => !!page && (page.isMain || String(page.lastDate) >= today || !!page.hasResults)

function buildDescription(event) {
  const parts = []
  if (event.date) parts.push(formatPolishDate(event.date))
  if (event.location) parts.push(event.location)
  if (event.distances && Array.isArray(event.distances) && event.distances.length > 0) {
    parts.push(event.distances.join(', '))
  }
  if (event.event_type) {
    const types = Array.isArray(event.event_type) ? event.event_type : [event.event_type]
    parts.push(types.join(', '))
  }
  return parts.join(' \u00B7 ')
}

function raceJsonLd(event, pageUrl) {
  const startDate = event.date ? event.date.slice(0, 10) : undefined
  // Real row timestamps only. The race date is not when the page was published.
  const datePublished = event.created_at ? String(event.created_at).slice(0, 10) : undefined
  const dateModified = event.updated_at ? String(event.updated_at).slice(0, 10) : datePublished

  const sportsEvent = {
    '@type': 'SportsEvent',
    name: event.name,
    description: buildDescription(event) || undefined,
    startDate,
    endDate: startDate,
    eventStatus: event.status === 'cancelled'
      ? 'https://schema.org/EventCancelled'
      : 'https://schema.org/EventScheduled',
    eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode',
    image: `${BASE_URL}/kalendarz/${event.slug}/og.png`,
    url: pageUrl,
    inLanguage: 'pl-PL',
    datePublished,
    dateModified,
    location: {
      '@type': 'Place',
      name: event.location || undefined,
      address: {
        '@type': 'PostalAddress',
        addressRegion: event.voivodeship || undefined,
        addressCountry: 'PL',
      },
    },
  }

  if (event.lat != null && event.lng != null) {
    sportsEvent.location.geo = {
      '@type': 'GeoCoordinates',
      latitude: event.lat,
      longitude: event.lng,
    }
  }

  if (event.price_from != null) {
    sportsEvent.offers = {
      '@type': 'AggregateOffer',
      lowPrice: event.price_from,
      highPrice: event.price_to != null ? event.price_to : event.price_from,
      priceCurrency: 'PLN',
      availability: 'https://schema.org/InStock',
      url: event.registration_url || pageUrl,
    }
    if (event.registration_deadline) {
      sportsEvent.offers.priceValidUntil = event.registration_deadline.slice(0, 10)
    } else if (startDate) {
      sportsEvent.offers.priceValidUntil = startDate
    }
  }
  return sportsEvent
}

/**
 * One SportsEvent per race of the edition, and a breadcrumb down to it. The static page
 * (scripts/generate-event-pages.js) bakes it in, EventPage sets the same on load.
 * @param {{ path: string, series: string, edition: string, isMain: boolean }} page
 * @param {object[]} races manifest entries with their `slug`
 */
export function buildJsonLd(page, races) {
  const pageUrl = `${BASE_URL}${page.path}`
  const mainUrl = `${BASE_URL}/kalendarz/${page.series}`
  const items = [
    { '@type': 'ListItem', position: 1, name: 'Leszy.run', item: BASE_URL },
    { '@type': 'ListItem', position: 2, name: 'Kalendarz', item: `${BASE_URL}/kalendarz` },
    { '@type': 'ListItem', position: 3, name: races[0].name, item: mainUrl },
  ]
  if (!page.isMain) items.push({ '@type': 'ListItem', position: 4, name: formatPolishDate(page.edition), item: pageUrl })
  const breadcrumb = { '@type': 'BreadcrumbList', itemListElement: items }
  return { '@context': 'https://schema.org', '@graph': [...races.map(r => raceJsonLd(r, pageUrl)), breadcrumb] }
}

