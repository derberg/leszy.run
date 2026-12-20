// The weekly e-mail digest of watched (starred) races.
//
// For every profile with weekly_digest = true: what happened on the races they star since they
// starred them and since their last digest, at most LOOKBACK_DAYS back. Two kinds of news:
// `registration_opened` rows of event_notifications (a calendar_events trigger writes them) and
// `deadline_soon`, derived from the race (deadlineSoon.js, the rule the in-app feed uses, so the
// e-mail and the badge cannot disagree).
//
// It ran on the operator's Mac in the scheduler container until 2026-12. Between 2026-07-20 and
// 2026-12-14 its Monday trigger fired on 9 of 22 Mondays (the Mac slept) and not one digest was
// ever sent. pg_cron now calls the weekly-digest edge function (migration
// 20261220120000_weekly_digest_cron.sql), and the run stamps registration_job_heartbeats, so the
// registration watchdog alerts when the Monday run stops.
//
// Plain JS, no Deno globals: the node:test suite imports it as is.
import { deadlineSoonFor, deadlineSoonSeenFrom } from './deadlineSoon.js'
import { digestUnsubscribeToken, digestUnsubscribeUrls, listUnsubscribeHeaders } from './digestUnsubscribe.js'

// Not just the last week: a run that failed or never happened must not lose that week's news.
// digest_sent_at keeps anything from being mailed twice; the cap keeps a first digest from reaching
// back to stale news.
export const LOOKBACK_DAYS = 30
// Never two digests to one person within this time, whatever calls the function.
export const MIN_GAP_DAYS = 6
export const DIGEST_JOB = 'weekly-digest'
// Stop claiming new users after this long, well inside the edge function's wall-clock limit. The
// users left are not claimed, and pg_cron calls again every hour of Monday morning (migration
// 20261220120000), so the next call mails them; MIN_GAP_DAYS keeps those already mailed out.
export const BUDGET_MS = 100_000
// A UUID costs 39 characters of URL once encoded: 100 of them keep a request under 4 KB.
const IN_CHUNK = 100

const DAY_MS = 24 * 60 * 60 * 1000

// `cancelled` keeps a race whose registration had opened before it was called off (its page says
// so); `pending` and `rejected` have no public page to link to. There is no cancellation notice.
const NOTIFIABLE_STATUSES = new Set(['active', 'cancelled'])

export function eventIsStillAhead(event, todayIso) {
  if (!event) return false
  if (!NOTIFIABLE_STATUSES.has(event.status)) return false
  if (!event.date) return false // undated: nothing to promise, and the slug would be wrong
  return event.date >= todayIso
}

/**
 * The lines of one user's digest.
 *
 * @param notifs   rows { event_id, type, created_at, calendar_events } (stored and derived)
 * @param favMap   Map<event_id, starred_at ISO> for THIS user
 * @param sinceIso nothing from before this reaches the user (their last digest, or the lookback)
 * @param todayIso YYYY-MM-DD
 */
export function pickDigestNotifications(notifs, favMap, sinceIso, todayIso) {
  return (notifs ?? []).filter((n) => {
    const starredAt = favMap?.get(n.event_id)
    if (!starredAt) return false
    // A deadline_soon is dated from its window: someone who starred inside it still gets it once.
    const createdAt = n.type === 'deadline_soon' ? deadlineSoonSeenFrom(n.created_at, starredAt) : n.created_at
    if (new Date(createdAt) <= new Date(starredAt)) return false
    if (sinceIso && new Date(createdAt) <= new Date(sinceIso)) return false
    return eventIsStillAhead(n.calendar_events, todayIso)
  })
}

/** Where a user's window starts: their last digest, but never more than LOOKBACK_DAYS back. */
export function digestSince(digestSentAt, now) {
  const lookbackStart = new Date(now - LOOKBACK_DAYS * DAY_MS).toISOString()
  return digestSentAt && digestSentAt > lookbackStart ? digestSentAt : lookbackStart
}

/** True when this user had a digest too recently for another one. */
export function digestTooSoon(digestSentAt, now) {
  return Boolean(digestSentAt) && now - Date.parse(digestSentAt) < MIN_GAP_DAYS * DAY_MS
}

// The calendar page slug, as public/src/lib/slugify.js builds it.
const POLISH_MAP = { 'ą': 'a', 'ć': 'c', 'ę': 'e', 'ł': 'l', 'ń': 'n', 'ó': 'o', 'ś': 's', 'ź': 'z', 'ż': 'z' }
export function calendarSlug(name, date) {
  const base = (name || '')
    .toLowerCase()
    .replace(/[ąćęłńóśźż]/g, (ch) => POLISH_MAP[ch] || ch)
    .replace(/[^a-z0-9\s]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
  return `${base}-${date}`
}

const TYPE_LABELS = {
  registration_opened: 'Zapisy ruszyły',
  deadline_soon: 'Zostało mniej niż 7 dni do końca zapisów',
}
// A left stripe on each row: acid yellow for good news, amber for deadlines.
const TYPE_ACCENT = { registration_opened: '#BBDD00', deadline_soon: '#F59E0B' }

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (ch) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
))

export const DIGEST_SUBJECT = 'LESZY.RUN — co nowego w obserwowanych biegach'

/**
 * @param {{ username?: string|null, items: Array<{ type, calendar_events }>, siteUrl?: string, unsubscribeUrl: string }} p
 *   unsubscribeUrl: the one-click page (digestUnsubscribe.js), in every digest
 * @returns {{ subject: string, text: string, html: string }}
 */
export function digestEmail({ username, items, siteUrl = 'https://www.leszy.run', unsubscribeUrl }) {
  const rows = items.map((n) => {
    const name = n.calendar_events?.name ?? 'Wydarzenie'
    return {
      label: TYPE_LABELS[n.type] ?? '',
      accent: TYPE_ACCENT[n.type] ?? '#BBDD00',
      name,
      url: `${siteUrl}/kalendarz/${calendarSlug(name, n.calendar_events?.date)}`,
    }
  })
  const hello = `Cześć${username ? ` ${username}` : ''}! Co nowego w Twoich biegach`
  const intro = 'Ostatnio w obserwowanych przez Ciebie biegach wydarzyło się to:'
  const profileUrl = `${siteUrl}/profil`

  const text = [
    hello,
    '',
    intro,
    '',
    ...rows.map((r) => `${r.label}: ${r.name}\n${r.url}\n`),
    `Zarządzaj obserwowanymi: ${profileUrl}`,
    '',
    'Dostajesz tę wiadomość, bo obserwujesz te biegi na LESZY.RUN.',
    `Wypisz się jednym kliknięciem: ${unsubscribeUrl}`,
  ].join('\n')

  const itemsHtml = rows.map((r) => `
              <tr>
                <td style="padding:0 0 12px 0;">
                  <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;background:#ffffff;border:1px solid #e5e5ea;border-left:3px solid ${r.accent};">
                    <tr>
                      <td style="padding:14px 18px;">
                        <p style="margin:0 0 6px 0;font-size:10px;font-weight:700;letter-spacing:0.14em;text-transform:uppercase;color:#8886a0;">${escapeHtml(r.label)}</p>
                        <a href="${escapeHtml(r.url)}" style="font-size:16px;font-weight:800;line-height:1.3;color:#1a1a28;text-decoration:none;letter-spacing:-0.01em;">${escapeHtml(r.name)}</a>
                      </td>
                    </tr>
                  </table>
                </td>
              </tr>`).join('\n')

  const html = `<!DOCTYPE html>
<html lang="pl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Co nowego w obserwowanych biegach</title>
</head>
<body style="margin:0;padding:0;background:#f4f4f6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
  <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="background:#f4f4f6;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="max-width:520px;background:#ffffff;border:1px solid #e5e5ea;">
          <tr>
            <td align="center" style="padding:0;">
              <a href="${siteUrl}" style="text-decoration:none;display:block;">
                <img src="${siteUrl}/og-image.png" alt="LESZY.RUN" width="520" style="display:block;width:100%;max-width:520px;height:auto;border:0;"/>
              </a>
            </td>
          </tr>
          <tr>
            <td style="padding:32px 32px 8px 32px;">
              <p style="margin:0 0 8px 0;font-size:11px;font-weight:700;letter-spacing:0.18em;text-transform:uppercase;color:#8886a0;">Podsumowanie tygodnia</p>
              <h1 style="margin:0 0 8px 0;font-size:22px;font-weight:800;line-height:1.3;color:#1a1a28;letter-spacing:-0.01em;">
                ${escapeHtml(hello)}
              </h1>
              <p style="margin:0;font-size:14px;line-height:1.6;color:#525266;">
                ${intro}
              </p>
            </td>
          </tr>
          <tr>
            <td style="padding:20px 32px 8px 32px;">
              <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;">
                ${itemsHtml}
              </table>
            </td>
          </tr>
          <tr>
            <td align="center" style="padding:16px 32px 8px 32px;">
              <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td align="center" style="background:#BBDD00;">
                    <a href="${profileUrl}" style="display:inline-block;padding:14px 32px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:13px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:#0A0A10;text-decoration:none;white-space:nowrap;">
                      Zarządzaj obserwowanymi
                    </a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:16px 32px 32px 32px;">
              <p style="margin:0;font-size:12px;line-height:1.5;color:#8886a0;border-top:1px solid #e5e5ea;padding-top:16px;">
                Dostajesz tę wiadomość, bo obserwujesz te biegi na LESZY.RUN.
                <a href="${escapeHtml(unsubscribeUrl)}" style="color:#525266;font-weight:700;">Wypisz się jednym kliknięciem</a>.
              </p>
            </td>
          </tr>
          <tr>
            <td align="center" style="padding:0 32px 24px 32px;">
              <p style="margin:0;font-size:11px;line-height:1.5;color:#8886a0;font-weight:600;letter-spacing:0.08em;text-transform:uppercase;">
                <a href="${siteUrl}" style="color:#8886a0;text-decoration:none;">LESZY.RUN</a>
                <span style="color:#cccccc;">&nbsp;·&nbsp;</span>
                <span>Kalendarz biegów w Polsce</span>
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`

  return { subject: DIGEST_SUBJECT, text, html }
}

// PostgREST caps a response at 1000 rows: page through, or rows are silently lost.
async function fetchAll(buildQuery) {
  const pageSize = 1000
  const rows = []
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await buildQuery().range(from, from + pageSize - 1)
    if (error) throw new Error(error.message)
    rows.push(...(data ?? []))
    if (!data || data.length < pageSize) break
  }
  return rows
}

// In chunks: a long `.in()` list makes a URL too long for PostgREST.
async function fetchAllIn(ids, chunk, buildQuery) {
  const out = []
  for (let i = 0; i < ids.length; i += chunk) out.push(...await fetchAll(() => buildQuery(ids.slice(i, i + chunk))))
  return out
}

/**
 * One digest run.
 *
 * Each user is claimed before the e-mail goes out: digest_sent_at moves from the value read to
 * now, conditioned on still holding the value read, so two overlapping runs cannot both mail one
 * person. A send SendGrid refused puts the old value back (the next run tries again); a send whose
 * outcome is unknown (a timeout: SendGrid may have queued it) keeps the claim, so nobody gets the
 * same digest twice.
 *
 * @param admin    a service-role supabase-js client
 * @param opts.send  ({ to, subject, text, html }) => Promise<{ ok, status }> (_shared/email.js)
 * @param opts.now   ms since epoch
 * @param opts.siteUrl
 * @param opts.signingKey  the key of the unsubscribe token (SUPABASE_SERVICE_ROLE_KEY)
 * @param opts.dryRun  build the digests, send and stamp nothing
 * @param opts.budgetMs  stop claiming users after this long (clock: opts.clock)
 * @returns {{ subscribers, sent, failed, unknown, skipped, deferred, wouldSend? }}
 */
export async function runWeeklyDigest(admin, { send, now = Date.now(), siteUrl = 'https://www.leszy.run', signingKey, dryRun = false, budgetMs = BUDGET_MS, clock = Date.now }) {
  const startedAt = clock()
  const todayIso = new Date(now).toISOString().slice(0, 10)
  const out = { subscribers: 0, sent: 0, failed: 0, unknown: 0, skipped: 0, deferred: 0 }
  if (dryRun) out.wouldSend = 0

  const users = await fetchAll(() => admin
    .from('profiles')
    .select('id, email, username, digest_sent_at')
    .eq('weekly_digest', true)
    .is('deleted_at', null)
    .not('email', 'is', null)
    .order('id'))
  out.subscribers = users.length
  if (!users.length) return out

  const favs = await fetchAllIn(users.map((u) => u.id), IN_CHUNK, (ids) => admin
    .from('event_favorites')
    .select('user_id, event_id, created_at')
    .in('user_id', ids)
    .order('user_id').order('event_id'))
  const eventIds = [...new Set(favs.map((f) => f.event_id))]

  const lookbackStart = new Date(now - LOOKBACK_DAYS * DAY_MS).toISOString()
  let notifs = []
  const entered = new Set() // `${profile id}|${calendar event id}` of races the person is entered in
  if (eventIds.length) {
    notifs = await fetchAllIn(eventIds, IN_CHUNK, (ids) => admin
      .from('event_notifications')
      .select('event_id, type, created_at, calendar_events(name, date, status)')
      .eq('type', 'registration_opened')
      .gte('created_at', lookbackStart)
      .in('event_id', ids)
      .order('created_at').order('event_id'))

    // deadline_soon is derived, never read: a stored row could exist once per event, and anyone
    // who starred the race after it was written would never be warned (deadlineSoon.js).
    const events = await fetchAllIn(eventIds, IN_CHUNK, (ids) => admin
      .from('calendar_events')
      .select('id, name, date, status, registration_deadline, source, source_id')
      .in('id', ids)
      .order('id'))
    for (const ev of events) {
      // "Registration closes soon" means nothing for a race that was called off.
      if (ev.status === 'cancelled') continue
      const hit = deadlineSoonFor(ev, todayIso)
      if (hit) notifs.push({ ...hit, calendar_events: ev })
    }

    // Nor for someone already on its start list: a LESZY.RUN entry stars the race by itself
    // (registration_auto_follow), so without this every runner would be told to hurry up and enter
    // the race they entered.
    const leszyrunIds = new Map(events.filter((ev) => ev.source === 'leszyrun' && ev.source_id).map((ev) => [ev.source_id, ev.id]))
    if (leszyrunIds.size) {
      const regs = await fetchAllIn([...leszyrunIds.keys()], IN_CHUNK, (ids) => admin
        .from('registrations')
        .select('id, event_id, profile_id, registered_by_profile_id, guardian_profile_id')
        .in('event_id', ids)
        .in('status', ['confirmed', 'pending_payment'])
        .order('id'))
      for (const r of regs) {
        const calendarId = leszyrunIds.get(r.event_id)
        for (const p of [r.profile_id, r.registered_by_profile_id, r.guardian_profile_id]) {
          if (p) entered.add(`${p}|${calendarId}`)
        }
      }
    }
  }

  const favsByUser = new Map()
  for (const f of favs) {
    if (!favsByUser.has(f.user_id)) favsByUser.set(f.user_id, new Map())
    favsByUser.get(f.user_id).set(f.event_id, f.created_at)
  }

  for (const user of users) {
    const mine = favsByUser.get(user.id)
    if (!mine) continue
    if (digestTooSoon(user.digest_sent_at, now)) { out.skipped++; continue }
    const items = pickDigestNotifications(notifs, mine, digestSince(user.digest_sent_at, now), todayIso)
      .filter((n) => !(n.type === 'deadline_soon' && entered.has(`${user.id}|${n.event_id}`)))
    if (!items.length) continue

    if (clock() - startedAt > budgetMs) { out.deferred++; continue }
    const { pageUrl, oneClickUrl } = digestUnsubscribeUrls(siteUrl, user.id, await digestUnsubscribeToken(user.id, signingKey))
    const mail = digestEmail({ username: user.username, items, siteUrl, unsubscribeUrl: pageUrl })
    if (dryRun) { out.wouldSend++; continue }

    const prev = user.digest_sent_at ?? null
    const stampedAt = new Date(now).toISOString()
    let claim = admin.from('profiles').update({ digest_sent_at: stampedAt }).eq('id', user.id)
    claim = prev === null ? claim.is('digest_sent_at', null) : claim.eq('digest_sent_at', prev)
    const { data: claimed, error: claimErr } = await claim.select('id')
    if (claimErr) throw new Error(`claim failed: ${claimErr.message}`)
    if (!claimed?.length) { out.skipped++; continue } // another run has this user

    let res
    try {
      res = await send({ to: user.email, subject: mail.subject, text: mail.text, html: mail.html, headers: listUnsubscribeHeaders(oneClickUrl),
        // The unsubscribe link carries a token: keep it out of SendGrid's click-tracking redirect.
        noTracking: true })
    } catch (err) {
      // SendGrid may have queued it before the answer was lost: keep the claim, never mail twice.
      console.error(`weekly-digest: send outcome unknown for user ${user.id}: ${err?.message ?? err}`)
      out.unknown++
      continue
    }
    if (res?.ok) { out.sent++; continue }

    console.error(`weekly-digest: send refused for user ${user.id} (status ${res?.status})`)
    out.failed++
    const undo = admin.from('profiles').update({ digest_sent_at: prev }).eq('id', user.id).eq('digest_sent_at', stampedAt)
    const { error: undoErr } = await undo
    if (undoErr) console.error(`weekly-digest: claim not released for user ${user.id}: ${undoErr.message}`)
  }
  return out
}
