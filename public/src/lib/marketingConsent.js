import { callFunction } from './auth.js'
import { MARKETING_CONSENT_VERSION } from '../../../supabase/functions/_shared/marketingConsentText.js'

// The signed-in person's consent to marketing e-mails, one per account wherever it is asked for
// (supabase/functions/marketing-consent). The text itself is components/MarketingConsentText.jsx.

/**
 * @param {{ signal?: AbortSignal }} [options] `signal` of a caller that gives up waiting
 * @returns {Promise<'none'|'granted'|'declined'|'withdrawn'>}
 */
export async function getMarketingConsent(options) {
  const { data } = await callFunction('marketing-consent', { action: 'state' }, options)
  return data.status
}

/**
 * Files a decision about the text this page shows. Rejects with a message to show; a grant from a page
 * older than the current text is a 409. A refusal from such a page may answer „none”: it is still taken.
 * @param {'granted'|'declined'|'withdrawn'} decision
 * @param {'onboarding'|'registration'|'profile'|'settings'} source
 * @param {{ signal?: AbortSignal }} [options] `signal` of a caller that gives up waiting
 * @returns {Promise<'none'|'granted'|'declined'|'withdrawn'>} the resulting status
 */
export async function decideMarketingConsent(decision, source, options) {
  const { data } = await callFunction('marketing-consent', {
    action: 'decide', decision, source, textVersion: MARKETING_CONSENT_VERSION,
  }, options)
  return data.status
}

// Somebody who has just left the first-login box unticked is not asked again by a card in the same visit.
// In memory only: a reload is a new visit.
let paused = false
export const marketingCardPaused = () => paused
export const pauseMarketingCard = () => { paused = true }
/** The person asked for the card themselves (/zgoda-maile). */
export const resumeMarketingCard = () => { paused = false }

/**
 * What to show when a decision was not saved: the marketing-consent function's own answer, or ours. All
 * of its answers have Polish letters; a gateway's, a dropped connection's or callEdge's own text does not.
 */
export function consentErrorMessage(err) {
  return err?.status && /[ąćęłńóśźż]/i.test(err.message) ? err.message : 'Nie udało się zapisać zgody. Spróbuj ponownie za chwilę.'
}
