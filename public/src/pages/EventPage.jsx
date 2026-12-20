import { useState, useEffect, lazy, Suspense } from 'react'
import { useParams, Link, useNavigate } from 'react-router-dom'
import { loadKalendarzPage } from '../lib/calendarQueries.js'
import { buildJsonLd, editionLabel, formatPolishDate, pageIndexable } from '../lib/racePageSeo.js'
import { raceTabLabels, raceTabId, racesCount } from '../lib/raceTabs.js'
import useSeo from '../hooks/useSeo.js'
import useTheme from '../hooks/useTheme.js'
import Navbar from '../components/Navbar.jsx'
import EventInfoGrid from '../components/EventInfoGrid.jsx'
import NearbyEvents from '../components/NearbyEvents.jsx'
import LeszyrunBanner from '../components/LeszyrunBanner.jsx'
import ReportEventModal from '../components/ReportEventModal.jsx'
import StarButton from '../components/StarButton.jsx'
import { TYPE_LABELS, typeTagClass, distTagClass, atestDistTagClass, atestDistances, eventTypes, formatDateWithWeekday } from '../lib/eventFacts.js'

const EventMap = lazy(() => import('../components/EventMap.jsx'))

// One page per edition of a race series (scripts/lib/eventSeries.js):
//   /kalendarz/<series>         the current edition, at an address that never changes
//   /kalendarz/<series>/<date>  every other edition
// Each lists every race of the edition, the kids' race beside the adults', with its own
// registration and regulamin, and links to the series' other editions. The pre-rendered
// file (scripts/generate-event-pages.js) embeds the page as #event-data.

/**
 * Calculate days until a date from today.
 * @param {string} dateStr - ISO date string
 * @returns {number|null}
 */
function daysUntil(dateStr) {
  if (!dateStr) return null
  const now = new Date()
  const target = new Date(String(dateStr).slice(0, 10) + 'T00:00:00')
  const diff = Math.ceil((target - new Date(now.getFullYear(), now.getMonth(), now.getDate())) / 86400000)
  return diff >= 0 ? diff : null
}

/**
 * The page embedded in a static /kalendarz/… file, when it is this address's.
 * @param {string} path the part after /kalendarz/
 * @returns {Object|null}
 */
function readEmbeddedPage(path) {
  if (typeof document === 'undefined') return null
  const el = document.getElementById('event-data')
  if (!el) return null
  try {
    const data = JSON.parse(el.textContent)
    return data && data.path === `/kalendarz/${path}` && Array.isArray(data.races) && data.races.length ? data : null
  } catch {
    return null
  }
}

// „Zapisy”: the colour opposite the background (light at night, dark by day), so it never competes with the green of the selected race tab.
const BUTTON_PRIMARY = 'font-display font-bold text-[12px] tracking-widest uppercase px-6 py-2.5 bg-apex-text-bright text-apex-bg hover:bg-apex-text transition-all no-underline whitespace-nowrap'
const BUTTON = 'font-display font-bold text-[12px] tracking-widest uppercase px-6 py-2.5 border-2 border-apex-border text-apex-text-bright hover:border-apex-text hover:text-apex-yellow transition-all no-underline whitespace-nowrap'

/**
 * One race of the edition. Alone on its page it carries the h1; in a tab the page header
 * holds the h1, and the race shows its full name only when that is not the h1.
 */
function RaceBlock({ event, primary, onReport, inTabs = false, panelId, tabId, hidden = false }) {
  const types = eventTypes(event)
  const distances = event.distances || []
  const atest = atestDistances(event)
  const days = daysUntil(event.date)
  const Heading = primary ? 'h1' : 'h2'

  return (
    <section
      data-testid="race-block"
      id={panelId}
      role={inTabs ? 'tabpanel' : undefined}
      aria-labelledby={inTabs ? tabId : undefined}
      hidden={hidden}
      className={primary || inTabs ? '' : 'mt-12 pt-8 border-t-2 border-apex-border'}
    >
      {/* Date badge + countdown */}
      <div className="flex items-center gap-3 mb-4">
        <span className="font-mono text-[13px] font-semibold text-apex-yellow">
          {formatDateWithWeekday(event.date)}
        </span>
        {event.status === 'cancelled' && (
          <span data-testid="cancelled-badge" className="font-mono text-[11px] font-semibold px-2 py-0.5 border border-apex-red/30 text-apex-red bg-apex-red/10 uppercase">
            Odwołany
          </span>
        )}
        {event.status !== 'cancelled' && days != null && (
          <span className="font-mono text-[11px] font-semibold px-2 py-0.5 border border-apex-cyan/30 text-apex-cyan">
            {days === 0 ? 'Dziś!' : days === 1 ? 'Jutro!' : `za ${days} dni`}
          </span>
        )}
      </div>

      {inTabs
        ? !primary && <h2 className="font-sans text-base font-semibold text-apex-text-bright mb-4">{event.name}</h2>
        : (
          <Heading className={primary
            ? 'font-display font-extrabold text-[30px] md:text-[42px] tracking-[3px] uppercase text-apex-text-bright leading-tight mb-3'
            : 'font-display font-extrabold text-[22px] md:text-[28px] tracking-[2px] uppercase text-apex-text-bright leading-tight mb-3'}
          >
            {event.name}
          </Heading>
        )}

      {event.location && !inTabs && (
        <div className="flex items-center gap-2 text-apex-muted mb-5">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="flex-shrink-0" aria-hidden="true">
            <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z" />
            <circle cx="12" cy="10" r="3" />
          </svg>
          <span className="font-sans text-base">
            {event.location}
            {event.voivodeship && <span className="text-apex-dim">, {event.voivodeship}</span>}
          </span>
        </div>
      )}

      {(types.length > 0 || distances.length > 0) && (
        <div className="flex flex-wrap gap-1.5 mb-6">
          {types.map(t => (
            <span key={t} className={typeTagClass(t)}>
              {TYPE_LABELS[t] || t}
            </span>
          ))}
          {distances.map((d, i) => (
            atest.has(d)
              ? <span key={i} className={atestDistTagClass} title="Trasa z atestem PZLA">{d} ✓ atest</span>
              : <span key={i} className={distTagClass}>{d}</span>
          ))}
        </div>
      )}

      <div className="flex flex-wrap gap-3 mb-8">
        {event.status !== 'cancelled' && event.registration_url && (
          <a href={event.registration_url} target="_blank" rel="noopener noreferrer" className={BUTTON_PRIMARY}>
            Zapisy
          </a>
        )}
        {event.website && (
          <a href={event.website} target="_blank" rel="noopener noreferrer" className={BUTTON}>
            Strona wydarzenia
          </a>
        )}
        {event.regulamin_url && (
          <a href={event.regulamin_url} target="_blank" rel="noopener noreferrer" className={BUTTON}>
            Regulamin
          </a>
        )}
        {event.results_path && (
          <Link to={event.results_path} className="font-display font-bold text-[12px] tracking-widest uppercase px-6 py-2.5 border-2 border-apex-yellow text-apex-yellow hover:bg-apex-yellow hover:text-apex-ink transition-all no-underline whitespace-nowrap">
            Wyniki
          </Link>
        )}
        <StarButton eventId={event.id} labeled />
      </div>

      <EventInfoGrid event={event} />

      <div className="flex justify-end mt-4">
        <button
          data-testid="report-event-btn"
          onClick={() => onReport(event)}
          className="font-display font-bold text-[10px] tracking-widest uppercase px-4 py-2 border border-apex-border text-apex-muted hover:border-apex-text hover:text-apex-text-bright transition-all whitespace-nowrap"
        >
          Zgłoś poprawkę
        </button>
      </div>
    </section>
  )
}

/** The series' editions, newest first; the one on screen is not a link. */
// More editions than this fold the older ones under „Wszystkie edycje” (a monthly series has 10+).
const EDITIONS_SHOWN = 4

function EditionItem({ e, page }) {
  return (
    <li className={`py-1 ${e.path === page.path ? 'text-apex-text-bright font-semibold' : ''}`}>
      {e.path === page.path
        ? editionLabel(e)
        : <Link to={e.path} className="text-apex-muted hover:text-apex-yellow no-underline">{editionLabel(e)}</Link>}
      {e.isMain && <span className="text-apex-yellow"> · aktualna</span>}
    </li>
  )
}

/** The series' editions, newest first; the one on screen is not a link. */
function EditionsNav({ page }) {
  if (!page.editions || page.editions.length < 2) return null
  const all = [...page.editions].reverse()
  const fold = all.length > EDITIONS_SHOWN + 1
  const shown = fold ? all.slice(0, EDITIONS_SHOWN) : all
  // The edition on screen is always visible, also when it is an old one.
  const current = all.find(e => e.path === page.path)
  if (fold && current && !shown.includes(current)) shown.push(current)
  const rest = all.filter(e => !shown.includes(e))
  return (
    <nav data-testid="editions" className="mt-12 pt-8 border-t-2 border-apex-border" aria-label="Edycje">
      <h2 className="font-display font-extrabold text-sm tracking-widest uppercase text-apex-yellow mb-3">Edycje</h2>
      <ul className="list-none p-0 m-0 font-sans text-sm">
        {shown.map(e => <EditionItem key={e.path} e={e} page={page} />)}
      </ul>
      {rest.length > 0 && (
        <details className="mt-1">
          <summary className="cursor-pointer font-mono text-[11px] tracking-wide uppercase text-apex-muted hover:text-apex-yellow py-1 whitespace-nowrap">
            Wszystkie edycje ({all.length})
          </summary>
          <ul className="list-none p-0 m-0 font-sans text-sm">
            {rest.map(e => <EditionItem key={e.path} e={e} page={page} />)}
          </ul>
        </details>
      )}
    </nav>
  )
}

/**
 * The races of an edition as tabs: one race on screen at a time. The others stay in the
 * page, hidden, so search engines still read every race. The address keeps the tab
 * (#<race slug>), so a link can open the kids' race.
 */
function RaceTabs({ page, onReport }) {
  const tabs = raceTabLabels(page.races)
  const initial = () => {
    const hash = typeof window === 'undefined' ? '' : decodeURIComponent(window.location.hash.slice(1))
    const i = page.races.findIndex(r => raceTabId(r) === hash)
    return i >= 0 ? i : 0
  }
  const [chosen, setSelected] = useState(initial)
  // Another page, or the address's #<race> changed (a link on the page, the back button).
  useEffect(() => {
    setSelected(initial())
    const onHash = () => setSelected(initial())
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [page.path]) // eslint-disable-line react-hooks/exhaustive-deps
  // Never a frame with every panel hidden while a page with fewer races takes over.
  const selected = Math.min(chosen, page.races.length - 1)

  const select = (i) => {
    setSelected(i)
    window.history.replaceState(window.history.state, '', `${window.location.pathname}${window.location.search}#${raceTabId(page.races[i])}`)
  }
  const onKey = (e) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
    if (!step) return
    e.preventDefault()
    const i = (selected + step + tabs.length) % tabs.length
    select(i)
    document.getElementById(`race-tab-${i}`)?.focus()
  }

  return (
    <>
      <p id="race-tabs-label" className="font-mono text-[12px] tracking-wide uppercase text-apex-muted mb-2">W tej edycji: {racesCount(tabs.length)}</p>
      <div
        role="tablist"
        aria-labelledby="race-tabs-label"
        data-testid="race-tabs"
        onKeyDown={onKey}
        className="flex gap-2 overflow-x-auto mb-8 -mx-6 px-6 md:mx-0 md:px-0 pb-1"
      >
        {tabs.map((t, i) => (
          <button
            key={raceTabId(page.races[i]) || i}
            id={`race-tab-${i}`}
            type="button"
            role="tab"
            aria-selected={i === selected}
            aria-controls={`race-panel-${i}`}
            tabIndex={i === selected ? 0 : -1}
            title={t.title}
            onClick={() => select(i)}
            className={`font-display font-bold text-[14px] tracking-widest uppercase px-5 py-3 whitespace-nowrap border-2 flex-none transition-colors ${i === selected
              ? 'border-apex-yellow bg-apex-yellow text-apex-ink'
              : 'border-apex-border-mid bg-apex-surface text-apex-text-bright hover:border-apex-yellow'}`}
          >
            {t.label}
          </button>
        ))}
      </div>
      {page.races.map((race, i) => (
        <RaceBlock
          key={race.id || race.slug}
          event={race}
          primary={i === 0}
          inTabs
          panelId={`race-panel-${i}`}
          tabId={`race-tab-${i}`}
          hidden={i !== selected}
          onReport={onReport}
        />
      ))}
    </>
  )
}

/** Above the tabs: the edition's dates, the main race's name and the place. */
function PageHeader({ page, event }) {
  return (
    <>
      <div className="flex items-center gap-3 mb-4">
        <span className="font-mono text-[13px] font-semibold text-apex-yellow">{editionLabel(page)}</span>
      </div>
      <h1 className="font-display font-extrabold text-[30px] md:text-[42px] tracking-[3px] uppercase text-apex-text-bright leading-tight mb-3">
        {event.name}
      </h1>
      {event.location && (
        <div className="flex items-center gap-2 text-apex-muted mb-6">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="flex-shrink-0" aria-hidden="true">
            <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z" />
            <circle cx="12" cy="10" r="3" />
          </svg>
          <span className="font-sans text-base">
            {event.location}
            {event.voivodeship && <span className="text-apex-dim">, {event.voivodeship}</span>}
          </span>
        </div>
      )}
    </>
  )
}

export default function EventPage() {
  const { slug, edition } = useParams()
  const path = edition ? `${slug}/${edition}` : slug
  const navigate = useNavigate()
  const { isDark } = useTheme()
  // Start from the page embedded in the static file, so the first render already shows it
  // and replaces the build-time copy in #root without a loading flash.
  const [page, setPage] = useState(() => readEmbeddedPage(path))
  const [loading, setLoading] = useState(() => readEmbeddedPage(path) === null)
  const [notFound, setNotFound] = useState(false)
  const [reported, setReported] = useState(null)

  useEffect(() => {
    let cancelled = false
    async function loadPage() {
      // 1. Embedded JSON (direct hit on the static file). Remove the tag so SPA navigation
      // to another page doesn't reuse this stale embedded data.
      const embedded = readEmbeddedPage(path)
      document.getElementById('event-data')?.remove()
      if (embedded) {
        setPage(embedded)
        setNotFound(false)
        setLoading(false)
        return
      }

      setPage(null)
      setLoading(true)
      setNotFound(false)

      // 2. SPA navigation: read the page embedded in its own pre-rendered file, the same
      // record a direct hit gets (calendar_events is not readable from a browser). An old
      // per-race address answers with its new one.
      const found = await loadKalendarzPage(path).catch(() => null)
      if (cancelled) return
      if (found?.redirect) {
        navigate(found.redirect, { replace: true })
        return
      }
      if (found?.page) setPage(found.page)
      else setNotFound(true)
      setLoading(false)
    }

    loadPage()
    return () => { cancelled = true }
  }, [path, navigate])

  const event = page?.races?.[0] || null
  const today = new Date().toISOString().slice(0, 10)

  useSeo({
    title: event
      ? `${event.name} — ${formatPolishDate(event.date)} — ${event.location || ''}`
      : 'Wydarzenie',
    description: event
      ? [
          formatPolishDate(event.date),
          event.location,
          event.distances?.length ? event.distances.join(', ') : null,
          event.event_type?.length ? event.event_type.map(t => TYPE_LABELS[t] || t).join(', ') : null,
        ].filter(Boolean).join(' \u00b7 ')
      : '',
    path: page?.path || `/kalendarz/${path || ''}`,
    image: event?.slug ? `https://www.leszy.run/kalendarz/${event.slug}/og.png` : undefined,
    jsonLd: page ? buildJsonLd(page, page.races) : undefined,
    // A missing page renders this not-found state at HTTP 200: noindex keeps it from
    // reading as an indexable soft 404. A past edition's page is noindexed in the static
    // HTML (generate-event-pages.js, same rule); saying "index" here would flip it back
    // after hydration. The series page itself is always indexed.
    noindex: notFound || (page ? !pageIndexable(page, today) : false),
  })

  if (loading) {
    return (
      <>
        <Navbar />
        <main className="min-h-screen flex items-center justify-center">
          <div className="font-mono text-sm text-apex-muted animate-pulse">Ładowanie...</div>
        </main>
      </>
    )
  }

  if (notFound || !event) {
    return (
      <>
        <Navbar />
        <main className="min-h-screen flex flex-col items-center justify-center px-6">
          <h1 className="font-display font-extrabold text-2xl tracking-widest uppercase text-apex-text-bright mb-4">
            Nie znaleziono wydarzenia
          </h1>
          <p className="text-apex-muted mb-6">Wydarzenie mogło zostać usunięte lub link jest nieprawidłowy.</p>
          <Link
            to="/kalendarz"
            className="font-display font-bold text-[11px] tracking-widest uppercase px-5 py-2.5 border-2 border-apex-yellow text-apex-yellow no-underline hover:bg-apex-yellow hover:text-apex-ink transition-all"
          >
            Wróć do kalendarza
          </Link>
        </main>
      </>
    )
  }

  const main = page.editions?.find(e => e.isMain)

  return (
    <>
      <Navbar />
      <main id="main-content" className="relative">
        {/* Background logo */}
        <div className="fixed inset-0 flex items-center justify-center pointer-events-none z-0" aria-hidden="true">
          <img
            src="/logo-bez-napisu.svg"
            alt=""
            className={`w-[80vh] max-w-[90vw] h-auto ${isDark ? 'opacity-[0.04] bg-logo-dark' : 'opacity-[0.06]'}`}
            style={{ filter: isDark ? undefined : 'drop-shadow(0 0 20px rgba(45,90,39,0.1))' }}
          />
        </div>

        <div className="pt-20 md:pt-24 pb-16 px-6 max-w-[900px] mx-auto relative z-10">
          {/* Breadcrumb */}
          <nav className="mb-6" aria-label="Nawigacja okruszkowa">
            <ol className="flex items-center gap-2 font-mono text-[11px] tracking-wide text-apex-muted list-none p-0 m-0">
              <li>
                <Link to="/kalendarz" className="hover:text-apex-yellow transition-colors no-underline text-apex-muted">
                  Kalendarz
                </Link>
              </li>
              <li aria-hidden="true">/</li>
              <li className="text-apex-text-bright truncate max-w-[300px]">{event.name}</li>
            </ol>
          </nav>

          {/* Another edition than the current one: say so, and link the current one */}
          {!page.isMain && main && (
            <p data-testid="edition-notice" className="font-sans text-sm text-apex-muted border border-apex-border px-4 py-3 mb-6">
              {page.lastDate < main.edition ? 'Archiwalna edycja.' : 'Kolejna edycja.'}{' '}
              Aktualna: <Link to={main.path} className="text-apex-yellow no-underline">{editionLabel(main)}</Link>
            </p>
          )}

          {/* Promoted leszy.run events */}
          <LeszyrunBanner className="mb-8" />

          {page.races.length > 1
            ? (
              <>
                <PageHeader page={page} event={event} />
                <RaceTabs page={page} onReport={setReported} />
              </>
            )
            : <RaceBlock event={event} primary onReport={setReported} />}

          {/* Map (lazy loaded) */}
          <div className="mt-8">
            <Suspense fallback={<div className="border border-apex-border bg-apex-surface" style={{ height: 220 }} />}>
              <EventMap
                lat={event.lat}
                lng={event.lng}
                name={event.name}
                location={event.location}
              />
            </Suspense>
          </div>

          <EditionsNav page={page} />

          {/* Nearby events */}
          <NearbyEvents event={event} />
        </div>
      </main>

      {reported && <ReportEventModal event={reported} onClose={() => setReported(null)} />}
    </>
  )
}
