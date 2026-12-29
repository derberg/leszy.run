import { useLayoutEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigationType, useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Activity, CalendarDays, ChevronLeft, Flag, Menu, Radio, Trophy, Wifi } from 'lucide-react'
import { api } from '../../lib/api.js'
import { EVENT_TABS, eventTabOf } from '../../lib/eventTabs.js'
import { cn } from '../../lib/utils.js'
import { useSyncStatus } from '../../lib/useSyncStatus.js'
import { Dialog, DialogTrigger, DialogContent, DialogHeader, DialogTitle, DialogBody } from '../ui/dialog.jsx'

// The frame of the phone and tablet layout: a top bar with the event and the sync state, and
// the bottom menu. The desktop form of both is Navbar.jsx.

function useEventInPath() {
  const { pathname } = useLocation()
  const eventId = pathname.match(/^\/events\/([^/]+)/)?.[1]
  const { data: event } = useQuery({
    queryKey: ['events', eventId],
    queryFn: () => api.events.get(eventId),
    enabled: !!eventId,
  })
  return { pathname, eventId, event }
}

export function MobileTopBar() {
  const { eventId, event } = useEventInPath()
  return (
    <header className="sticky top-0 z-40 border-b border-apex-border bg-apex-surface pt-[env(safe-area-inset-top)]">
      <div className="absolute left-0 top-0 bottom-0 w-1 bg-apex-yellow" />
      <div className="flex h-12 items-center gap-2 pl-3 pr-3">
        {eventId && (
          <Link to="/events" aria-label="Wszystkie zawody" className="-ml-1 flex h-12 w-9 shrink-0 items-center justify-center text-apex-text">
            <ChevronLeft size={22} />
          </Link>
        )}
        <span className="min-w-0 flex-1 truncate font-display text-lg font-bold uppercase tracking-wider text-apex-text-bright">
          {eventId ? event?.name : 'LESZY.RUN'}
        </span>
        <SyncState />
      </div>
    </header>
  )
}

function SyncState() {
  const { status, visible } = useSyncStatus()
  const [open, setOpen] = useState(false)
  if (!visible) return null
  const online = status.status === 'online'
  const failed = status.status === 'error'
  const errors = failed ? status.errors ?? [] : []
  return (
    <>
      <button
        type="button"
        disabled={!errors.length}
        aria-expanded={errors.length ? open : undefined}
        onClick={() => setOpen(o => !o)}
        className="flex h-12 shrink-0 items-center"
      >
        <span className={cn(
          'flex items-center gap-1.5 whitespace-nowrap border px-2 py-1 font-mono text-xs',
          online ? 'border-apex-cyan text-apex-cyan' : failed ? 'border-red-500 text-red-400' : 'border-amber-500 text-amber-400',
        )}>
          {online ? <Wifi size={11} className="glow-pulse" /> : <Activity size={11} />}
          {online ? 'SYNC' : failed ? 'SYNC ERR' : `${status.pendingCount} PKT`}
        </span>
      </button>
      {open && errors.length > 0 && (
        <div className="absolute inset-x-0 top-full max-h-[50vh] overflow-y-auto whitespace-pre-wrap break-words border border-red-500 bg-apex-surface p-3 text-xs text-red-300 select-text">
          {errors.join('\n')}
        </div>
      )}
    </>
  )
}

// Always in sight: what is used during a race. The rest of the event is one tap away in „Więcej”.
const MAIN_TAB = 'participants'

export function MobileNav() {
  const { pathname, eventId } = useEventInPath()
  const [searchParams] = useSearchParams()
  const [open, setOpen] = useState(false)
  const base = `/events/${eventId}`
  const here = pathname === base ? `${base}?tab=${eventTabOf(searchParams)}` : pathname
  useTopOfNewPage(here)
  // The phone's back button leaves the page, and the menu with it.
  useLayoutEffect(() => setOpen(false), [here])

  const section = ({ value, label, Icon }) => ({ to: `${base}?tab=${value}`, label, Icon })
  const reader = { to: '/reader', label: 'Czytnik', Icon: Radio }
  const items = eventId ? [
    section(EVENT_TABS.find(t => t.value === MAIN_TAB)),
    { to: `${base}/race`, label: 'Sterowanie', Icon: Flag },
    { to: `${base}/results`, label: 'Wyniki', Icon: Trophy },
  ] : [{ to: '/events', label: 'Zawody', Icon: CalendarDays }, reader]
  const more = eventId ? [...EVENT_TABS.filter(t => t.value !== MAIN_TAB).map(section), reader] : []
  const inMore = more.some(it => it.to === here)

  return (
    <nav aria-label="Menu główne" className="fixed inset-x-0 bottom-0 z-40 flex border-t border-apex-border-mid bg-apex-surface pb-[env(safe-area-inset-bottom)]">
      {items.map(({ to, label, Icon }) => (
        <Link key={to} to={to} aria-current={to === here ? 'page' : undefined} className={navItem(to === here)}>
          <Icon size={20} />
          {label}
        </Link>
      ))}
      {eventId && (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger className={navItem(inMore)}>
            <Menu size={20} />
            Więcej
          </DialogTrigger>
          <DialogContent aria-describedby={undefined}>
            <DialogHeader><DialogTitle>Więcej</DialogTitle></DialogHeader>
            <DialogBody className="grid grid-cols-2 gap-2">
              {more.map(({ to, label, Icon }) => (
                <Link
                  key={to}
                  to={to}
                  onClick={() => setOpen(false)}
                  aria-current={to === here ? 'page' : undefined}
                  className={cn(
                    'flex min-h-14 min-w-0 items-center gap-2.5 border px-3 text-sm font-bold',
                    to === here ? 'border-apex-yellow text-apex-yellow' : 'border-apex-border-mid text-apex-text-bright',
                  )}
                >
                  <Icon size={18} className="shrink-0" />
                  {label}
                </Link>
              ))}
            </DialogBody>
          </DialogContent>
        </Dialog>
      )}
    </nav>
  )
}

const navItem = (active) => cn(
  'flex h-14 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 border-t-2 text-xs font-bold uppercase tracking-wide',
  active ? 'border-apex-yellow text-apex-yellow' : 'border-transparent text-apex-text',
)

// A section opened from the menu starts at its top. Going back is left to the browser, and
// turning a tablet mounts the menu anew without moving the page.
function useTopOfNewPage(here) {
  const type = useNavigationType()
  const last = useRef(here)
  useLayoutEffect(() => {
    if (last.current === here) return
    last.current = here
    if (type !== 'POP') window.scrollTo(0, 0)
  }, [here, type])
}
