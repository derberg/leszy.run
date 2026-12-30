import { useId, useState } from 'react'
import useMarketingConsentStatus from '../hooks/useMarketingConsentStatus.js'
import { MARKETING_CONSENT_QUESTION } from '../../../supabase/functions/_shared/marketingConsentText.js'
import { consentErrorMessage, decideMarketingConsent } from '../lib/marketingConsent.js'
import MarketingConsentText from './MarketingConsentText.jsx'

// One class for both answers: neither may be the louder one.
const btn = 'min-h-11 px-3 border border-apex-border-bright text-apex-text-bright font-sans font-bold text-base whitespace-nowrap hover:border-apex-yellow-dim disabled:opacity-40 disabled:cursor-not-allowed'

// The answered card's buttons are gone, and the keyboard focus with them: it goes to the confirmation,
// which a screen reader then reads.
const focusOn = (el) => { el?.focus({ preventScroll: true }) }

/**
 * Asks for the marketing consent: shown only to a person who has never decided anywhere, so nothing is
 * rendered until the state is read, or when it cannot be.
 * @param {{ source: 'registration'|'profile', status: string|null, onAnswered: (status: string) => void, className?: string }} p
 *   `status` and `onAnswered` from useMarketingConsentStatus
 */
export default function MarketingConsentCard({ source, status, onAnswered, className = '' }) {
  const [answer, setAnswer] = useState(null) // what this card has just filed
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const titleId = useId()

  async function decide(decision) {
    setBusy(true)
    setError(null)
    try {
      await decideMarketingConsent(decision, source)
      setAnswer(decision)
      onAnswered(decision)
    } catch (err) {
      setError(consentErrorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const box = `max-w-2xl border border-apex-border-mid bg-apex-surface p-3.5 ${className}`
  if (answer === 'granted') {
    return (
      <p ref={focusOn} tabIndex={-1} data-testid="marketing-consent-saved" className={`${box} font-sans text-sm text-apex-text-bright outline-none`}>
        Zapisano. Zgodę wycofasz w ustawieniach profilu.
      </p>
    )
  }
  if (answer || status !== 'none') return null
  return (
    <section aria-labelledby={titleId} data-testid="marketing-consent-card" className={`${box} flex flex-col gap-2.5`}>
      <h2 id={titleId} className="font-sans font-bold text-base leading-snug text-apex-text-bright">{MARKETING_CONSENT_QUESTION}</h2>
      <MarketingConsentText card />
      <div className="grid grid-cols-2 gap-2 max-w-sm">
        <button type="button" disabled={busy} onClick={() => decide('granted')} className={btn}>Tak, chcę</button>
        <button type="button" disabled={busy} onClick={() => decide('declined')} className={btn}>Nie, dziękuję</button>
      </div>
      {error && <p role="alert" className="font-sans text-sm text-apex-red-text">{error}</p>}
    </section>
  )
}

/** The card after a registration (free or paid). */
export function RegistrationConsentCard() {
  const [status, setStatus] = useMarketingConsentStatus(true)
  return <MarketingConsentCard source="registration" status={status} onAnswered={setStatus} />
}
