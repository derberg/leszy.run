import { useState, useEffect, useCallback, useRef } from 'react'
import { useSearchParams, Link } from 'react-router-dom'
import { loadCalendarEvents, filterCalendarEvents, hasCertifiedDistance } from '../lib/calendarData.js'
import Navbar from '../components/Navbar.jsx'
import FilterBar from '../components/FilterBar.jsx'
import EventRow from '../components/EventRow.jsx'
import MapView from '../components/MapView.jsx'
import CalendarGrid from '../components/CalendarGrid.jsx'
import CalendarDetailPanel from '../components/CalendarDetailPanel.jsx'
import LeszyrunBanner from '../components/LeszyrunBanner.jsx'
import useTheme from '../hooks/useTheme.js'
import useSeo from '../hooks/useSeo.js'
import useAuth, { refreshUser } from '../hooks/useAuth.js'
import { clubFilterStatus } from '../lib/clubFilter.js'
import useFavorites, { clearFavoritesCache, refreshFavorites } from '../hooks/useFavorites.js'
import { haversineKm } from '../lib/haversine.js'
import FeedbackModal from '../components/FeedbackModal.jsx'
import { dedup } from '../lib/calendarDedup.js'

const PAGE_SIZE = 50

function toLocalDateStr(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

// DB stores distances as raw strings: "5 km", "21.1 km", "600m", "200 m", "Maraton",
// "12h" (time-based), "400 metrów", or bare numbers like "10". Returns meters or NaN.
function parseDistanceToMeters(d) {
  if (!d || typeof d !== 'string') return NaN
  const s = d.toLowerCase().trim()
  if (/\d\s*h(\b|$)/.test(s)) return NaN
  if (s.includes('półmaraton') || s.includes('polmaraton')) return 21097
  if (s.includes('maraton')) return 42195
  const match = s.match(/[0-9]+([.,][0-9]+)?/)
  if (!match) return NaN
  const num = parseFloat(match[0].replace(',', '.'))
  if (isNaN(num)) return NaN
  if (/km|kilometr/.test(s)) return Math.round(num * 1000)
  if (/\d\s*m\b|metr/.test(s)) return Math.round(num)
  return Math.round(num * 1000)
}

function getDateRange(timeRange) {
  const now = new Date()
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  let end = null

  // "after-YYYY-MM" — from that month onwards, no end
  if (timeRange.startsWith('after-') && timeRange !== 'after') {
    const parts = timeRange.split('-')
    const year = parseInt(parts[1], 10)
    const month = parseInt(parts[2], 10) - 1
    return [toLocalDateStr(new Date(year, month, 1)), null]
  }

  switch (timeRange) {
    case 'week': end = new Date(start); end.setDate(end.getDate() + 7); break
    case 'month': end = new Date(start.getFullYear(), start.getMonth() + 1, 0); break
    case 'next-month': {
      const nextStart = new Date(start.getFullYear(), start.getMonth() + 1, 1)
      const nextEnd = new Date(nextStart.getFullYear(), nextStart.getMonth() + 1, 0)
      return [toLocalDateStr(nextStart), toLocalDateStr(nextEnd)]
    }
    case 'year': end = new Date(start.getFullYear(), 11, 31); break
    case 'next-year': {
      const nextYearStart = new Date(start.getFullYear() + 1, 0, 1)
      const nextYearEnd = new Date(start.getFullYear() + 1, 11, 31)
      return [toLocalDateStr(nextYearStart), toLocalDateStr(nextYearEnd)]
    }
    default: break
  }

  return [
    toLocalDateStr(start),
    end ? toLocalDateStr(end) : null,
  ]
}

// "Dodane" filter → earliest calendar_events.created_at to accept, as an ISO
// timestamp for Supabase. Anchored to LOCAL MIDNIGHT rather than "now minus N
// hours" so the result set doesn't quietly shift as the day goes on.
//   '7d' | '14d' | '30d' | '90d' → midnight N days ago
//   'since-YYYY-MM-DD'           → midnight of that day
//   '' / unparseable             → null (no filter)
function getAddedSince(added) {
  if (!added) return null

  if (added.startsWith('since-')) {
    const [y, m, d] = added.slice(6).split('-').map(Number)
    if (!y || !m || !d) return null
    return new Date(y, m - 1, d).toISOString()
  }

  const days = added.match(/^(\d+)d$/)
  if (!days) return null
  const now = new Date()
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - Number(days[1])).toISOString()
}

const hintLink = 'text-apex-yellow underline'
const CLUB_FILTER_HINTS = {
  login: <><Link to={`/login?from=${encodeURIComponent('/kalendarz?club')}`} className={hintLink}>Zaloguj się</Link>, aby zobaczyć biegi obserwowane w Twoim klubie.</>,
  'no-club': <>Nie należysz jeszcze do klubu. <Link to="/profil/klub" className={hintLink}>Załóż klub lub dołącz</Link>, aby zobaczyć biegi obserwowane przez klubowiczów.</>,
  empty: <>Nikt inny z Twojego klubu nie obserwuje jeszcze żadnego biegu. <Link to="/profil/klub" className={hintLink}>Zaproś klubowiczów</Link>.</>,
  error: <>Nie udało się pobrać biegów Twojego klubu. Odśwież stronę.</>,
}

export default function Kalendarz() {
  useSeo({
    title: 'Kalendarz biegów w Polsce',
    description: 'Przeglądaj setki biegów, marszów nordic walking i wydarzeń sportowych z całej Polski. Filtruj po regionie, dystansie, typie i dacie.',
    path: '/kalendarz',
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'CollectionPage',
      name: 'Kalendarz biegów w Polsce',
      description: 'Agregowany kalendarz wszystkich biegów i wydarzeń sportowych w Polsce.',
      url: 'https://www.leszy.run/kalendarz',
      isPartOf: { '@id': 'https://www.leszy.run/#website' },
    },
  })

  const [searchParams, setSearchParams] = useSearchParams()
  const [events, setEvents] = useState([])
  const [allFilteredEvents, setAllFilteredEvents] = useState([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [view, setView] = useState(searchParams.get('view') || 'list')
  const [page, setPage] = useState(parseInt(searchParams.get('page') || '1', 10))
  const debounceRef = useRef(null)

  const { user, loading: authLoading } = useAuth()
  const { clubCounts, ready: favoritesReady, failed: favoritesFailed } = useFavorites()
  const [clubOnly, setClubOnly] = useState(searchParams.has('club'))
  // The cached user is up to a day old, and a club may have let them in since: ask once
  // before saying they are in no club.
  const [clubCheck, setClubCheck] = useState('idle')
  const clubFilter = clubFilterStatus({
    requested: clubOnly, authLoading, user, clubCheck, favoritesReady, favoritesFailed,
    hasClubStars: Object.keys(clubCounts).length > 0,
  })
  const mustCheckClub = clubOnly && !authLoading && !!user && !user.club && clubCheck === 'idle'
  useEffect(() => {
    if (!mustCheckClub) return
    setClubCheck('running')
    refreshUser()
      .then((u) => {
        if (!u?.club) return null
        clearFavoritesCache() // read before they were in the club
        return refreshFavorites()
      })
      .catch(() => {})
      .finally(() => setClubCheck('done'))
  }, [mustCheckClub])

  const [userLocation, setUserLocation] = useState(() => {
    const stored = sessionStorage.getItem('leszy_location')
    return stored ? JSON.parse(stored) : null
  })
  const [radius, setRadius] = useState(parseInt(searchParams.get('r') || '50', 10))
  const [locationError, setLocationError] = useState(null)
  const [autoExpanded, setAutoExpanded] = useState(false)

  const [calendarMonth, setCalendarMonth] = useState(() => new Date())
  const [selectedDate, setSelectedDate] = useState(null)
  const detailPanelRef = useRef(null)

  const [showFeedback, setShowFeedback] = useState(false)

  const [filters, setFilters] = useState({
    search: searchParams.get('q') || '',
    type: searchParams.get('type') ? searchParams.get('type').split(',') : [],
    voivodeship: searchParams.get('region') ? searchParams.get('region').split(',') : [],
    distance: searchParams.get('dist') ? searchParams.get('dist').split(',') : [],
    timeRange: searchParams.get('when') || '',
    price: searchParams.get('price') || '',
    added: searchParams.get('added') || '',
    atest: searchParams.get('atest') === '1',
  })

  const handleLocationRequest = useCallback(() => {
    if (!navigator.geolocation) {
      setLocationError('Twoja przeglądarka nie obsługuje geolokalizacji')
      return
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const loc = { lat: pos.coords.latitude, lng: pos.coords.longitude }
        setUserLocation(loc)
        sessionStorage.setItem('leszy_location', JSON.stringify(loc))
        setLocationError(null)
        setPage(1)
      },
      () => {
        setLocationError('Nie udało się pobrać lokalizacji')
        setTimeout(() => setLocationError(null), 4000)
      },
      { enableHighAccuracy: false, timeout: 10000 }
    )
  }, [])

  const handleLocationClear = useCallback(() => {
    setUserLocation(null)
    sessionStorage.removeItem('leszy_location')
    setPage(1)
  }, [])

  const [rawData, setRawData] = useState({ data: [], count: 0 })

  // Every race comes from one static file written at build time (lib/calendarData.js);
  // these are the filters Supabase used to apply. Nothing here queries the database.
  const fetchRun = useRef(0)
  const fetchEvents = useCallback(async () => {
    const run = ++fetchRun.current
    setLoading(true)
    if (clubFilter === 'pending') return
    try {
      const all = await loadCalendarEvents()
      if (run !== fetchRun.current) return // the filters changed meanwhile
      const [startDate, endDate] = getDateRange(filters.timeRange)
      const data = filterCalendarEvents(all, {
        startDate,
        endDate,
        addedSince: getAddedSince(filters.added),
        search: filters.search,
        types: filters.type,
        voivodeships: filters.voivodeship,
        ids: clubFilter === 'on' || clubFilter === 'empty' ? Object.keys(clubCounts) : null,
      })
      const deduped = dedup(data)
      setRawData({ data: deduped, count: deduped.length })
    } catch (err) {
      if (run !== fetchRun.current) return
      console.error('Calendar fetch failed:', err)
      setRawData({ data: [], count: 0 })
    }
    setLoading(false)
  }, [filters, clubFilter, clubCounts])

  useEffect(() => { fetchEvents() }, [fetchEvents])

  // Client-side filtering — re-runs instantly when radius/distance/price/page change
  useEffect(() => {
    let filteredData = rawData.data
    if (filteredData.length === 0 && rawData.count === 0) {
      setEvents([])
      setAllFilteredEvents([])
      setTotal(0)
      return
    }

    let isAutoExpanded = false
    if (userLocation && filteredData.length > 0) {
      filteredData = filteredData
        .filter(e => e.lat && e.lng)
        .map(e => ({
          ...e,
          distanceKm: Math.round(haversineKm(userLocation.lat, userLocation.lng, Number(e.lat), Number(e.lng)))
        }))

      let nearby = filteredData.filter(e => e.distanceKm <= radius)

      if (nearby.length === 0 && filteredData.length > 0) {
        nearby = [...filteredData].sort((a, b) => a.distanceKm - b.distanceKm).slice(0, 5)
        isAutoExpanded = true
      }

      filteredData = nearby.sort((a, b) => a.date.localeCompare(b.date) || a.distanceKm - b.distanceKm)
    }

    setAutoExpanded(isAutoExpanded)

    const ranges = filters.distance.map(r => r.split('-').map(Number))
    const inRange = (d) => {
      const m = parseDistanceToMeters(d)
      if (isNaN(m)) return false
      return ranges.some(([minDist, maxDist]) => m >= minDist && m <= maxDist)
    }
    if (filters.distance.length > 0 && filteredData.length > 0) {
      filteredData = filteredData.filter(e => (e.distances || []).some(inRange))
    }

    if (filters.atest && filteredData.length > 0) {
      filteredData = filteredData.filter(e => hasCertifiedDistance(e, ranges.length ? inRange : undefined))
    }

    if (filters.price && filteredData.length > 0) {
      if (filters.price === 'free') {
        filteredData = filteredData.filter(e =>
          e.price_from === 0 || (e.price_from == null && e.price_to === 0)
        )
      } else {
        const maxPrice = parseInt(filters.price.split('-')[1], 10)
        filteredData = filteredData.filter(e => {
          if (e.price_from == null && e.price_to == null) return false
          const lowest = e.price_from ?? e.price_to
          return lowest <= maxPrice
        })
      }
    }

    // The whole filtered set is in memory: the list shows one page, the calendar grid and
    // the map show everything.
    setAllFilteredEvents(filteredData)
    setTotal(filteredData.length)
    if (view === 'list') {
      const from = (page - 1) * PAGE_SIZE
      setEvents(filteredData.slice(from, from + PAGE_SIZE))
    } else {
      setEvents(filteredData)
    }
  }, [rawData, radius, filters.distance, filters.price, filters.atest, page, userLocation, view])

  // Sync filters to URL
  useEffect(() => {
    const params = new URLSearchParams()
    if (filters.search) params.set('q', filters.search)
    if (filters.type.length) params.set('type', filters.type.join(','))
    if (filters.voivodeship.length) params.set('region', filters.voivodeship.join(','))
    if (filters.distance.length) params.set('dist', filters.distance.join(','))
    if (filters.timeRange) params.set('when', filters.timeRange)
    if (filters.price) params.set('price', filters.price)
    if (filters.added) params.set('added', filters.added)
    if (filters.atest) params.set('atest', '1')
    if (clubOnly) params.set('club', '')
    if (view !== 'list') params.set('view', view)
    if (userLocation && radius !== 50) params.set('r', String(radius))
    if (page > 1) params.set('page', String(page))
    setSearchParams(params, { replace: true })
  }, [filters, clubOnly, view, page, radius, userLocation, setSearchParams])

  // Debounced filter change
  const handleFilterChange = (newFilters) => {
    setFilters(newFilters)
    setPage(1)
    setSelectedDate(null)
  }

  const handleSelectDate = (dateStr) => {
    setSelectedDate(prev => prev === dateStr ? null : dateStr)
  }

  // Group events by month
  const grouped = events.reduce((acc, ev) => {
    const d = new Date(ev.date)
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
    const label = d.toLocaleDateString('pl-PL', { month: 'long', year: 'numeric' })
    if (!acc[key]) acc[key] = { label, events: [] }
    acc[key].events.push(ev)
    return acc
  }, {})

  const selectedDateEvents = selectedDate
    ? events.filter(ev => ev.date === selectedDate)
    : []

  const totalPages = Math.ceil(total / PAGE_SIZE)

  const { isDark } = useTheme()

  return (
    <>
      <Navbar />
      <main id="main-content" className="relative">
        {/* Background logo */}
        <div className="fixed inset-0 flex items-center justify-center pointer-events-none z-0" aria-hidden="true">
          <img
            src="/logo-bez-napisu.svg"
            alt=""
            fetchPriority="high"
            className={`w-[80vh] max-w-[90vw] h-auto ${isDark ? 'opacity-[0.04] bg-logo-dark' : 'opacity-[0.06]'}`}
            style={{ filter: isDark ? undefined : 'drop-shadow(0 0 20px rgba(45,90,39,0.1))' }}
          />
        </div>
        <div className="pt-20 md:pt-20 pb-8 px-6 max-w-[1200px] mx-auto relative z-10">
          <div className="flex justify-between items-start">
            <div>
              <p className="font-mono text-[11px] font-semibold tracking-widest uppercase text-apex-yellow-dim mb-2">Kalendarz biegów</p>
              <h1 className="font-display font-extrabold text-3xl md:text-5xl tracking-wider uppercase text-apex-text-bright mb-2">Wszystkie wydarzenia w Polsce</h1>
              <p className="text-base text-apex-text max-w-[600px]">Setki biegów, marszów nordic walking i wydarzeń sportowych z całej Polski.</p>
            </div>
            <div className="hidden md:flex gap-2 flex-shrink-0 mt-1">
              <button onClick={() => setShowFeedback(true)} className="font-display font-bold text-[11px] tracking-widest uppercase px-4 py-2.5 border-2 border-apex-border text-apex-muted hover:border-apex-text hover:text-apex-text-bright transition-all">
                Pomóż ulepszyć
              </button>
              <Link to="/kalendarz/dodaj" className="font-display font-bold text-[11px] tracking-widest uppercase px-4 py-2.5 border-2 border-apex-yellow text-apex-yellow hover:bg-apex-yellow hover:text-apex-ink transition-all">
                + Dodaj wydarzenie
              </Link>
            </div>
          </div>
        </div>

        <LeszyrunBanner />

        <FilterBar
          filters={filters}
          onChange={handleFilterChange}
          view={view}
          onViewChange={setView}
          userLocation={userLocation}
          radius={radius}
          onLocationRequest={handleLocationRequest}
          onLocationClear={handleLocationClear}
          onRadiusChange={setRadius}
        />

        {locationError && (
          <div className="max-w-[1200px] mx-auto px-6 mt-2">
            <div className="bg-red-500/10 border border-red-500/30 text-red-400 font-sans text-sm px-4 py-2.5">
              {locationError}
            </div>
          </div>
        )}

        <div className="max-w-[1200px] mx-auto px-6 pt-4 pb-2 flex justify-between items-center">
          <span className="font-mono text-xs text-apex-muted tracking-wide">
            Znaleziono <strong className="text-apex-yellow">{total}</strong> wydarzeń
          </span>
          {user?.club && (
            <button
              data-testid="club-filter-toggle"
              onClick={() => { setClubOnly((v) => !v); setPage(1); setSelectedDate(null) }}
              disabled={!favoritesReady}
              className={`font-mono text-[10px] px-2 py-1 border transition-all ${clubOnly ? 'border-apex-yellow text-apex-yellow' : 'border-apex-border text-apex-muted hover:border-apex-yellow/40'}`}
            >
              ★ Obserwowane w moim klubie
            </button>
          )}
        </div>

        {CLUB_FILTER_HINTS[clubFilter] && (
          <div className="max-w-[1200px] mx-auto px-6 pb-2">
            <p data-testid="club-filter-hint" className="font-sans text-sm text-apex-text">{CLUB_FILTER_HINTS[clubFilter]}</p>
          </div>
        )}

        {autoExpanded && userLocation && (
          <div className="max-w-[1200px] mx-auto px-6 mt-2">
            <div className="bg-apex-yellow/10 border border-apex-yellow/30 text-apex-yellow font-sans text-sm px-4 py-2.5">
              Brak wydarzeń w promieniu {radius} km — pokazujemy 5 najbliższych
            </div>
          </div>
        )}

        {view === 'list' ? (
          <div className="max-w-[1200px] mx-auto px-6 pb-16">
            {loading && <div className="text-apex-muted py-8">Ładowanie...</div>}

            {!loading && Object.entries(grouped).map(([key, group]) => (
              <div key={key} className="mb-2">
                <h2 className="font-display font-bold text-base tracking-widest uppercase text-apex-yellow-dim py-5 border-b border-apex-border mb-0.5">
                  {group.label}
                </h2>
                {group.events.map(ev => <EventRow key={ev.id} event={ev} />)}
              </div>
            ))}

            {!loading && events.length === 0 && (
              <div className="text-apex-muted py-12 text-center">Brak wydarzeń dla wybranych filtrów.</div>
            )}

            {totalPages > 1 && (
              <div className="flex justify-center gap-1 pt-8">
                {page > 1 && (
                  <button onClick={() => setPage(page - 1)}
                    className="font-mono text-[13px] px-3.5 py-2 border bg-apex-surface border-apex-border text-apex-muted hover:border-apex-border-mid hover:text-apex-text-bright transition-all">
                    &larr;
                  </button>
                )}
                {Array.from({ length: Math.min(totalPages, 7) }, (_, i) => {
                  let p
                  if (totalPages <= 7) {
                    p = i + 1
                  } else if (page <= 4) {
                    p = i + 1
                  } else if (page >= totalPages - 3) {
                    p = totalPages - 6 + i
                  } else {
                    p = page - 3 + i
                  }
                  return (
                    <button key={p} onClick={() => setPage(p)}
                      className={`font-mono text-[13px] px-3.5 py-2 border transition-all ${p === page ? 'bg-apex-yellow text-apex-ink border-apex-yellow' : 'bg-apex-surface border-apex-border text-apex-muted hover:border-apex-border-mid hover:text-apex-text-bright'}`}>
                      {p}
                    </button>
                  )
                })}
                {page < totalPages && (
                  <button onClick={() => setPage(page + 1)}
                    className="font-mono text-[13px] px-3.5 py-2 border bg-apex-surface border-apex-border text-apex-muted hover:border-apex-border-mid hover:text-apex-text-bright transition-all">
                    &rarr;
                  </button>
                )}
              </div>
            )}
          </div>
        ) : view === 'calendar' ? (
          <div className="max-w-[1200px] mx-auto px-6 pb-16">
            {loading && <div className="text-apex-muted py-8">Ładowanie...</div>}
            {!loading && (
              <>
                <CalendarGrid
                  events={events}
                  selectedDate={selectedDate}
                  onSelectDate={handleSelectDate}
                  currentMonth={calendarMonth}
                  onMonthChange={setCalendarMonth}
                />
                {selectedDate && selectedDateEvents.length > 0 && (
                  <CalendarDetailPanel
                    ref={detailPanelRef}
                    date={selectedDate}
                    events={selectedDateEvents}
                  />
                )}
              </>
            )}
            {!loading && events.length === 0 && (
              <div className="text-apex-muted py-12 text-center">Brak wydarzeń dla wybranych filtrów.</div>
            )}
          </div>
        ) : (
          <MapView events={allFilteredEvents} userLocation={userLocation} radius={radius} />
        )}
      </main>
      {showFeedback && <FeedbackModal onClose={() => setShowFeedback(false)} />}
    </>
  )
}
