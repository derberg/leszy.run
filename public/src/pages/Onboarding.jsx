import { useState, useEffect, useRef } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import AuthGuard from '../components/AuthGuard.jsx'
import ClubPicker from '../components/ClubPicker.jsx'
import MarketingConsentText, { MarketingConsentLabel } from '../components/MarketingConsentText.jsx'
import Navbar from '../components/Navbar.jsx'
import useAuth, { clearAuthCache } from '../hooks/useAuth.js'
import { callFunction } from '../lib/auth.js'
import useSeo from '../hooks/useSeo.js'
import { supabase } from '../lib/supabase.js'
import { logConsentServerSide } from '../lib/logConsent.js'
import { decideMarketingConsent, getMarketingConsent, pauseMarketingCard } from '../lib/marketingConsent.js'
import useInvitePreview from '../hooks/useInvitePreview.js'
import { inviteFromPath } from '../lib/inviteLink.js'
import { safeFromPath } from '../lib/safeFrom.js'

// The account exists by then: the form does not wait longer than this for the consent to be saved.
const CONSENT_TIMEOUT_MS = 5000

function OnboardingForm() {
  useSeo({ title: 'Ustaw profil — Leszy.run', path: '/onboarding', noindex: true })

  const { user } = useAuth()
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const fromParam = safeFromPath(searchParams.get('from'))
  const nextPath = fromParam || '/profil'
  // On the way to an invite, the club is already chosen: offering the picker
  // here would let a new account join or found another club first, and the
  // invite would then refuse them for already having one.
  const invite = inviteFromPath(fromParam)
  const { preview: invitePreview, errorStatus: inviteErrorStatus } = useInvitePreview(invite?.code)
  const inviteDead = (invitePreview && invitePreview.state !== 'valid') || inviteErrorStatus === 404
  const joiningByInvite = !!invite && !inviteDead
  const inviteClubName = invitePreview?.state === 'valid' ? invitePreview.club?.name : null

  const [username, setUsername] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [clubCreated, setClubCreated] = useState(null) // club returned by ClubPicker's onCreated, if any
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState(null)
  const [acceptedTerms, setAcceptedTerms] = useState(false)
  const [marketing, setMarketing] = useState(false)
  const [askMarketing, setAskMarketing] = useState(false)
  const [usernameStatus, setUsernameStatus] = useState('idle') // idle | checking | available | taken
  const usernameRef = useRef(username)
  usernameRef.current = username

  useEffect(() => {
    if (user?.username) navigate(nextPath, { replace: true })
  }, [user, navigate])

  // A registration skips this form, so the person may have answered already (on „Zapisano” or the order
  // page): the box is there only for one who never did, not while that is read nor when it cannot be.
  useEffect(() => {
    let active = true
    getMarketingConsent()
      .then((status) => { if (active && status === 'none') setAskMarketing(true) })
      .catch(() => { /* no box: the settings still offer the choice */ })
    return () => { active = false }
  }, [])

  useEffect(() => {
    if (!/^[a-z0-9_]{3,30}$/.test(username)) {
      setUsernameStatus('idle')
      return
    }
    setUsernameStatus('idle')
    const checked = username
    const t = setTimeout(async () => {
      setUsernameStatus('checking')
      const { data, error } = await supabase.rpc('is_username_available', { u: checked })
      if (usernameRef.current !== checked) return // stale response — input changed meanwhile
      if (error) { setUsernameStatus('idle'); return }
      setUsernameStatus(data ? 'available' : 'taken')
    }, 400)
    return () => clearTimeout(t)
  }, [username])

  async function handleSubmit(e) {
    e.preventDefault()
    if (username.length < 3) {
      setError('Nazwa użytkownika musi mieć co najmniej 3 znaki.')
      return
    }
    setError(null)
    setSubmitting(true)
    try {
      await callFunction('update-profile', {
        username: username.toLowerCase(),
        ...(displayName ? { display_name: displayName } : {}),
      })
      logConsentServerSide('accepted', 'terms') // not awaited: the form does not wait for the log
      if (askMarketing && !marketing) pauseMarketingCard()
      // Unticked files nothing. A failed or hanging save does not hold up the account, which already
      // exists: the consent can be given later in the settings.
      if (marketing) {
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), CONSENT_TIMEOUT_MS)
        try {
          await decideMarketingConsent('granted', 'onboarding', { signal: controller.signal })
        } catch (err) {
          console.warn('[marketing consent] not saved:', err)
        } finally {
          clearTimeout(timer)
        }
      }
      // The cached user still has no username, and it counts as fresh for a
      // day. Left in place, the invite page read it and sent the new account
      // back here, round and round.
      clearAuthCache()
      navigate(nextPath, { replace: true })
    } catch (err) {
      setError(/already taken/i.test(err.message) ? 'Ta nazwa jest już zajęta.' : err.message)
    } finally {
      setSubmitting(false)
    }
  }

  const inputClass = 'w-full bg-apex-surface border border-apex-border text-apex-text-bright font-sans text-sm font-medium py-2.5 px-3.5 outline-none focus:border-apex-yellow-dim transition-colors'
  const labelClass = 'block font-display font-bold text-xs tracking-widest uppercase text-apex-muted mb-1.5'

  return (
    <div className="min-h-screen bg-apex-bg text-apex-text">
      <Navbar />
      <main className="flex items-center justify-center min-h-screen pt-14 px-4">
        <div className="w-full max-w-sm">
          <h1 className="font-display font-extrabold text-3xl text-apex-text-bright uppercase tracking-wider mb-2">
            Ustaw profil
          </h1>
          <p className="font-sans text-apex-muted text-sm mb-8">
            Wybierz unikalną nazwę użytkownika. Reszta jest opcjonalna.
          </p>
          <form onSubmit={handleSubmit} className="space-y-5">
            <div>
              <label htmlFor="username" className={labelClass}>Nazwa użytkownika *</label>
              <div className="flex items-center border border-apex-border focus-within:border-apex-yellow-dim transition-colors bg-apex-surface">
                <span className="pl-3.5 text-apex-muted font-mono text-sm">@</span>
                <input
                  id="username"
                  aria-label="nazwa użytkownika"
                  type="text"
                  value={username}
                  onChange={e => setUsername(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ''))}
                  required
                  maxLength={30}
                  placeholder="twoja_nazwa"
                  className="flex-1 bg-transparent text-apex-text-bright font-mono text-sm font-medium py-2.5 px-2 outline-none"
                />
              </div>
              <div className="flex items-center justify-between mt-1">
                <p className="font-sans text-xs text-apex-muted">3–30 znaków: litery, cyfry, podkreślenie</p>
                {usernameStatus === 'checking' && (
                  <span className="font-mono text-xs text-apex-muted animate-pulse">sprawdzam…</span>
                )}
                {usernameStatus === 'available' && (
                  <span className="font-mono text-xs text-apex-yellow">✓ dostępna</span>
                )}
                {usernameStatus === 'taken' && (
                  <span className="font-mono text-xs text-apex-red">✗ zajęta</span>
                )}
              </div>
            </div>
            <div>
              <label htmlFor="displayName" className={labelClass}>Imię i nazwisko (opcjonalne)</label>
              <input
                id="displayName"
                type="text"
                value={displayName}
                onChange={e => setDisplayName(e.target.value)}
                maxLength={80}
                placeholder="Piotr Kowalski"
                className={inputClass}
              />
            </div>
            <div>
              <label className={labelClass}>{joiningByInvite ? 'Klub' : 'Klub (opcjonalnie)'}</label>
              {!joiningByInvite && (
                <p className="font-sans text-xs text-apex-muted mb-1.5">
                  Możesz to też zrobić później, w profilu.
                </p>
              )}
              {joiningByInvite ? (
                <p data-testid="onboarding-invite-note" className="font-sans text-sm text-apex-text border border-apex-border px-3 py-2">
                  {inviteClubName
                    ? <>Po zapisaniu dołączysz do klubu <strong className="text-apex-text-bright">{inviteClubName}</strong>.</>
                    : 'Po zapisaniu wrócisz do zaproszenia do klubu.'}
                </p>
              ) : clubCreated ? (
                <p className="font-sans text-sm text-apex-yellow border border-apex-yellow-dim px-3 py-2">
                  Utworzono klub «{clubCreated.name}» — jesteś jego właścicielem.
                </p>
              ) : (
                <ClubPicker onJoined={() => {}} onCreated={setClubCreated} />
              )}
            </div>
            {error && <p className="text-apex-red font-sans text-sm">{error}</p>}
            <label className="flex items-start gap-2 text-sm text-apex-text">
              <input
                type="checkbox"
                required
                checked={acceptedTerms}
                onChange={e => setAcceptedTerms(e.target.checked)}
                className="mt-1 accent-apex-yellow"
              />
              <span>
                Akceptuję <a href="/regulamin" target="_blank" rel="noopener" className="text-apex-yellow underline">Regulamin</a> oraz <a href="/polityka-prywatnosci" target="_blank" rel="noopener" className="text-apex-yellow underline">Politykę prywatności</a> serwisu Leszy.run *
              </span>
            </label>
            {askMarketing && (
              <div className="flex items-start gap-2">
                <input
                  id="marketing-consent"
                  type="checkbox"
                  checked={marketing}
                  onChange={e => setMarketing(e.target.checked)}
                  aria-describedby="marketing-consent-text"
                  className="mt-1 accent-apex-yellow"
                />
                <div className="space-y-1">
                  <label htmlFor="marketing-consent" className="block text-sm text-apex-text"><MarketingConsentLabel /></label>
                  <MarketingConsentText id="marketing-consent-text" />
                </div>
              </div>
            )}
            <button
              type="submit"
              disabled={submitting}
              className="w-full font-display font-bold text-sm tracking-widest uppercase px-6 py-3 border-2 border-apex-yellow text-apex-yellow hover:bg-apex-yellow hover:text-apex-ink transition-all disabled:opacity-40 disabled:cursor-not-allowed"
            >
              {submitting ? 'Zapisywanie…' : 'Zapisz i przejdź dalej'}
            </button>
          </form>
        </div>
      </main>
    </div>
  )
}

export default function Onboarding() {
  return (
    <AuthGuard>
      <OnboardingForm />
    </AuthGuard>
  )
}
