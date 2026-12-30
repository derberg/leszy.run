import { MARKETING_CONSENT_BODY, MARKETING_CONSENT_CARD_NOTE, MARKETING_CONSENT_LABEL } from '../../../supabase/functions/_shared/marketingConsentText.js'

// The words of the marketing consent, the same wherever it is asked for. The body is always on the
// screen beside the question or the checkbox, never behind a click.

/** The checkbox label. */
export function MarketingConsentLabel() {
  return <>{MARKETING_CONSENT_LABEL} <span className="font-normal">(nieobowiązkowe)</span></>
}

/**
 * The full consent. `id` is for the control's aria-describedby, `size` its text size (never below text-xs),
 * `card` adds the card's note. */
export default function MarketingConsentText({ id, size = 'text-[13px]', card = false }) {
  return (
    <p id={id} className={`font-sans ${size} leading-snug text-apex-text`}>
      {MARKETING_CONSENT_BODY}{' '}{card && `${MARKETING_CONSENT_CARD_NOTE} `}
      <a href="/polityka-prywatnosci" target="_blank" rel="noopener" className="text-apex-text-bright underline underline-offset-2 whitespace-nowrap">Polityka prywatności</a>
    </p>
  )
}
