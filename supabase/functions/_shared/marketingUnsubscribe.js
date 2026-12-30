// One-click withdrawal of the marketing e-mail consent (marketing_consents), for the link and the
// List-Unsubscribe headers (listUnsubscribeHeaders in digestUnsubscribe.js) of every marketing e-mail.
// The token works like the digest's (unsubscribeToken.js) under its own purpose, so neither link can
// switch the other list off. All it can do is withdraw that person's consent.
import { unsubscribeQuery, unsubscribeToken, unsubscribeTokenValid } from './unsubscribeToken.js'

const PURPOSE = 'marketing-unsubscribe:'

/** The token for this profile id. */
export function marketingUnsubscribeToken(userId, key) {
  return unsubscribeToken(PURPOSE, userId, key)
}

/** True when token is this id's token. A malformed id or an empty key never matches. */
export function marketingUnsubscribeValid(userId, token, key) {
  return unsubscribeTokenValid(PURPOSE, userId, token, key)
}

/**
 * pageUrl: the link in the e-mail, a page that says what happened. oneClickUrl: the
 * List-Unsubscribe address a mail client POSTs to (through the /edge proxy).
 */
export function marketingUnsubscribeUrls(siteUrl, userId, token) {
  const q = unsubscribeQuery(userId, token)
  return {
    pageUrl: `${siteUrl}/wypisz-marketing?${q}`,
    oneClickUrl: `${siteUrl}/edge/marketing-unsubscribe?${q}`,
  }
}
