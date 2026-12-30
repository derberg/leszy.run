import { callFunction } from './auth.js'
import { MARKETING_CONSENT_VERSION } from '../../../supabase/functions/_shared/marketingConsentText.js'

// The signed-in person's consent to marketing e-mails, one per account wherever it is asked for
// (supabase/functions/marketing-consent). The text itself is components/MarketingConsentText.jsx.

/** @returns {Promise<'none'|'granted'|'declined'|'withdrawn'>} */
export async function getMarketingConsent() {
  const { data } = await callFunction('marketing-consent', { action: 'state' })
  return data.status
}

/**
 * Files a decision about the text this page shows. Rejects with a message to show; a grant from a page
 * older than the current text is a 409. A refusal from such a page may answer „none”: it is still taken.
 * @param {'granted'|'declined'|'withdrawn'} decision
 * @param {'onboarding'|'registration'|'club'|'settings'} source
 * @returns {Promise<'none'|'granted'|'declined'|'withdrawn'>} the resulting status
 */
export async function decideMarketingConsent(decision, source) {
  const { data } = await callFunction('marketing-consent', {
    action: 'decide', decision, source, textVersion: MARKETING_CONSENT_VERSION,
  })
  return data.status
}

/**
 * What to show when a decision was not saved: the server's own message, or ours when no server answered
 * (a dropped connection or a gateway's HTML page carry the browser's English text and no `status`).
 */
export function consentErrorMessage(err) {
  return (err?.status && err.message) || 'Nie udało się zapisać zgody. Spróbuj ponownie za chwilę.'
}
