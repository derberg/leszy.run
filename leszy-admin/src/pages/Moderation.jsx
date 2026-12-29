import { useRef, useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { api } from '../lib/api.js'
import { useIsDesktop } from '../lib/useIsDesktop.js'
import { useDoubleTapGuard } from '../lib/useDoubleTapGuard.js'
import { useOnce } from '../lib/useOnce.js'
import { VOIVODESHIPS } from '../lib/eventFields.js'
import { splitList } from '../lib/fieldEdit.js'
import { mobileButton, mobileInput } from '../components/buttons.js'
import LoadError from '../components/LoadError.jsx'

const btnBase = 'font-display font-bold text-[11px] tracking-widest uppercase px-3 py-1.5 transition-all'
const inputClass = 'w-full bg-apex-surface border border-apex-yellow-dim text-apex-text-bright text-sm py-1.5 px-2.5 outline-none'
const labelClass = 'text-[10px] text-apex-dim uppercase mb-0.5'

// The buttons and fields of both layouts. One set of components, so a form that
// is open when a tablet is turned keeps what was typed.
const DESKTOP = {
  input: inputClass,
  label: labelClass,
  plain: `${btnBase} border border-apex-border text-apex-muted hover:text-apex-text-bright`,
  cancel: `${btnBase} border border-apex-border text-apex-muted`,
  primary: `${btnBase} bg-apex-yellow text-apex-ink hover:bg-apex-yellow-bright`,
  accent: `${btnBase} border border-apex-yellow text-apex-yellow hover:bg-apex-yellow/10`,
  danger: `${btnBase} border border-apex-red text-apex-red hover:bg-apex-red hover:text-white`,
  dangerSoft: `${btnBase} border border-apex-red/50 text-apex-red hover:bg-apex-red hover:text-white`,
  confirm: `${btnBase} bg-apex-red text-white`,
}
const MOBILE = {
  input: mobileInput,
  label: 'text-xs text-apex-text uppercase mb-1',
  plain: `${mobileButton.plain} flex-1`,
  cancel: `${mobileButton.plain} flex-1`,
  primary: `${mobileButton.primary} flex-1`,
  accent: `${mobileButton.accent} flex-1`,
  danger: `${mobileButton.danger} flex-1`,
  dangerSoft: `${mobileButton.danger} flex-1`,
  confirm: `${mobileButton.danger} flex-1 bg-apex-red/20`,
}

const EVENT_TYPES = ['uliczny', 'trail', 'ultra', 'nordic', 'ocr', 'nocny', 'charytatywny', 'dzieci']

function EditableEvent({ event, onSave, onApprove, onDelete, showSaveOnly }) {
  const [editing, setEditing] = useState(false)
  const [form, setForm] = useState({ ...event })
  const [confirmDelete, setConfirmDelete] = useState(false)
  const guard = useDoubleTapGuard()
  const isDesktop = useIsDesktop()
  const ui = isDesktop ? DESKTOP : MOBILE
  // What is typed, commas included: the parsed list alone would eat each one.
  const [distancesText, setDistancesText] = useState((event.distances || []).join(', '))

  const dateRef = useRef(null)
  const [dateError, setDateError] = useState(null)

  const set = (key, val) => setForm(f => ({ ...f, [key]: val }))

  /** @returns {Promise<boolean>} false when the form has an error and nothing was sent */
  const handleSave = async () => {
    // a half-cleared date reads as '', which would be saved as an empty one
    const badDate = Boolean(dateRef.current?.validity.badInput)
    setDateError(badDate ? 'Niepełna data' : null)
    if (badDate) return false
    const updates = {}
    if (form.name !== event.name) updates.name = form.name
    if (form.date !== event.date) updates.date = form.date
    if (form.location !== event.location) updates.location = form.location || null
    if (form.voivodeship !== event.voivodeship) updates.voivodeship = form.voivodeship || null
    if (form.registration_url !== event.registration_url) updates.registration_url = form.registration_url || null
    if (JSON.stringify(form.distances) !== JSON.stringify(event.distances)) {
      updates.distances = form.distances
    }
    if (JSON.stringify(form.event_type) !== JSON.stringify(event.event_type)) updates.event_type = form.event_type

    if (Object.keys(updates).length > 0) {
      await onSave(event.id, updates)
    }
    setEditing(false)
    return true
  }

  const toggleType = (t) => {
    const current = form.event_type || []
    set('event_type', current.includes(t) ? current.filter(x => x !== t) : [...current, t])
  }

  if (!editing) {
    return (
      <div className="bg-apex-surface border border-apex-border p-4">
        <div className={isDesktop ? 'flex justify-between items-start mb-3' : 'flex flex-col gap-3 mb-3'}>
          <div>
            <div className="font-display font-bold text-base tracking-wide uppercase text-apex-text-bright">{event.name}</div>
            <div className="text-sm text-apex-muted mt-0.5">{event.date} &middot; {event.location || '—'} &middot; {event.voivodeship || '—'}</div>
          </div>
          {/* Mobile: „Usuń” and „Anuluj” share the last cell, so no other button moves under the finger. */}
          <div className={isDesktop ? 'flex gap-2' : 'grid grid-cols-2 gap-2'}>
            {(isDesktop || !confirmDelete) && <button onClick={() => setEditing(true)} className={isDesktop ? ui.plain : `${ui.plain} order-1`}>Edytuj</button>}
            <button onClick={() => onApprove(event.id)} className={isDesktop ? ui.primary : `${ui.primary} col-span-2`}>Zatwierdź</button>
            {confirmDelete ? (
              <>
                <button onClick={() => { if (guard.tooSoon()) return; onDelete(event.id); setConfirmDelete(false) }} className={isDesktop ? ui.confirm : `${ui.confirm} order-1`}>Potwierdź</button>
                <button onClick={() => setConfirmDelete(false)} className={isDesktop ? ui.cancel : `${ui.cancel} order-2`}>Anuluj</button>
              </>
            ) : (
              <button onClick={() => { guard.asked(); setConfirmDelete(true) }} className={isDesktop ? ui.danger : `${ui.danger} order-2`}>Usuń</button>
            )}
          </div>
        </div>
        <div className={isDesktop ? 'grid grid-cols-2 md:grid-cols-4 gap-2 text-xs' : 'grid grid-cols-1 gap-2 text-sm break-words min-w-0'}>
          {event.distances?.length > 0 && <div><span className={isDesktop ? 'text-apex-dim' : 'text-apex-text'}>Dystanse:</span> <span className="text-apex-text">{event.distances.join(', ')}</span></div>}
          {event.event_type?.length > 0 && <div><span className={isDesktop ? 'text-apex-dim' : 'text-apex-text'}>Typ:</span> <span className="text-apex-text">{event.event_type.join(', ')}</span></div>}
          {event.registration_url && <div className={isDesktop ? 'col-span-2' : 'break-all'}><span className={isDesktop ? 'text-apex-dim' : 'text-apex-text'}>URL:</span> <a href={event.registration_url} target="_blank" rel="noopener" className="text-apex-cyan hover:underline">{event.registration_url}</a></div>}
          <div>
            <span className={isDesktop ? 'text-apex-dim' : 'text-apex-text'}>Geo:</span>{' '}
            {event.lat != null && event.lng != null ? (
              <a href={`https://www.google.com/maps?q=${event.lat},${event.lng}`} target="_blank" rel="noopener" className="text-apex-cyan hover:underline">
                {event.lat.toFixed(4)}, {event.lng.toFixed(4)}
              </a>
            ) : (
              <span className="text-apex-red">brak</span>
            )}
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="bg-apex-surface border border-apex-yellow-dim p-4">
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mb-4">
        <div>
          <div className={ui.label}>Nazwa</div>
          <input value={form.name || ''} onChange={e => set('name', e.target.value)} className={ui.input} />
        </div>
        <div>
          <div className={ui.label}>Data</div>
          <input type="date" ref={dateRef} value={form.date || ''} onChange={e => set('date', e.target.value)} className={ui.input} />
          {dateError && <p role="alert" className="mt-1 mb-0 text-sm text-apex-red">{dateError}</p>}
        </div>
        <div>
          <div className={ui.label}>Miasto</div>
          <input value={form.location || ''} onChange={e => set('location', e.target.value)} className={ui.input} />
        </div>
        <div>
          <div className={ui.label}>Województwo</div>
          <select value={form.voivodeship || ''} onChange={e => set('voivodeship', e.target.value)} className={`${ui.input} appearance-none cursor-pointer`}>
            <option value="">—</option>
            {VOIVODESHIPS.map(v => <option key={v} value={v}>{v}</option>)}
          </select>
        </div>
        <div>
          <div className={ui.label}>Dystanse (oddzielone przecinkami, np. "5 km, 10 km")</div>
          <input value={distancesText} onChange={e => { setDistancesText(e.target.value); set('distances', splitList(e.target.value)) }} className={ui.input} />
        </div>
        <div>
          <div className={ui.label}>Link do wydarzenia</div>
          <input type="url" value={form.registration_url || ''} onChange={e => set('registration_url', e.target.value)} className={ui.input} />
        </div>
        <div className="md:col-span-2">
          <div className={ui.label}>Typ wydarzenia</div>
          <div className="flex flex-wrap gap-1.5">
            {EVENT_TYPES.map(t => (
              <button key={t} type="button" onClick={() => toggleType(t)}
                className={`font-mono ${isDesktop ? 'text-[10px] font-semibold px-2 py-1' : 'text-sm font-semibold min-h-11 px-3'} border transition-all ${(form.event_type || []).includes(t) ? 'border-apex-cyan text-apex-cyan bg-apex-cyan/10' : 'border-apex-border text-apex-muted'}`}>
                {t}
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className={isDesktop ? 'flex gap-2' : 'flex flex-wrap gap-2'}>
        {showSaveOnly ? (
          <button onClick={handleSave} className={ui.primary}>Zapisz</button>
        ) : (
          <>
            <button onClick={handleSave} className={ui.accent}>Zapisz</button>
            <button onClick={async () => { if (await handleSave()) onApprove(event.id) }} className={ui.primary}>Zapisz i zatwierdź</button>
          </>
        )}
        <button onClick={() => { setForm({ ...event }); setDistancesText((event.distances || []).join(', ')); setDateError(null); setEditing(false) }} className={ui.cancel}>Anuluj</button>
      </div>
    </div>
  )
}

const CATEGORY_BADGES = {
  missing_feature: { label: 'Funkcja', cls: 'border-apex-cyan text-apex-cyan' },
  bug: { label: 'Błąd', cls: 'border-apex-red text-apex-red' },
  content: { label: 'Treść', cls: 'border-apex-yellow text-apex-yellow' },
  other: { label: 'Inne', cls: 'border-apex-border text-apex-muted' },
}

function getRelativeTime(dateStr) {
  const diff = Date.now() - new Date(dateStr).getTime()
  const mins = Math.floor(diff / 60000)
  if (mins < 60) return `${mins} min temu`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours} godz. temu`
  const days = Math.floor(hours / 24)
  return `${days} dni temu`
}

function FeedbackItem({ item, onReview, onDismiss, busy }) {
  const [note, setNote] = useState('')
  const isDesktop = useIsDesktop()
  const ui = isDesktop ? DESKTOP : MOBILE
  const badge = CATEGORY_BADGES[item.category] || CATEGORY_BADGES.other
  const ago = getRelativeTime(item.created_at)

  return (
    <div className={`bg-apex-surface border border-apex-border p-4${isDesktop ? '' : ' min-w-0'}`}>
      <div className="flex items-center gap-3 mb-2 flex-wrap">
        <span className={`font-mono text-[10px] font-semibold px-2 py-0.5 border ${badge.cls}`}>
          {badge.label}
        </span>
        <span className="font-mono text-[10px] text-apex-muted">{ago}</span>
        {item.profiles ? (
          <a
            href={`https://www.leszy.run/u/${item.profiles.username}`}
            target="_blank"
            rel="noopener"
            className={isDesktop ? 'font-mono text-[10px] text-apex-cyan hover:underline ml-auto' : 'font-mono text-xs text-apex-cyan break-all min-w-0'}
            title={item.profiles.email}
          >
            @{item.profiles.username}
            {item.profiles.display_name ? ` (${item.profiles.display_name})` : ''}
          </a>
        ) : item.email ? (
          <a href={`mailto:${item.email}`} className={isDesktop ? 'font-mono text-[10px] text-apex-cyan hover:underline ml-auto' : 'font-mono text-xs text-apex-cyan break-all min-w-0'}>{item.email}</a>
        ) : (
          <span className="font-mono text-[10px] text-apex-muted ml-auto">anon</span>
        )}
        {!isDesktop && item.profiles?.email && (
          <a href={`mailto:${item.profiles.email}`} className="font-mono text-xs text-apex-cyan break-all">{item.profiles.email}</a>
        )}
      </div>
      <p className={isDesktop ? 'text-sm text-apex-text mb-3 whitespace-pre-wrap' : 'text-base leading-snug text-apex-text-bright mb-3 whitespace-pre-wrap break-words'}>{item.message}</p>
      <div className={isDesktop ? 'flex items-center gap-2' : 'flex flex-wrap gap-2'}>
        <input
          type="text"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Notatka (opcjonalnie)"
          className={isDesktop ? 'flex-1 bg-apex-bg border border-apex-border text-apex-text-bright text-xs py-1.5 px-2.5 outline-none focus:border-apex-yellow-dim' : mobileInput}
        />
        <button disabled={busy} onClick={() => onReview(item.id, note)} className={ui.primary}>
          Przeczytane
        </button>
        <button disabled={busy} onClick={() => onDismiss(item.id, note)} className={ui.dangerSoft}>
          Odrzuć
        </button>
      </div>
    </div>
  )
}

export const reportsQueryKey = ['calendar-event-reports', 'pending']
export const feedbackQueryKey = ['website-feedback', 'pending']

export function useReportsQuery() {
  return useQuery({
    queryKey: reportsQueryKey,
    queryFn: () => api.get('/calendar-event-reports?status=pending'),
  })
}

export function useFeedbackQuery() {
  return useQuery({
    queryKey: feedbackQueryKey,
    queryFn: () => api.get('/website-feedback?status=pending'),
  })
}

export function ReportsTab() {
  const queryClient = useQueryClient()
  const { data, isLoading, error, refetch } = useReportsQuery()
  const isDesktop = useIsDesktop()
  const ui = isDesktop ? DESKTOP : MOBILE
  const reports = data || []
  const [editingEventId, setEditingEventId] = useState(null)
  const [saveErrors, setSaveErrors] = useState({}) // by event id: saves of two events may overlap
  const setSaveError = (eventId, message) => setSaveErrors(m => ({ ...m, [eventId]: message }))
  const { once, busy } = useOnce()

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ['calendar-events-admin'] })
    return queryClient.invalidateQueries({ queryKey: reportsQueryKey })
  }

  const updateEvent = useMutation({
    mutationFn: ({ id, updates }) => api.patch(`/calendar-events/${id}`, updates),
  })

  const acceptReport = useMutation({
    mutationFn: (id) => api.patch(`/calendar-event-reports/${id}/accept`),
  })

  const rejectReport = useMutation({
    mutationFn: (id) => api.patch(`/calendar-event-reports/${id}/reject`),
  })

  const saveReportEvent = (eventId, updates) => once(eventId, async () => {
    if (Object.keys(updates).length > 0) {
      try {
        await updateEvent.mutateAsync({ id: eventId, updates })
      } catch (e) {
        setSaveError(eventId, e.message)
        throw e // keeps the form open
      }
    }
    const eventReports = reports.filter(r => r.calendar_event_id === eventId)
    // Each report is accepted on its own: one the server refuses (an empty value, a link
    // that is not http(s)) must not leave the others pending or the panel stuck.
    const outcomes = await Promise.allSettled(eventReports.map(r => acceptReport.mutateAsync(r.id)))
    const failed = outcomes.filter(o => o.status === 'rejected')
    const refreshed = invalidate()
    if (failed.length) {
      setSaveError(eventId, failed.map(o => o.reason?.message || 'Błąd').join(' · '))
      return
    }
    setSaveError(eventId, null)
    setEditingEventId(null)
    await refreshed
  })

  const rejectReportGroup = (eventId) => once(eventId, async () => {
    const eventReports = reports.filter(r => r.calendar_event_id === eventId)
    const outcomes = await Promise.allSettled(eventReports.map(r => rejectReport.mutateAsync(r.id)))
    setSaveError(eventId, outcomes.filter(o => o.status === 'rejected').map(o => o.reason?.message || 'Błąd').join(' · ') || null)
    await invalidate()
  })

  const reportsByEvent = reports.reduce((acc, r) => {
    const eventId = r.calendar_event_id
    if (!acc[eventId]) acc[eventId] = { event: r.calendar_events, reports: [] }
    acc[eventId].reports.push(r)
    return acc
  }, {})

  if (isLoading) return <div className="text-apex-muted py-8">Ładowanie...</div>
  if (!isDesktop && error && !data) return <LoadError onRetry={refetch} />
  if (isDesktop && error) return <div className="border border-apex-red bg-apex-red/10 text-apex-red text-sm px-4 py-2">{error.message}</div>

  return (
    <div className={isDesktop ? 'space-y-4' : 'grid grid-cols-1 sm:grid-cols-2 gap-3 items-start'}>
      {Object.keys(reportsByEvent).length === 0 && <div className={`text-apex-muted py-8 text-center${isDesktop ? '' : ' col-span-full'}`}>Brak zgłoszeń do przejrzenia.</div>}
      {Object.entries(reportsByEvent).map(([eventId, { event, reports: evReports }]) => (
        <div key={eventId} className={`bg-apex-surface border border-apex-border p-4${isDesktop ? '' : ` min-w-0 ${editingEventId === eventId ? 'sm:col-span-2' : ''}`}`}>
          <div className="font-display font-bold text-sm tracking-wide uppercase mb-3">
            {event?.registration_url ? (
              <a href={event.registration_url} target="_blank" rel="noopener" className="text-apex-cyan hover:underline">{event?.name || 'Nieznane wydarzenie'}</a>
            ) : (
              <span className="text-apex-text-bright">{event?.name || 'Nieznane wydarzenie'}</span>
            )}
            <span className={`text-apex-muted font-mono text-[10px] font-normal ml-2${isDesktop ? '' : ' whitespace-nowrap'}`}>{event?.date}</span>
          </div>
          <div className="space-y-2 mb-4">
            {evReports.map(r => (
              <div key={r.id} className="border border-apex-border bg-apex-bg p-3">
                <div className="flex items-center gap-3 mb-1 flex-wrap">
                  <span className="font-mono text-[10px] font-semibold tracking-widest uppercase text-apex-yellow-dim">{r.field}</span>
                  <span className={isDesktop ? 'text-sm text-apex-muted' : 'text-base text-apex-text min-w-0 break-words [overflow-wrap:anywhere]'}>{r.old_value || '—'}</span>
                  <span className={isDesktop ? 'text-apex-dim' : 'text-apex-text'}>&rarr;</span>
                  <span className={isDesktop ? 'text-sm text-apex-text-bright' : 'text-base text-apex-text-bright min-w-0 [overflow-wrap:anywhere]'}>{r.suggested_value || '—'}</span>
                  {r.profiles ? (
                    <a
                      href={`https://www.leszy.run/u/${r.profiles.username}`}
                      target="_blank"
                      rel="noopener"
                      className={isDesktop ? 'font-mono text-[10px] text-apex-cyan hover:underline ml-auto' : 'font-mono text-xs text-apex-cyan break-all'}
                      title={r.profiles.email}
                    >
                      @{r.profiles.username}
                    </a>
                  ) : (
                    <span className="font-mono text-[10px] text-apex-muted ml-auto">anon</span>
                  )}
                  {!isDesktop && r.profiles?.email && (
                    <a href={`mailto:${r.profiles.email}`} className="font-mono text-xs text-apex-cyan break-all">{r.profiles.email}</a>
                  )}
                </div>
                {r.source_url && (
                  <div className={isDesktop ? 'text-[10px]' : 'text-sm break-all'}>
                    <span className={isDesktop ? 'text-apex-dim' : 'text-apex-text'}>Źródło: </span>
                    <a href={r.source_url} target="_blank" rel="noopener" className="text-apex-cyan hover:underline">{r.source_url}</a>
                  </div>
                )}
                {r.note && <div className={isDesktop ? 'text-[10px] text-apex-muted' : 'text-sm text-apex-text break-words'}>Notatka: {r.note}</div>}
              </div>
            ))}
          </div>

          {editingEventId === eventId && event ? (
            <EditableEvent
              event={event}
              onSave={(id, updates) => saveReportEvent(id, updates)}
              onApprove={(id) => saveReportEvent(id, {})}
              onDelete={() => { setEditingEventId(null); rejectReportGroup(eventId) }}
              showSaveOnly
            />
          ) : (
            <div className="flex gap-2">
              <button onClick={() => setEditingEventId(eventId)} className={ui.plain}>Edytuj wydarzenie</button>
              <button disabled={!isDesktop && busy.has(eventId)} onClick={() => rejectReportGroup(eventId)} className={ui.dangerSoft}>Odrzuć</button>
            </div>
          )}
          {saveErrors[eventId] && <div role="alert" className="border border-apex-red bg-apex-red/10 text-apex-red text-sm px-4 py-2 mt-3">{saveErrors[eventId]}</div>}
        </div>
      ))}
    </div>
  )
}

export function FeedbackTab({ failures }) {
  const queryClient = useQueryClient()
  const { data, isLoading, error, refetch } = useFeedbackQuery()
  const isDesktop = useIsDesktop()
  const feedback = data || []
  const { once, busy } = useOnce()

  const reviewMutation = useMutation({
    mutationFn: ({ id, adminNote }) => api.patch(`/website-feedback/${id}/review`, { admin_note: adminNote || null }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: feedbackQueryKey }),
  })

  const dismissMutation = useMutation({
    mutationFn: ({ id, adminNote }) => api.patch(`/website-feedback/${id}/dismiss`, { admin_note: adminNote || null }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: feedbackQueryKey }),
  })

  if (isLoading) return <div className="text-apex-muted py-8">Ładowanie...</div>
  if (!isDesktop && error && !data) return <LoadError onRetry={refetch} />
  if (isDesktop && error) return <div className="border border-apex-red bg-apex-red/10 text-apex-red text-sm px-4 py-2">{error.message}</div>

  const send = (id, request) => {
    failures.clear(id)
    once(id, request).catch(e => failures.report(id, feedback.find(f => f.id === id)?.message, e.message))
  }

  return (
    <div className={isDesktop ? 'space-y-3' : 'grid grid-cols-1 sm:grid-cols-2 gap-3 items-start'}>
      {feedback.length === 0 && <div className={`text-apex-muted py-8 text-center${isDesktop ? '' : ' col-span-full'}`}>Brak sugestii do przejrzenia.</div>}
      {feedback.map(f => (
        <FeedbackItem
          key={f.id}
          item={f}
          busy={!isDesktop && busy.has(f.id)}
          onReview={(id, adminNote) => send(id, () => reviewMutation.mutateAsync({ id, adminNote }))}
          onDismiss={(id, adminNote) => send(id, () => dismissMutation.mutateAsync({ id, adminNote }))}
        />
      ))}
    </div>
  )
}
