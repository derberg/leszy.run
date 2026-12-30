// The token of a one-click unsubscribe link: an HMAC-SHA256 of the list's purpose and the profile id
// under a key only the edge functions hold. The purpose keeps the lists apart: a token of one never
// opens another. Used by digestUnsubscribe.js and marketingUnsubscribe.js.
//
// Plain JS on Web Crypto: the edge functions and the node:test suite share it.
import { sameSecret } from './sameSecret.js'

const encoder = new TextEncoder()
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

function base64url(bytes) {
  let s = ''
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** The token for this profile id on the list named by purpose. */
export async function unsubscribeToken(purpose, userId, key) {
  if (!key) throw new Error('unsubscribe token: no signing key')
  const k = await crypto.subtle.importKey('raw', encoder.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return base64url(await crypto.subtle.sign('HMAC', k, encoder.encode(purpose + userId)))
}

/** True when token is this id's token for purpose. A malformed id or an empty key never matches. */
export async function unsubscribeTokenValid(purpose, userId, token, key) {
  if (typeof userId !== 'string' || !UUID_RE.test(userId) || !key) return false
  return sameSecret(String(token ?? ''), await unsubscribeToken(purpose, userId, key))
}

/** The query string both addresses of an unsubscribe link carry. */
export function unsubscribeQuery(userId, token) {
  return `u=${encodeURIComponent(userId)}&t=${encodeURIComponent(token)}`
}
