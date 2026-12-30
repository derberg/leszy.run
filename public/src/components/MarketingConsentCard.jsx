import { useEffect, useId, useState } from 'react'
import { decideMarketingConsent, getMarketingConsent } from '../lib/marketingConsent.js'
import MarketingConsentText, { MarketingConsentLabel } from './MarketingConsentText.jsx'

// One class for both answers: neither may be the louder one.
const btn = 'min-h-11 px-3 border border-apex-border-bright text-apex-text-bright font-sans font-bold text-base whitespace-nowrap hover:border-apex-yellow-dim disabled:opacity-40 disabled:cursor-not-allowed'

// The answered card's buttons are gone, and the keyboard focus with them: it goes to the confirmation,
// which a screen reader then reads.
const focusOn = (el) => { el?.focus({ preventScroll: true }) }

/**
 * Asks for the marketing consent once: shown only to a person who has never decided anywhere. Renders
 * nothing until the state is read, or when it cannot be.
 * @param {{ source: 'registration'|'club' }} p
 */
export default function MarketingConsentCard({ source }) {
  const [view, setView] = useState('hidden') // hidden | ask | granted
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const titleId = useId()

  useEffect(() => {
    let active = true
    getMarketingConsent()
      .then((status) => { if (active && status === 'none') setView('ask') })
      .catch(() => { /* no card: the settings still offer the choice */ })
    return () => { active = false }
  }, [])

  async function decide(decision) {
    setBusy(true)
    setError(null)
    try {
      await decideMarketingConsent(decision, source)
      setView(decision === 'granted' ? 'granted' : 'hidden')
    } catch (err) {
      setError(err.message || 'Nie udało się zapisać zgody. Spróbuj ponownie za chwilę.')
    } finally {
      setBusy(false)
    }
  }

  if (view === 'hidden') return null
  const box = 'max-w-2xl border border-apex-border-mid bg-apex-surface p-3.5'
  if (view === 'granted') {
    return (
      <p ref={focusOn} tabIndex={-1} data-testid="marketing-consent-saved" className={`${box} font-sans text-sm text-apex-text-bright outline-none`}>
        Zapisano. Zgodę wycofasz w ustawieniach profilu.
      </p>
    )
  }
  return (
    <section aria-labelledby={titleId} data-testid="marketing-consent-card" className={`${box} flex flex-col gap-2.5`}>
      <h2 id={titleId} className="font-sans font-bold text-base leading-snug text-apex-text-bright"><MarketingConsentLabel /></h2>
      <MarketingConsentText />
      <div className="grid grid-cols-2 gap-2 max-w-sm">
        <button type="button" disabled={busy} onClick={() => decide('granted')} className={btn}>Zgadzam się</button>
        <button type="button" disabled={busy} onClick={() => decide('declined')} className={btn}>Nie, dziękuję</button>
      </div>
      {error && <p role="alert" className="font-sans text-sm text-apex-red-text">{error}</p>}
    </section>
  )
}
