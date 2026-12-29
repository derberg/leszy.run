import { Outlet } from 'react-router-dom'
import Navbar from './Navbar.jsx'
import { MobileTopBar, MobileNav } from './MobileNav.jsx'
import { useIsDesktop } from '../../lib/useIsDesktop.js'

export default function Layout() {
  const isDesktop = useIsDesktop()
  // The page stays in the same place of the tree in both layouts, so turning a tablet across
  // 1024 px keeps its state (an open sheet, a running countdown).
  return (
    <div className="min-h-screen flex flex-col">
      {isDesktop ? <Navbar /> : <MobileTopBar />}
      <main className={isDesktop
        ? 'flex-1 px-6 py-6 max-w-screen-2xl mx-auto w-full'
        : 'flex-1 min-w-0 w-full px-3 pt-4 pb-[calc(5.5rem+env(safe-area-inset-bottom))] sm:px-5'}
      >
        <Outlet />
      </main>
      {!isDesktop && <MobileNav />}
    </div>
  )
}
