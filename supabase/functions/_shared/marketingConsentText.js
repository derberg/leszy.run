// The marketing e-mail consent, word for word: the public app shows it and the marketing-consent
// function files it with a grant or a refusal (marketing_consents.text; a withdrawal copies the text of
// the grant it ends). Any change to the label or the body needs a new MARKETING_CONSENT_VERSION: a grant
// from a page still showing the old words is then refused with 409 instead of being filed under words
// the person never saw.
// No imports: the browser, the edge functions and the node:test suite share it.

export const MARKETING_CONSENT_VERSION = '2026-12-30'

/** The checkbox label. The interface adds „(nieobowiązkowe)” after it. */
export const MARKETING_CONSENT_LABEL = 'Chcę dostawać e-maile o nowościach, biegach i ofertach od LESZY.RUN'

export const MARKETING_CONSENT_BODY = 'Zgadzam się, aby Wookiee Łukasz Górnicki, prowadzący serwis LESZY.RUN, wysyłał na adres e-mail mojego konta informacje handlowe i marketingowe: o funkcjach i usługach LESZY.RUN (w tym o zapisach online dla organizatorów), o biegach innych organizatorów i o ofertach partnerów serwisu, i w tym celu przetwarzał mój adres e-mail. Organizatorzy i partnerzy nie dostają mojego adresu. Zgodę mogę wycofać w każdej chwili linkiem w wiadomości albo w ustawieniach profilu. Brak zgody nie wpływa na konto, klub ani zapisy na biegi.'

/** What marketing_consents.text stores for a grant or a refusal. */
export function marketingConsentFullText() {
  return `${MARKETING_CONSENT_LABEL}\n\n${MARKETING_CONSENT_BODY}`
}
