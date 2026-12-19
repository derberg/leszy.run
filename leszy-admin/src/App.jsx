import { BrowserRouter, Routes, Route, Navigate, NavLink, Outlet } from 'react-router-dom'
import CalendarEventsList from './pages/CalendarEventsList.jsx'
import ClubsPage from './pages/ClubsPage.jsx'
import StatsPage from './pages/StatsPage.jsx'

const LINKS = [
  { to: '/calendar-events', label: 'Kalendarz' },
  { to: '/clubs', label: 'Kluby' },
  { to: '/stats', label: 'Statystyki' },
]

function Layout() {
  return (
    <div className="min-h-screen flex flex-col">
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
      <main className="flex-1 px-6 py-6 max-w-screen-2xl mx-auto w-full">
        <Outlet />
      </main>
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
