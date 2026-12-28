import { useEffect, useState } from 'react'
import useAuth from '../../hooks/useAuth.js'
import { callFunction } from '../../lib/auth.js'
import AcceptPrompt from './AcceptPrompt.jsx'

// The event page, signed in: the entries on this event that somebody else made and that wait for the
// viewer's acceptance. A visitor asks nothing; a failed read shows nothing, the page works without it.
export default function MyConsentBanner({ slug }) {
  const { user } = useAuth()
  const [rows, setRows] = useState([])
  const signedIn = !!user

  useEffect(() => {
    if (!signedIn) { setRows([]); return undefined }
    let active = true
    callFunction('my-event-registrations', { slug })
      .then((r) => { if (active) setRows((r.data ?? []).filter((x) => x.needsMyConsent)) })
      .catch(() => {})
    return () => { active = false }
  }, [slug, signedIn])

  if (!rows.length) return null
  return (
    <section className="flex flex-col gap-3" aria-label="Zapisy czekające na akceptację" data-testid="my-consent-banner">
      {rows.map((r) => (
        <div key={r.id} className="border border-apex-cyan bg-apex-surface p-4 flex flex-col gap-2 min-w-0">
          <span className="text-lg font-bold text-apex-text-bright [overflow-wrap:anywhere]">
            {[`${r.firstName} ${r.lastName}`, r.competition].filter(Boolean).join(' · ')}
          </span>
          <AcceptPrompt registrationId={r.id} minor={r.role === 'minor'} name={`${r.firstName} ${r.lastName}`} />
        </div>
      ))}
    </section>
  )
}
