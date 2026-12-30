import { useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import AuthGuard from '../components/AuthGuard.jsx'
import useSeo from '../hooks/useSeo.js'
import { getMarketingConsent, resumeMarketingCard } from '../lib/marketingConsent.js'

const READ_TIMEOUT_MS = 5000

function ToTheConsent() {
  const navigate = useNavigate()
  useEffect(() => {
    let active = true
    const go = (path) => { if (active) navigate(path, { replace: true }) }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), READ_TIMEOUT_MS)
    getMarketingConsent({ signal: controller.signal })
      .then((status) => {
        if (status !== 'none') return go('/profil/ustawienia')
        if (active) resumeMarketingCard()
        go('/profil/obserwowane')
      })
      .catch(() => go('/profil/ustawienia'))
      .finally(() => clearTimeout(timer))
    return () => { active = false; clearTimeout(timer); controller.abort() }
  }, [navigate])
  return (
    <div className="flex items-center justify-center min-h-screen bg-apex-bg">
      <span className="font-mono text-sm text-apex-muted animate-pulse">Ładowanie…</span>
    </div>
  )
}

// /zgoda-maile, a link to share: it leads a signed-in person to the place where they can give the
// marketing consent, the card on the profile or, once they have answered, the checkbox in the settings.
export default function ZgodaMaile() {
  useSeo({ title: 'Maile od LESZY.RUN', path: '/zgoda-maile', noindex: true })
  return <AuthGuard><ToTheConsent /></AuthGuard>
}
