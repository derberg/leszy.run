// One-click unsubscribe from the weekly digest of watched races.
//
// Every digest carries a link and the List-Unsubscribe headers (RFC 8058, which Gmail and Yahoo
// require of bulk senders) with the person's id and a token: an HMAC-SHA256 of the id under a key
// only the edge functions hold (SUPABASE_SERVICE_ROLE_KEY, present in every function). Nothing is
// stored, so no column holds it and it needs no purge; it cannot be guessed for somebody else's
// id; and all it can do is switch that person's digest off. A rotated key only breaks old links:
// the switch in Profil → Ustawienia still works.
//
// Plain JS on Web Crypto: the edge functions and the node:test suite share it.
import { sameSecret } from './sameSecret.js'

const PURPOSE = 'weekly-digest-unsubscribe:'
const encoder = new TextEncoder()
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

function base64url(bytes) {
  let s = ''
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** The token for this profile id. */
export async function digestUnsubscribeToken(userId, key) {
  if (!key) throw new Error('digest unsubscribe: no signing key')
  const k = await crypto.subtle.importKey('raw', encoder.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return base64url(await crypto.subtle.sign('HMAC', k, encoder.encode(PURPOSE + userId)))
}

/** True when token is this id's token. A malformed id or an empty key never matches. */
export async function digestUnsubscribeValid(userId, token, key) {
  if (typeof userId !== 'string' || !UUID_RE.test(userId) || !key) return false
  return sameSecret(String(token ?? ''), await digestUnsubscribeToken(userId, key))
}

/**
 * pageUrl: the link in the e-mail, a page that says what happened. oneClickUrl: the
 * List-Unsubscribe address a mail client POSTs to (through the /edge proxy).
 */
export function digestUnsubscribeUrls(siteUrl, userId, token) {
  const q = `u=${encodeURIComponent(userId)}&t=${encodeURIComponent(token)}`
  return {
    pageUrl: `${siteUrl}/wypisz-podsumowanie?${q}`,
    oneClickUrl: `${siteUrl}/edge/digest-unsubscribe?${q}`,
  }
}

/** The SendGrid headers that make the client show its own „Unsubscribe” button. */
export function listUnsubscribeHeaders(oneClickUrl) {
  return {
    'List-Unsubscribe': `<${oneClickUrl}>`,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
  }
}
