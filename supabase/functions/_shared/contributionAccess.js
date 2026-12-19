// Who may send a contribution, and which counters it spends.
//
// An event report („Zgłoś problem”) and an event submission („Dodaj wydarzenie”)
// are open to anybody, logged in or not: a wrong date or a missing race is worth
// hearing about from whoever noticed it, and every one of them still waits in an
// admin's review queue before it changes anything public. General feedback stays
// login-only.
//
// A logged-in person spends their own counter (20 a day), as before. An anonymous
// sender has no identity, so they spend per-address counters (5 an hour, 10 a day)
// AND one shared by every anonymous sender: a caller rotating addresses gets past
// the first but not the second, so the review queue can never fill faster than
// ANON_GLOBAL_LIMIT a day. That cap is set well above honest anonymous traffic,
// because whoever exhausts it locks out every anonymous sender until the window
// rolls (logged-in people spend their own counter and are never affected). The
// address comes from clientIp() (a missing one is the shared 'unknown' bucket,
// never a skipped limit). An IPv6 address counts by its /64, the block one
// subscriber holds, so cycling addresses inside it does not reset the counters.
// Reports and submissions have separate shared caps, so a flood of one never
// locks out the other.

export const CONTRIBUTION_LIMIT = 20
export const ANON_IP_HOURLY_LIMIT = 5
export const ANON_IP_LIMIT = 10
export const ANON_GLOBAL_LIMIT = 250
export const HOUR_SECONDS = 60 * 60
export const DAY_SECONDS = 24 * HOUR_SECONDS

export const ANONYMOUS_TYPES = Object.freeze(['event_report', 'event_submission'])

/**
 * @param {{ type: string, userId?: string|null, ip?: string|null }} args
 * @returns {{ allowed: false } | { allowed: true, throttles: { key: string, limit: number, windowSeconds: number }[] }}
 */
/** The address a counter keys on: an IPv4 address as is, an IPv6 address as its /64. */
export function ipBucket(ip) {
  if (!ip) return 'unknown'
  if (!ip.includes(':')) return ip
  ip = ip.split('%')[0] // a zone id (fe80::1%eth0) is not part of the address
  // An IPv4-mapped IPv6 address (::ffff:1.2.3.4, or ::ffff:0102:0304) is that IPv4 address.
  const mapped = ip.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i)
  if (mapped) return mapped[1]
  const mappedHex = ip.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i)
  if (mappedHex) {
    const [hi, lo] = [parseInt(mappedHex[1], 16), parseInt(mappedHex[2], 16)]
    return [hi >> 8, hi & 255, lo >> 8, lo & 255].join('.')
  }
  let [head, tail] = ip.toLowerCase().split('::')
  const left = head ? head.split(':') : []
  const right = tail !== undefined && tail ? tail.split(':') : []
  const groups = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right]
  return groups.slice(0, 4).map((g) => (g || '0').replace(/^0+(?=.)/, '')).join(':') + '::/64'
}

export function contributionAccess({ type, userId, ip }) {
  if (userId) {
    return { allowed: true, throttles: [{ key: `contribution:${userId}`, limit: CONTRIBUTION_LIMIT, windowSeconds: DAY_SECONDS }] }
  }
  if (!ANONYMOUS_TYPES.includes(type)) return { allowed: false }
  return {
    allowed: true,
    throttles: [
      { key: `contribution-anon-ip-hour:${ipBucket(ip)}`, limit: ANON_IP_HOURLY_LIMIT, windowSeconds: HOUR_SECONDS },
      { key: `contribution-anon-ip:${ipBucket(ip)}`, limit: ANON_IP_LIMIT, windowSeconds: DAY_SECONDS },
      { key: `contribution-anon:${type}`, limit: ANON_GLOBAL_LIMIT, windowSeconds: DAY_SECONDS },
    ],
  }
}
