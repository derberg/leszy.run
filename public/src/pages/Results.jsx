import { useState, useEffect, useRef, useMemo } from 'react'
import { Link, useParams, useNavigate, useLocation } from 'react-router-dom'
import { useEvent } from '../hooks/useEvent.js'
import { useResultsSnapshot } from '../hooks/useResultsSnapshot.js'
import useSeo from '../hooks/useSeo.js'
import CategorySection from './CategorySection.jsx'
import NearFinish from './NearFinish.jsx'
import { nearFinishTabVisible } from '../lib/nearFinish.js'
import PartnerLogos from '../components/PartnerLogos.jsx'
import BibFinder from '../components/BibFinder.jsx'
import ResultsExportButtons from '../components/ResultsExportButtons.jsx'
import Navbar from '../components/Navbar.jsx'
import { isUnlistedEvent } from '../lib/eventListing.js'

export default function Results() {
  const { slug, categoryId } = useParams()
  const navigate = useNavigate()
  const location = useLocation()
  const { event, loading: eventLoading, error: eventError } = useEvent()
  const snapshot = useResultsSnapshot(event?.id)
  const catLoading = !snapshot
  const categories = useMemo(() => (snapshot?.categories || []).filter(c => !c.untimed), [snapshot])
  // A failed or slow request is not "no race yet": until the first snapshot
  // arrives the page must not say the race has not started, so this stays null.
  const raceRuns = snapshot?.raceRuns ?? null
  // undefined while loading, null when the event has no near-finish checkpoint
  const nearFinishCpId = snapshot ? (snapshot.checkpoints.find(c => c.is_near_finish)?.id ?? null) : undefined
  const activeTabRef = useRef(null)

  const isLiveView = location.pathname.endsWith('/live')
  const activeCategoryId = isLiveView ? null : (categoryId || null)
  const activeView = isLiveView ? 'live' : (activeCategoryId ? 'category' : 'all')

  // SEO meta tags
  const seoTitle = useMemo(() => {
    if (!event) return 'Wyniki'
    if (isLiveView) return `Blisko Mety — ${event.name}`
    if (categoryId) {
      const cat = categories.find(c => c.id === categoryId)
      return cat ? `${cat.name} — ${event.name}` : event.name
    }
    return `Wyniki — ${event.name}`
  }, [event, categories, categoryId, isLiveView])

  useSeo({
    title: seoTitle,
    description: event ? `Wyniki ${isLiveView ? 'blisko mety' : ''} — ${event.name}${event.location ? `, ${event.location}` : ''}. Pozycje, czasy, podium.` : undefined,
    noindex: isUnlistedEvent(event),
  })

  // Scroll active tab into view
  useEffect(() => {
    if (activeTabRef.current) {
      activeTabRef.current.scrollIntoView({ inline: 'nearest', block: 'nearest', behavior: 'smooth' })
    }
  }, [categoryId, categories, isLiveView])

  const isPastEvent = useMemo(() => {
    if (!event?.date) return false
    const now = new Date()
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
    return new Date(event.date + 'T00:00:00') < today
  }, [event])

  // Once the event day is over, a category that never had a run started is
  // not "awaiting" anything — it simply did not take place, so it is hidden.
  const visibleCategories = useMemo(() => {
    if (!isPastEvent || !raceRuns) return categories
    const ran = new Set(raceRuns
      .filter(r => r.status === 'active' || r.status === 'finished')
      .map(r => r.category_id))
    return categories.filter(c => ran.has(c.id))
  }, [categories, raceRuns, isPastEvent])

  const hasActiveRaces = raceRuns && raceRuns.some(r => r.status !== 'pending')

  // "Blisko Mety" exists only while a race is running: before the gun nobody can
  // have passed the checkpoint, and after the last finish there is nobody left.
  const showNearFinish = nearFinishTabVisible(raceRuns, nearFinishCpId)

  // Leave the live tab once both answers are in and it should not be shown.
  useEffect(() => {
    if (!isLiveView || raceRuns === null || nearFinishCpId === undefined) return
    if (!showNearFinish) navigate(`/events/${slug}/results`, { replace: true })
  }, [isLiveView, raceRuns, nearFinishCpId, showNearFinish, slug, navigate])

  // A direct link to a hidden category lands on the overview instead.
  useEffect(() => {
    if (catLoading || !activeCategoryId || !isPastEvent || !raceRuns) return
    if (!visibleCategories.some(c => c.id === activeCategoryId)) {
      navigate(`/events/${slug}/results`, { replace: true })
    }
  }, [catLoading, activeCategoryId, isPastEvent, raceRuns, visibleCategories, slug, navigate])

  const preRaceState = useMemo(() => {
    if (!event || hasActiveRaces || raceRuns === null) return null
    const now = new Date()
    const eventDate = new Date(event.date + 'T00:00:00')
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
    const eDay = new Date(eventDate.getFullYear(), eventDate.getMonth(), eventDate.getDate())

    if (today.getTime() === eDay.getTime()) return 'today'
    if (eDay > today) return 'countdown'
    return null
  }, [event, hasActiveRaces, raceRuns])

  const [countdown, setCountdown] = useState({ days: 0, hours: 0, minutes: 0, seconds: 0 })

  useEffect(() => {
    if (preRaceState !== 'countdown' || !event) return
    const update = () => {
      const ms = new Date(event.date + 'T08:00:00') - new Date()
      if (ms <= 0) { setCountdown({ days: 0, hours: 0, minutes: 0, seconds: 0 }); return }
      setCountdown({
        days: Math.floor(ms / 86400000),
        hours: Math.floor((ms % 86400000) / 3600000),
        minutes: Math.floor((ms % 3600000) / 60000),
        seconds: Math.floor((ms % 60000) / 1000),
      })
    }
    update()
    const id = setInterval(update, 1000)
    return () => clearInterval(id)
  }, [preRaceState, event])

  if (eventLoading) return <div className="flex items-center justify-center min-h-screen text-apex-muted">Ładowanie...</div>
  if (eventError) return <div className="flex items-center justify-center min-h-screen text-apex-red">{eventError}</div>

  const loading = catLoading || (isPastEvent && raceRuns === null)

  // The partners sit under the first podium on the page. Above the results
  // they filled the whole first screen of a phone. A view with no podium
  // (Blisko Mety, no categories) shows them at the end instead.
  const partners = event ? <PartnerLogos partners={snapshot?.partners ?? []} /> : null
  // What the export buttons save: the open category tab, else every category the page lists.
  const exportCategories = activeView === 'category'
    ? visibleCategories.filter(c => c.id === activeCategoryId)
    : visibleCategories
  const partnersUnderPodium = !loading && (activeView === 'category' || (activeView === 'all' && visibleCategories.length > 0))

  return (
    <>
      <Navbar />
      <div className="min-h-screen pt-14 bg-apex-bg text-apex-text-bright relative overflow-hidden page-watermark">
      {/* Noise overlay */}
      <div className="absolute inset-0 opacity-5 pointer-events-none" style={{
        backgroundImage: `url("data:image/svg+xml,%3Csvg viewBox='0 0 256 256' xmlns='http://www.w3.org/2000/svg'%3E%3Cfilter id='noise'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.9' numOctaves='4' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23noise)'/%3E%3C/svg%3E")`
      }} />

      <div className="relative z-10 max-w-7xl mx-auto px-4 py-6 md:px-6 md:py-10">
        <Link to={`/events/${slug}`} className="inline-block text-xs text-apex-muted uppercase tracking-wider hover:text-apex-text mb-4 md:mb-6">&larr; Powrót</Link>

        <div className="text-left md:text-center mb-5 md:mb-8">
          <div className="font-display text-3xl md:text-5xl tracking-widest uppercase text-apex-text-bright mb-1">
            {event?.name || '—'}
          </div>
          {event?.date && (
            <div className="text-apex-muted text-sm">{event.date}{event.location ? ` · ${event.location}` : ''}</div>
          )}
        </div>

        {!loading && hasActiveRaces && activeView !== 'live' && exportCategories.length > 0 && (
          <ResultsExportButtons snapshot={snapshot} event={event} slug={slug} categories={exportCategories} eventCategories={visibleCategories} isPastEvent={isPastEvent} single={activeView === 'category'} />
        )}

        {/* Pre-race countdown or event day message */}
        {preRaceState === 'countdown' && (
          <div className="text-center py-12 mb-8 border border-apex-border bg-apex-surface">
            <p className="font-mono text-[11px] font-semibold tracking-widest uppercase text-apex-yellow-dim mb-6">Do startu pozostało</p>
            <div className="flex justify-center gap-4 md:gap-6">
              {[
                [countdown.days, 'dni'],
                [countdown.hours, 'godz'],
                [countdown.minutes, 'min'],
                [countdown.seconds, 'sek'],
              ].map(([val, label], i) => (
                <div key={label} className="flex items-center gap-4 md:gap-6">
                  {i > 0 && <span className="font-mono text-2xl md:text-4xl text-apex-dim">:</span>}
                  <div className="flex flex-col items-center">
                    <span className="font-mono text-3xl md:text-5xl font-bold text-apex-yellow">{String(val).padStart(2, '0')}</span>
                    <span className="font-mono text-[9px] tracking-widest uppercase text-apex-muted mt-1">{label}</span>
                  </div>
                </div>
              ))}
            </div>
            <p className="text-apex-muted text-sm mt-6">Wyniki pojawią się tutaj na żywo w dniu zawodów.</p>
          </div>
        )}

        {preRaceState === 'today' && (
          <div className="text-center py-12 mb-8 border-2 border-apex-yellow/30 bg-apex-surface">
            <div className="font-display font-extrabold text-3xl md:text-5xl tracking-wider uppercase text-apex-yellow mb-3">
              Zaraz zaczynamy!
            </div>
            <p className="text-apex-text text-base">Wyniki pojawią się tutaj na żywo po starcie.</p>
            <span className="inline-block w-2 h-2 rounded-full bg-apex-cyan animate-pulse mt-4" />
          </div>
        )}

        {!loading && hasActiveRaces && visibleCategories.length > 0 && (
          <BibFinder eventId={event.id} categories={visibleCategories} raceRuns={raceRuns} isPastEvent={isPastEvent} />
        )}

        {/* Tab bar */}
        <div className="flex overflow-x-auto border-b border-apex-border mb-10 [&::-webkit-scrollbar]:hidden" style={{ scrollbarWidth: 'none' }}>
          {loading ? (
            <>
              {[80, 100, 70].map((w, i) => (
                <div key={i} className="shrink-0 px-5 py-3" style={{ width: w }}>
                  <div className="h-3 bg-apex-surface-2 animate-pulse" style={{ width: w - 20 }} />
                </div>
              ))}
            </>
          ) : (
            <>
              <button
                ref={activeView === 'all' ? activeTabRef : null}
                onClick={() => navigate(`/events/${slug}/results${location.search}`)}
                className={`shrink-0 px-5 py-3 text-xs font-bold tracking-widest uppercase transition-colors ${
                  activeView === 'all'
                    ? 'bg-apex-yellow-bright text-apex-ink'
                    : 'text-apex-muted hover:text-apex-text'
                }`}
              >
                Wszystkie
              </button>
              {showNearFinish && (
                <button
                  ref={activeView === 'live' ? activeTabRef : null}
                  onClick={() => navigate(`/events/${slug}/results/live${location.search}`)}
                  className={`shrink-0 px-5 py-3 text-xs font-bold tracking-widest uppercase transition-colors border-l border-apex-border ${
                    activeView === 'live'
                      ? 'bg-apex-cyan text-apex-ink'
                      : 'text-apex-muted hover:text-apex-text'
                  }`}
                >
                  {activeView !== 'live' && <span className="inline-block w-1.5 h-1.5 rounded-full bg-apex-cyan animate-pulse mr-1.5 align-middle" />}
                  Blisko Mety
                </button>
              )}
              {visibleCategories.map(cat => (
                <button
                  key={cat.id}
                  ref={activeCategoryId === cat.id ? activeTabRef : null}
                  onClick={() => navigate(`/events/${slug}/results/${cat.id}${location.search}`)}
                  className={`shrink-0 px-5 py-3 text-xs font-bold tracking-widest uppercase transition-colors border-l border-apex-border ${
                    activeCategoryId === cat.id
                      ? 'bg-apex-yellow-bright text-apex-ink'
                      : 'text-apex-muted hover:text-apex-text'
                  }`}
                >
                  {cat.name}
                </button>
              ))}
            </>
          )}
        </div>

        {/* Content */}
        {!loading && activeView === 'live' && showNearFinish && (
          <NearFinish eventId={event.id} nearFinishCheckpointId={nearFinishCpId} categories={categories} />
        )}

        {!loading && activeView === 'category' && (
          <CategorySection key={activeCategoryId} eventId={event.id} categoryId={activeCategoryId} afterPodium={partners} />
        )}

        {!loading && activeView === 'all' && (
          visibleCategories.length === 0 ? (
            <div className="text-center py-16 text-apex-muted">
              <div className="font-display text-3xl uppercase tracking-widest mb-2">Brak kategorii</div>
            </div>
          ) : (
            <div className="space-y-20">
              {visibleCategories.map((cat, i) => (
                <div key={cat.id} className="border-t border-apex-border pt-10 first:border-t-0 first:pt-0">
                  <CategorySection key={cat.id} eventId={event.id} categoryId={cat.id} afterPodium={i === 0 ? partners : null} />
                </div>
              ))}
            </div>
          )
        )}

        {!partnersUnderPodium && <div className="mt-12">{partners}</div>}
      </div>
    </div>
    </>
  )
}
