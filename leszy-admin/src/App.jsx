import { useState } from 'react'
import { BrowserRouter, Routes, Route, Navigate, NavLink, Outlet } from 'react-router-dom'
import { useIsDesktop } from './lib/useIsDesktop.js'
import Failures, { useFailures } from './components/Failures.jsx'
import CalendarEventsList from './pages/CalendarEventsList.jsx'
import ClubsPage from './pages/ClubsPage.jsx'
import StatsPage from './pages/StatsPage.jsx'

const LINKS = [
  { to: '/calendar-events', label: 'Kalendarz' },
  { to: '/clubs', label: 'Kluby' },
  { to: '/stats', label: 'Statystyki' },
]

// Below 1024 px: a slim header, and the menu at the bottom, under the thumb.
function MobileHeader() {
  return (
    <header className="relative border-b border-apex-border bg-apex-surface pt-[env(safe-area-inset-top)]">
      <div className="absolute left-0 top-0 bottom-0 w-1 bg-apex-yellow" />
      <div className="flex items-center h-11 px-gutter">
        <span className="font-display text-base font-black tracking-[0.15em] text-apex-text-bright whitespace-nowrap">
          LESZY.RUN <span className="text-apex-muted">ADMIN</span>
        </span>
      </div>
    </header>
  )
}

function BottomNav() {
  return (
    <nav className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-3 border-t border-apex-border-bright bg-apex-surface pb-[env(safe-area-inset-bottom)]">
      {LINKS.map(link => (
        <NavLink
          key={link.to}
          to={link.to}
          onClick={() => window.scrollTo(0, 0)}
          className={({ isActive }) => [
            'flex items-center justify-center h-14 border-t-2 text-sm font-bold uppercase tracking-wider whitespace-nowrap',
            isActive ? 'border-apex-yellow text-apex-yellow' : 'border-transparent text-apex-text',
          ].join(' ')}
        >
          {link.label}
        </NavLink>
      ))}
    </nav>
  )
}

function DesktopHeader() {
  return (
    <header className="relative border-b border-apex-border bg-apex-surface">
      <div className="absolute left-0 top-0 bottom-0 w-1 bg-apex-yellow" />
      <div className="flex items-center justify-between pl-3 pr-3 sm:pl-5 sm:pr-6 h-14">
        <span className="font-display text-lg font-black tracking-[0.15em] text-apex-text-bright whitespace-nowrap">
          LESZY.RUN <span className="text-apex-muted">ADMIN</span>
        </span>
        <nav className="flex items-center gap-1">
          {LINKS.map(link => (
            <NavLink
              key={link.to}
              to={link.to}
              className={({ isActive }) => [
                'px-2 sm:px-3 py-1 text-xs font-bold uppercase tracking-wider sm:tracking-widest whitespace-nowrap transition-all duration-150 border',
                isActive
                  ? 'border-apex-yellow text-black bg-apex-yellow'
                  : 'border-transparent text-apex-muted hover:text-apex-text hover:border-apex-border-bright',
              ].join(' ')}
            >
              {link.label}
            </NavLink>
          ))}
        </nav>
      </div>
    </header>
  )
}

// One tree for both layouts: the page under <main> stays mounted when a tablet
// is turned, and with it the open tab and an unsaved edit.
function Layout() {
  const isDesktop = useIsDesktop()
  // Above the routes: a request that fails after the operator has left the page
  // still says so. toastSlot is where a page puts its own toast, under the list.
  const failures = useFailures()
  const [toastSlot, setToastSlot] = useState(null)
  return (
    <div className={isDesktop ? 'min-h-screen flex flex-col' : 'min-h-dvh flex flex-col'}>
      {isDesktop ? <DesktopHeader /> : <MobileHeader />}
      <main className={isDesktop ? 'flex-1 px-6 py-6 max-w-screen-2xl mx-auto w-full' : 'flex-1 w-full min-w-0 px-gutter pt-4 pb-above-nav'}>
        <Outlet context={{ failures, toastSlot }} />
      </main>
      {!isDesktop && (
        <div className="fixed inset-x-3 bottom-above-nav z-50 sm:max-w-lg sm:mx-auto flex flex-col gap-2 pointer-events-none *:pointer-events-auto">
          <Failures list={failures.list} onClose={failures.clear} />
          <div ref={setToastSlot} />
        </div>
      )}
      {!isDesktop && <BottomNav />}
    </div>
  )
}

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route element={<Layout />}>
          <Route path="/" element={<Navigate to="/calendar-events" replace />} />
          <Route path="/calendar-events" element={<CalendarEventsList />} />
          <Route path="/moderation" element={<Navigate to="/calendar-events" replace />} />
          <Route path="/clubs" element={<ClubsPage />} />
          <Route path="/stats" element={<StatsPage />} />
          <Route path="*" element={<Navigate to="/calendar-events" replace />} />
        </Route>
      </Routes>
    </BrowserRouter>
  )
}
