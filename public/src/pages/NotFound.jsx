import { Link } from 'react-router-dom'
import Navbar from '../components/Navbar.jsx'
import useSeo from '../hooks/useSeo.js'
import useTheme from '../hooks/useTheme.js'

export default function NotFound() {
  const { isDark } = useTheme()
  useSeo({
    title: '404 — Strona nie znaleziona',
    description: 'Strona nie została znaleziona. Sprawdź adres lub przejdź do strony głównej Leszy.run.',
    // The server answers an unknown address with HTTP 404 and a noindex shell
    // (src/lib/notFoundPage.js); this keeps it noindex after hydration too.
    noindex: true,
  })

  return (
    <>
      <Navbar />
      <main id="main-content" className="min-h-screen flex items-center justify-center px-6 py-24">
        <div className="text-center max-w-md">
          <img
            src="/logo-bez-napisu.svg"
            alt="Leszy, duch lasu"
            width="2760"
            height="1504"
            className={`w-[220px] md:w-[300px] h-auto mx-auto mb-6 ${isDark ? 'hero-logo-dark' : ''}`}
          />
          <div className="font-mono text-sm tracking-widest uppercase text-apex-yellow mb-3">
            404 · zgubiony szlak
          </div>
          <h1 className="font-display font-extrabold text-2xl md:text-3xl tracking-wider uppercase text-apex-text-bright mb-3">
            Tej ścieżki nie ma na mapie
          </h1>
          <p className="text-apex-text mb-8">
            Leszy obszedł cały las i nie znalazł tej strony. Może trasę przeniesiono, a może ktoś przestawił drogowskaz.
          </p>
          <div className="flex flex-col sm:flex-row gap-3 justify-center">
            <Link to="/" className="whitespace-nowrap font-display font-bold text-sm tracking-widest uppercase px-6 py-3 bg-apex-yellow text-apex-ink hover:bg-apex-yellow-bright transition-all">
              Wróć na start
            </Link>
            <Link to="/kalendarz" className="whitespace-nowrap font-display font-bold text-sm tracking-widest uppercase px-6 py-3 border-2 border-apex-border text-apex-text-bright hover:border-apex-yellow hover:text-apex-yellow transition-all">
              Kalendarz biegów
            </Link>
          </div>
        </div>
      </main>
    </>
  )
}
