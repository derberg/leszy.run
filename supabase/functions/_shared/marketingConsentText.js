// The marketing e-mail consent, word for word: the public app shows it and the marketing-consent
// function files it with a grant or a refusal (marketing_consents.text; a withdrawal copies the text of
// the grant it ends). Any change to the question, the label, the body or the card's note needs a new
// MARKETING_CONSENT_VERSION: a grant from a page still showing the old words is then refused with 409
// instead of being filed under words the person never saw.
// No imports: the browser, the edge functions and the node:test suite share it.

export const MARKETING_CONSENT_VERSION = '2027-01-01'

/** The card's question, answered with two buttons. */
export const MARKETING_CONSENT_QUESTION = 'Chcesz dostawać maile o nowościach, biegach i ofertach od LESZY.RUN?'

/** The checkbox label. The interface adds „(nieobowiązkowe)” after it. */
export const MARKETING_CONSENT_LABEL = 'Chcę dostawać maile o nowościach, biegach i ofertach od LESZY.RUN'

/** Under either, followed by a link to the privacy policy. */
export const MARKETING_CONSENT_BODY = 'Partnerzy nie dostaną Twojego adresu. Zrezygnujesz w każdej chwili.'

/** On the card only, after the body: the digest is a separate choice, which the settings show beside the checkbox. */
export const MARKETING_CONSENT_CARD_NOTE = 'To coś innego niż cotygodniowe podsumowanie obserwowanych biegów.'

// The places with the card; the others have the checkbox.
const CARD_SOURCES = ['registration', 'profile']

/** What marketing_consents.text stores for a grant or a refusal: the words shown at `source`. */
export function marketingConsentFullText(source) {
  return CARD_SOURCES.includes(source)
    ? `${MARKETING_CONSENT_QUESTION}\n\n${MARKETING_CONSENT_BODY} ${MARKETING_CONSENT_CARD_NOTE}`
    : `${MARKETING_CONSENT_LABEL}\n\n${MARKETING_CONSENT_BODY}`
}
