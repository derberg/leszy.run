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
// never a skipped limit).

export const CONTRIBUTION_LIMIT = 20
export const ANON_IP_HOURLY_LIMIT = 5
export const ANON_IP_LIMIT = 10
export const ANON_GLOBAL_LIMIT = 500
export const HOUR_SECONDS = 60 * 60
export const DAY_SECONDS = 24 * HOUR_SECONDS

export const ANONYMOUS_TYPES = Object.freeze(['event_report', 'event_submission'])

/**
 * @param {{ type: string, userId?: string|null, ip?: string|null }} args
 * @returns {{ allowed: false } | { allowed: true, throttles: { key: string, limit: number, windowSeconds: number }[] }}
 */
export function contributionAccess({ type, userId, ip }) {
  if (userId) {
    return { allowed: true, throttles: [{ key: `contribution:${userId}`, limit: CONTRIBUTION_LIMIT, windowSeconds: DAY_SECONDS }] }
  }
  if (!ANONYMOUS_TYPES.includes(type)) return { allowed: false }
  return {
    allowed: true,
    throttles: [
      { key: `contribution-anon-ip-hour:${ip || 'unknown'}`, limit: ANON_IP_HOURLY_LIMIT, windowSeconds: HOUR_SECONDS },
      { key: `contribution-anon-ip:${ip || 'unknown'}`, limit: ANON_IP_LIMIT, windowSeconds: DAY_SECONDS },
      { key: 'contribution-anon', limit: ANON_GLOBAL_LIMIT, windowSeconds: DAY_SECONDS },
    ],
  }
}
