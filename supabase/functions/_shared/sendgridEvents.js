// SendGrid's signed event webhook (spec docs/superpowers/specs/2026-11-30-email-delivery-issues-design.md §2).
// Plain ESM on WebCrypto only: runs in Deno (the sendgrid-events function) and Node (the tests).
import { KINDS, ROLES } from './emailTags.js'
import { redactDpay } from './registration/redactDpay.js'
import { isUuid } from './registration/organizerEvent.js'

// A signed request older or newer than this is refused, so a captured one cannot be replayed later.
export const MAX_SKEW_SECONDS = 600
export const REASON_MAX = 300
const STORED = { delivered: 'delivered', dropped: 'dropped' }
const encoder = new TextEncoder()

function fromBase64(b64) {
  if (typeof b64 !== 'string' || !b64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) return null
  try {
    const bin = atob(b64)
    const out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
    return out
  } catch {
    return null
  }
}

// DER `SEQUENCE { INTEGER r, INTEGER s }` → IEEE P1363 r‖s (32 bytes each), which WebCrypto wants.
// null for anything that is not exactly that shape.
function derToP1363(der) {
  if (!der || der.length < 8 || der[0] !== 0x30) return null
  let at = 2
  let seqLen = der[1]
  if (seqLen & 0x80) {
    if (seqLen !== 0x81) return null
    seqLen = der[2]
    at = 3
  }
  if (at + seqLen !== der.length) return null
  const out = new Uint8Array(64)
  for (const offset of [0, 32]) {
    if (der[at] !== 0x02) return null
    const len = der[at + 1]
    let int = der.subarray(at + 2, at + 2 + len)
    if (int.length !== len || len === 0) return null
    while (int.length > 1 && int[0] === 0) int = int.subarray(1)
    if (int.length > 32) return null
    out.set(int, offset + 32 - int.length)
    at += 2 + len
  }
  return at === der.length ? out : null
}

/**
 * SendGrid's signature: ECDSA P-256 / SHA-256 over `timestamp + rawBody`, the signature base64 DER
 * (header X-Twilio-Email-Event-Webhook-Signature), the public key base64 DER SPKI (from SendGrid's
 * Event Webhook settings). False for anything that does not verify, never a throw.
 */
export async function verifySendGridSignature({ publicKeyB64, signatureB64, timestamp, rawBody, now = Date.now() }) {
  if (typeof timestamp !== 'string' || !/^\d{1,12}$/.test(timestamp) || typeof rawBody !== 'string') return false
  if (Math.abs(now / 1000 - Number(timestamp)) > MAX_SKEW_SECONDS) return false
  const spki = fromBase64(publicKeyB64)
  const sig = derToP1363(fromBase64(signatureB64))
  if (!spki || !sig) return false
  try {
    const key = await crypto.subtle.importKey('spki', spki, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'])
    return await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, sig, encoder.encode(timestamp + rawBody))
  } catch {
    return false
  }
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(text))
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

/** email_delivery_events.address_sha256 of an address: SHA-256 (hex) of the lower-cased UTF-8 text. */
export const addressSha256 = (address) => sha256Hex(String(address).toLowerCase())

function outcomeOf(e) {
  if (e.event === 'bounce') return e.type === 'blocked' ? 'blocked' : 'bounced'
  return STORED[e.event] ?? null
}

const optionalText = (v) => (typeof v === 'string' && v ? v : null)

/**
 * The email_delivery_events rows for a SendGrid event batch: only LESZY.RUN's registration mail
 * (`app = 'leszyrun'` with at least one registration id) and only delivered / bounce / dropped.
 * One row per registration in the tags. An event whose tags or fields are malformed is dropped,
 * never stored: SendGrid retries a non-2xx answer, so a bad event must not fail the batch.
 */
export async function eventRows(events) {
  if (!Array.isArray(events)) return []
  const rows = []
  for (const e of events) {
    if (!e || typeof e !== 'object' || e.app !== 'leszyrun') continue
    const outcome = outcomeOf(e)
    if (!outcome) continue
    if (!KINDS.includes(e.kind) || !ROLES.includes(e.to_role) || !isUuid(e.event_id)) continue
    if (e.order_id != null && e.order_id !== '' && !isUuid(e.order_id)) continue
    if (typeof e.registration_ids !== 'string') continue
    const ids = [...new Set(e.registration_ids.split(',').map((id) => id.trim()).filter(Boolean))]
    if (!ids.length || !ids.every(isUuid)) continue
    if (typeof e.sg_event_id !== 'string' || !e.sg_event_id) continue
    if (typeof e.email !== 'string' || !e.email.trim()) continue
    const seconds = Number(e.timestamp)
    if (!Number.isFinite(seconds) || seconds <= 0) continue
    const reason = typeof e.reason === 'string' && e.reason ? redactDpay(e.reason).slice(0, REASON_MAX) : null
    const base = {
      event_id: e.event_id.toLowerCase(),
      order_id: optionalText(e.order_id)?.toLowerCase() ?? null,
      kind: e.kind,
      ref_id: optionalText(e.ref_id),
      to_role: e.to_role,
      outcome,
      reason,
      address_sha256: await addressSha256(e.email),
      sg_event_id: e.sg_event_id,
      sg_message_id: optionalText(e.sg_message_id),
      occurred_at: new Date(seconds * 1000).toISOString(),
    }
    for (const id of ids) rows.push({ registration_id: id.toLowerCase(), ...base })
  }
  return rows
}
