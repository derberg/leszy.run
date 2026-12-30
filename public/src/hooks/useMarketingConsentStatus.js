import { useEffect, useState } from 'react'
import { getMarketingConsent, marketingCardPaused } from '../lib/marketingConsent.js'

/**
 * The signed-in person's marketing consent for a card that asks for it: null until it is read, while
 * `active` is false, when it cannot be read, and after the first-login screen has just asked.
 * Read again each time `active` turns true.
 * @param {boolean} active
 * @returns {[string|null, (status: string) => void]} the status and its setter, for an answer given here
 */
export default function useMarketingConsentStatus(active) {
  const [status, setStatus] = useState(null)
  useEffect(() => {
    if (!active || marketingCardPaused()) return undefined
    let current = true
    getMarketingConsent()
      .then((s) => { if (current) setStatus(s) })
      .catch(() => { /* no card: the settings still offer the choice */ })
    return () => { current = false; setStatus(null) }
  }, [active])
  return [status, setStatus]
}
