import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { API_URL as API } from '../lib/apiOrigin.js'
import { useIsDesktop } from '../lib/useIsDesktop.js'
import LoadError from '../components/LoadError.jsx'

// Growth at a glance: totals now, then the same figures month by month
// (Warsaw months, newest first) from GET /api/admin/stats.

const METRICS = [
  { key: 'users', total: 'users', label: 'Nowe konta',
    hint: 'Konta założone w miesiącu. Łącznie: konta, które nie zostały usunięte.' },
  { key: 'onboarded', total: 'onboarded', label: 'Z profilem',
    hint: 'Konta z wybraną nazwą użytkownika, czyli po onboardingu i akceptacji regulaminu. Liczone w miesiącu założenia konta.' },
  { key: 'clubs', total: 'clubs', label: 'Kluby', opensClubs: true,
    hint: 'Kluby założone w miesiącu.' },
  { key: 'clubJoins', total: 'clubMembers', label: 'Dołączenia do klubów', totalLabel: 'Członkowie klubów', opensClubs: true,
    hint: 'W miesiącu: dołączenia do klubów, bez założycieli, także osób, które potem odeszły. Łącznie: aktywni członkowie razem z właścicielami.' },
  { key: 'favorites', total: 'favorites', label: 'Gwiazdki',
    hint: 'Obserwowane biegi: gwiazdki w kalendarzu, także te dodane automatycznie po zapisie.' },
  { key: 'registrationEvents', total: 'registrationEvents', label: 'Wydarzenia z zapisami',
    hint: 'Wydarzenia z zapisami przez LESZY.RUN, liczone w miesiącu publikacji.' },
  { key: 'registrations', total: 'registrations', label: 'Zapisy',
    hint: 'Potwierdzone zapisy (opłacone lub darmowe) według dnia zapisu. Każdy członek drużyny liczy się osobno.' },
  { key: 'paidOrders', total: 'paidOrders', label: 'Opłacone zamówienia',
    hint: 'Zamówienia z wpłatą, według dnia wpłaty, bez zwróconych w całości. Także testowe.' },
  { key: 'paidAmount', total: 'paidAmount', label: 'Wpłaty', money: true,
    hint: 'Pieniądze, które zostały u organizatorów: wpłaty minus zwroty, w miesiącu wpłaty.' },
  { key: 'refundAmount', total: 'refundAmount', label: 'Zwroty', money: true,
    hint: 'Przyjęte przez dpay zwroty, w miesiącu zwrotu. Nie są wliczone w wpłaty.' },
]

const MONTH_LABEL = new Intl.DateTimeFormat('pl-PL', { month: 'long', year: 'numeric', timeZone: 'UTC' })
const monthLabel = (ym) => MONTH_LABEL.format(new Date(`${ym}-01T00:00:00Z`))
const pln = (grosze) => `${(grosze / 100).toLocaleString('pl-PL', { minimumFractionDigits: 0, maximumFractionDigits: 2 })} zł`
const fmt = (m, v) => (m.money ? pln(v) : v.toLocaleString('pl-PL'))

// Hover (or tap) a label to read what it counts. Fixed position, so the
// table's overflow container cannot clip it. `hoverOnly` leaves a mouse click to
// the button around it.
function Tip({ text, children, align = 'left', hoverOnly = false }) {
  const [pos, setPos] = useState(null)
  const label = useRef(null)
  const pointer = useRef('mouse') // what is pressing: a click does not say so in every browser
  const show = (e) => {
    const r = e.currentTarget.getBoundingClientRect()
    const width = 256
    const left = align === 'right' ? r.right - width : r.left
    setPos({ top: r.bottom + 6, left: Math.max(8, Math.min(left, window.innerWidth - width - 8)) })
  }
  // A finger has no hover to leave: the next touch elsewhere or a scroll closes
  // the tip. A touch on the label itself is left to its click, which toggles.
  useEffect(() => {
    if (!pos) return
    const onLabel = (target) => label.current?.contains(target) && !target.closest('[role=tooltip]')
    const close = (e) => {
      if (e.type === 'scroll' ? pointer.current !== 'mouse' : e.pointerType !== 'mouse' && !onLabel(e.target)) setPos(null)
    }
    document.addEventListener('pointerdown', close, true)
    document.addEventListener('scroll', close, true)
    return () => {
      document.removeEventListener('pointerdown', close, true)
      document.removeEventListener('scroll', close, true)
    }
  }, [pos])
  return (
    <span
      ref={label}
      className={`${hoverOnly ? '' : 'cursor-help'} underline decoration-dotted decoration-apex-dim underline-offset-4`}
      onPointerEnter={(e) => { if (e.pointerType === 'mouse') show(e) }}
      onPointerLeave={(e) => { if (e.pointerType === 'mouse') setPos(null) }}
      onPointerDown={(e) => { pointer.current = e.pointerType }}
      onClick={(e) => {
        if (hoverOnly && pointer.current === 'mouse') return
        e.stopPropagation() // under a finger the rest of the club tile opens the list
        if (pos) setPos(null)
        else show(e)
      }}
    >
      {children}
      {pos && (
        <span
          role="tooltip"
          style={{ top: pos.top, left: pos.left, width: 256 }}
          className="fixed z-50 block border border-apex-border-bright bg-apex-surface-2 px-3 py-2 font-sans text-xs normal-case tracking-normal font-normal text-apex-text text-left whitespace-normal shadow-lg"
        >
          {text}
        </span>
      )}
    </span>
  )
}

function Delta({ now, before }) {
  if (now === before) return null
  const up = now > before
  return (
    <span className={`font-mono text-[10px] ml-1.5 ${up ? 'text-apex-yellow' : 'text-apex-red'}`}>
      {up ? '▲' : '▼'}
    </span>
  )
}

const DAY_LABEL = new Intl.DateTimeFormat('pl-PL', { day: 'numeric', month: 'short', timeZone: 'UTC' })
const dayLabel = (d) => DAY_LABEL.format(new Date(`${d}T00:00:00Z`))

// SendGrid's quota for the current cycle, from GET /api/admin/stats/email.
// Its own query: a SendGrid failure shows here and nowhere else.
function EmailQuota() {
  const { data: q, isLoading, error } = useQuery({
    queryKey: ['admin-stats-email'],
    // One retry: a hanging SendGrid waits out the backend's 8 s timeout each try.
    retry: 1,
    queryFn: async () => {
      const res = await fetch(`${API}/api/admin/stats/email`)
      const body = await res.json()
      if (!res.ok) throw new Error(body.error || 'Nie udało się pobrać limitu e-maili')
      return body.data
    },
  })
  const title = (
    <div className="font-display font-bold text-[11px] tracking-widest uppercase text-apex-muted">
      <Tip text="Wszystkie e-maile wysłane przez konto SendGrid w bieżącym cyklu rozliczeniowym: zapisy, logowanie, alerty.">E-maile (SendGrid)</Tip>
    </div>
  )
  if (isLoading) return <div className="h-[86px] border border-apex-border bg-apex-surface animate-pulse mb-8" />
  if (error) {
    return (
      <div className="border border-apex-border bg-apex-surface p-3 mb-8">
        {title}
        <p className="text-apex-red font-mono text-sm mt-1">{error.message}</p>
      </div>
    )
  }
  const share = q.total ? Math.min(1, q.used / q.total) : 0
  const low = q.total && q.remain / q.total < 0.1
  return (
    <div className="border border-apex-border bg-apex-surface p-3 mb-8">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        {title}
        {q.lastReset && q.nextReset && (
          <div className="font-mono text-[11px] text-apex-muted">
            cykl od {dayLabel(q.lastReset)} · reset {dayLabel(q.nextReset)}
          </div>
        )}
      </div>
      <div className="flex flex-wrap gap-x-8 gap-y-1 mt-1">
        <div>
          <span className="font-mono text-2xl text-apex-text-bright">{q.used.toLocaleString('pl-PL')}</span>
          <span className="font-mono text-[11px] text-apex-muted ml-2">wysłane</span>
        </div>
        <div>
          <span className={`font-mono text-2xl ${low ? 'text-apex-red' : 'text-apex-yellow'}`}>{q.remain.toLocaleString('pl-PL')}</span>
          <span className="font-mono text-[11px] text-apex-muted ml-2">zostało z {q.total.toLocaleString('pl-PL')}</span>
        </div>
        {q.overage > 0 && (
          <div>
            <span className="font-mono text-2xl text-apex-red">{q.overage.toLocaleString('pl-PL')}</span>
            <span className="font-mono text-[11px] text-apex-muted ml-2">ponad limit</span>
          </div>
        )}
      </div>
      <div className="h-1 bg-apex-border mt-2">
        <div className={`h-1 ${low ? 'bg-apex-red' : 'bg-apex-yellow'}`} style={{ width: `${share * 100}%` }} />
      </div>
    </div>
  )
}

const DATE_LABEL = new Intl.DateTimeFormat('pl-PL', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Europe/Warsaw' })
const dateLabel = (ts) => (ts ? DATE_LABEL.format(new Date(ts)) : '')
const ROLE_LABEL = { owner: 'właściciel', admin: 'admin', member: 'członek' }

function Person({ name, username }) {
  return (
    <>
      <span className="text-apex-text-bright mr-1.5">{name}</span>
      {username && username !== name && <span className="inline-block font-mono text-xs text-apex-muted">@{username}</span>}
    </>
  )
}

// Every club with its founder and members, from GET /api/admin/stats/clubs.
// Loaded only when a club tile is opened.
function ClubDetails() {
  const { data: clubs, isLoading, error } = useQuery({
    queryKey: ['admin-stats-clubs'],
    queryFn: async () => {
      const res = await fetch(`${API}/api/admin/stats/clubs`)
      const body = await res.json()
      if (!res.ok) throw new Error(body.error || 'Nie udało się pobrać klubów')
      return body.data
    },
  })
  if (isLoading) return <div className="h-40 border border-apex-border bg-apex-surface animate-pulse mb-8" />
  if (error) return <p className="text-apex-red font-mono text-sm mb-8">{error.message}</p>
  return (
    <section id="club-details" className="border border-apex-border divide-y divide-apex-border mb-8">
      {clubs.length === 0 && <p className="p-3 text-sm text-apex-muted">Brak klubów</p>}
      {clubs.map((c) => (
        <div key={c.id} className="p-3 grid md:grid-cols-2 gap-x-6 gap-y-3 text-sm">
          <div className="min-w-0">
            <h3 className="font-bold text-base text-apex-text-bright break-words">{c.name}</h3>
            <div className="mt-1 text-apex-muted">
              Założyciel: {c.founder ? <Person {...c.founder} /> : 'nieznany'}
            </div>
            <div className="text-apex-muted">Założony: <span className="text-apex-text">{dateLabel(c.createdAt)}</span></div>
          </div>
          <div className="min-w-0">
            <div className="text-apex-muted">Członkowie: <span className="font-mono text-apex-yellow">{c.memberCount}</span></div>
            <ul className="mt-1 space-y-1">
              {c.members.map((m) => (
                <li key={m.id} className="flex flex-wrap items-baseline justify-between gap-x-3">
                  <span className="min-w-0 max-w-full break-words"><Person {...m} /></span>
                  <span className="font-mono text-[11px] text-apex-muted whitespace-nowrap">
                    {m.status === 'pending' ? 'oczekuje' : `${ROLE_LABEL[m.role]} · ${dateLabel(m.joinedAt)}`}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      ))}
    </section>
  )
}

export default function StatsPage() {
  const isDesktop = useIsDesktop()
  const [clubsOpen, setClubsOpen] = useState(false)
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['admin-stats'],
    queryFn: async () => {
      const res = await fetch(`${API}/api/admin/stats?months=12`)
      const body = await res.json()
      if (!res.ok) throw new Error(body.error || 'Nie udało się pobrać statystyk')
      return body.data
    },
  })

  const header = (
    <h1 className={isDesktop ? 'font-display font-extrabold text-2xl text-apex-text-bright uppercase tracking-wider mb-6' : 'mt-0 mb-4 text-xl'}>Statystyki</h1>
  )

  if (!isDesktop && error && !data) return <>{header}<LoadError onRetry={refetch} /></>
  if (error) return <div className="p-6 md:p-8">{header}<p className="text-apex-red font-mono text-sm">{error.message}</p></div>

  if (isLoading) {
    return (
      <div className={isDesktop ? 'p-6 md:p-8 max-w-6xl' : ''}>
        {header}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 mb-8">
          {METRICS.map((m) => <div key={m.key} className="h-[86px] border border-apex-border bg-apex-surface animate-pulse" />)}
        </div>
        <div className="h-64 border border-apex-border bg-apex-surface animate-pulse" />
      </div>
    )
  }

  const { totals, months } = data
  const [current, previous] = months
  // The months stay in view while the matrix scrolls sideways on a phone.
  const stick = isDesktop ? '' : ' sticky left-0 z-10 bg-apex-surface border-r border-apex-border-bright'

  return (
    <div className={isDesktop ? 'p-6 md:p-8 max-w-6xl' : ''}>
      {header}

      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 mb-8">
        {METRICS.map((m) => {
          const Tile = m.opensClubs ? 'button' : 'div'
          const props = m.opensClubs
            ? { type: 'button', onClick: () => setClubsOpen((o) => !o), 'aria-expanded': clubsOpen, 'aria-controls': 'club-details' }
            : {}
          return (
            <Tile
              key={m.key}
              {...props}
              className={`block text-left border bg-apex-surface p-3 ${m.opensClubs ? 'cursor-pointer hover:border-apex-yellow' : ''} ${m.opensClubs && clubsOpen ? 'border-apex-yellow' : 'border-apex-border'}`}
            >
              <div className={`flex items-baseline justify-between gap-2 font-display font-bold ${isDesktop ? 'text-[11px] tracking-widest uppercase text-apex-muted' : 'text-xs leading-snug tracking-wider uppercase text-apex-text'}`}>
                <span className={isDesktop ? 'truncate' : 'min-w-0'}><Tip text={m.hint} hoverOnly={isDesktop && m.opensClubs}>{m.totalLabel || m.label}</Tip></span>
                {m.opensClubs && <span aria-hidden="true" className="text-apex-yellow">{clubsOpen ? '▴' : '▾'}</span>}
              </div>
              <div className={isDesktop ? 'font-mono text-2xl text-apex-text-bright mt-1' : 'font-mono text-xl text-apex-text-bright mt-1 whitespace-nowrap tracking-tight'}>{fmt(m, totals[m.total])}</div>
              <div className="font-mono text-[11px] text-apex-muted mt-1">
                {monthLabel(current.month).split(' ')[0]}: <span className="text-apex-yellow">+{fmt(m, current[m.key])}</span>
                <Delta now={current[m.key]} before={previous?.[m.key] ?? 0} />
              </div>
            </Tile>
          )
        })}
      </div>

      {clubsOpen && <ClubDetails />}

      <EmailQuota />

      <h2 className="font-display font-bold text-xs tracking-widest uppercase text-apex-muted border-b border-apex-border pb-1 mb-3">
        Miesiące
      </h2>
      <div className="overflow-x-auto border border-apex-border">
        <table className="w-full text-sm">
          <thead>
            <tr className="bg-apex-surface">
              <th className={`text-left font-display font-bold text-[11px] tracking-widest uppercase text-apex-muted px-3 py-2 whitespace-nowrap${stick}`}>Miesiąc</th>
              {METRICS.map((m) => (
                <th key={m.key} className="text-right font-display font-bold text-[11px] tracking-widest uppercase text-apex-muted px-3 py-2 whitespace-nowrap">
                  <Tip text={m.hint} align="right">{m.label}</Tip>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {months.map((row, i) => (
              <tr key={row.month} className={`border-t border-apex-border ${i === 0 ? 'bg-apex-yellow/5' : ''}`}>
                <td className={`px-3 py-2 text-apex-text-bright whitespace-nowrap${stick}`}>{monthLabel(row.month)}</td>
                {METRICS.map((m) => (
                  <td key={m.key} className={`px-3 py-2 text-right font-mono whitespace-nowrap ${row[m.key] ? 'text-apex-text-bright' : 'text-apex-dim'}`}>
                    {row[m.key] ? fmt(m, row[m.key]) : '·'}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
