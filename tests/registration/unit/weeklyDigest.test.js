// The weekly digest of watched races (supabase/functions/_shared/weeklyDigest.js, run by the
// weekly-digest edge function from pg_cron).
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  eventIsStillAhead, pickDigestNotifications, digestSince, digestTooSoon, digestEmail, runWeeklyDigest, LOOKBACK_DAYS,
} from '../../../supabase/functions/_shared/weeklyDigest.js'
import { digestUnsubscribeToken, digestUnsubscribeValid, digestUnsubscribeUrls } from '../../../supabase/functions/_shared/digestUnsubscribe.js'
import { buildSendGridBody } from '../../../supabase/functions/_shared/email.js'

const KEY = 'test-signing-key-not-real'

const TODAY = '2026-09-29'

describe('eventIsStillAhead', () => {
  it('keeps an active race that has not happened yet', () => {
    assert.equal(eventIsStillAhead({ status: 'active', date: '2026-10-05' }, TODAY), true)
    assert.equal(eventIsStillAhead({ status: 'active', date: TODAY }, TODAY), true)
  })

  it('drops a race that already happened', () => {
    assert.equal(eventIsStillAhead({ status: 'active', date: '2026-09-01' }, TODAY), false)
  })

  it('drops an event the admin rejected, whatever its date', () => {
    assert.equal(eventIsStillAhead({ status: 'rejected', date: '2026-10-05' }, TODAY), false)
    assert.equal(eventIsStillAhead({ status: 'pending', date: '2026-10-05' }, TODAY), false)
  })

  it('keeps a cancelled race — the follower wants to hear that one', () => {
    assert.equal(eventIsStillAhead({ status: 'cancelled', date: '2026-10-05' }, TODAY), true)
  })

  it('drops an event it cannot date rather than guessing', () => {
    assert.equal(eventIsStillAhead({ status: 'active', date: null }, TODAY), false)
    assert.equal(eventIsStillAhead(null, TODAY), false)
  })
})

describe('pickDigestNotifications', () => {
  const ev = (over = {}) => ({ name: 'Bieg', date: '2026-10-05', status: 'active', ...over })
  const notif = (over = {}) => ({
    event_id: 'e1', type: 'deadline_soon', created_at: '2026-09-28T08:00:00Z',
    calendar_events: ev(), ...over,
  })

  it('keeps a notification raised after the user starred the race', () => {
    const out = pickDigestNotifications([notif()], new Map([['e1', '2026-09-01T00:00:00Z']]), '2026-09-22T00:00:00Z', TODAY)
    assert.equal(out.length, 1)
  })

  it('drops one raised before the user starred it — they were told nothing new', () => {
    const out = pickDigestNotifications([notif({ type: 'registration_opened' })], new Map([['e1', '2026-09-29T00:00:00Z']]), '2026-09-22T00:00:00Z', TODAY)
    assert.deepEqual(out, [])
  })

  it('keeps a deadline_soon for someone who starred the race inside its window, once', () => {
    // window opened 2026-09-28 08:00, starred 2026-09-29: the warning matters most now
    const fav = new Map([['e1', '2026-09-29T00:00:00Z']])
    assert.equal(pickDigestNotifications([notif()], fav, '2026-09-22T00:00:00Z', TODAY).length, 1)
    // mailed after the star: not again
    assert.deepEqual(pickDigestNotifications([notif()], fav, '2026-09-29T06:00:00Z', TODAY), [])
  })

  it('drops a race that has already been run', () => {
    const out = pickDigestNotifications(
      [notif({ calendar_events: ev({ date: '2026-09-02' }) })],
      new Map([['e1', '2026-09-01T00:00:00Z']]), '2026-09-22T00:00:00Z', TODAY,
    )
    assert.deepEqual(out, [])
  })

  it('drops a rejected event — its public page does not exist, so the link is dead', () => {
    const out = pickDigestNotifications(
      [notif({ calendar_events: ev({ status: 'rejected' }) })],
      new Map([['e1', '2026-09-01T00:00:00Z']]), '2026-09-22T00:00:00Z', TODAY,
    )
    assert.deepEqual(out, [])
  })

  it('drops anything the user was already mailed about', () => {
    const out = pickDigestNotifications([notif()], new Map([['e1', '2026-09-01T00:00:00Z']]), '2026-09-29T00:00:00Z', TODAY)
    assert.deepEqual(out, [], 'a notification older than this user last digest must not be re-sent')
  })

  it('ignores an event the user does not follow', () => {
    const out = pickDigestNotifications([notif()], new Map([['other', '2026-09-01T00:00:00Z']]), '2026-09-22T00:00:00Z', TODAY)
    assert.deepEqual(out, [])
  })
})

describe('digest window', () => {
  const now = Date.parse('2026-12-21T08:00:00Z')
  it('starts at the last digest, but at most LOOKBACK_DAYS back', () => {
    assert.equal(digestSince('2026-12-14T08:00:00Z', now), '2026-12-14T08:00:00Z')
    assert.equal(digestSince(null, now), new Date(now - LOOKBACK_DAYS * 86_400_000).toISOString())
    assert.equal(digestSince('2026-01-01T00:00:00Z', now), new Date(now - LOOKBACK_DAYS * 86_400_000).toISOString())
  })
  it('never mails one person twice within six days', () => {
    assert.equal(digestTooSoon('2026-12-20T08:00:00Z', now), true)
    assert.equal(digestTooSoon('2026-12-14T08:00:00Z', now), false)
    assert.equal(digestTooSoon(null, now), false)
  })
})

describe('digestEmail', () => {
  it('escapes the user name and the race name, and links the calendar page', () => {
    const m = digestEmail({
      username: '<b>ola</b>',
      items: [{ type: 'registration_opened', calendar_events: { name: 'Bieg <Łosia>', date: '2027-01-16' } }],
      siteUrl: 'https://www.leszy.run',
      unsubscribeUrl: 'https://www.leszy.run/wypisz-podsumowanie?u=x&t=y',
    })
    assert.match(m.html, />Wypisz się</)
    assert.match(m.text, /Wypisz się: https:\/\/www\.leszy\.run\/wypisz-podsumowanie\?u=x&t=y/)
    assert.doesNotMatch(m.html, /<b>ola<\/b>/)
    assert.match(m.html, /&lt;b&gt;ola&lt;\/b&gt;/)
    assert.match(m.html, /Bieg &lt;Łosia&gt;/)
    assert.match(m.html, /https:\/\/www\.leszy\.run\/kalendarz\/bieg-losia-2027-01-16/)
    assert.match(m.text, /Zapisy ruszyły: Bieg <Łosia>\nhttps:\/\/www\.leszy\.run\/kalendarz\/bieg-losia-2027-01-16/)
    assert.match(m.subject, /LESZY\.RUN/)
  })
})

// A minimal stand-in for the supabase-js query builder: enough for runWeeklyDigest.
function fakeAdmin(tables) {
  const log = []
  function builder(table) {
    const st = { table, filters: [], update: null }
    const apply = () => {
      let rows = tables[table]
      for (const f of st.filters) rows = rows.filter(f)
      return rows
    }
    const run = () => {
      if (st.update) {
        const hit = apply()
        for (const r of hit) Object.assign(r, st.update)
        log.push({ table, update: st.update, count: hit.length })
        return { data: hit.map((r) => ({ id: r.id })), error: null }
      }
      return { data: apply().map((r) => ({ ...r })), error: null }
    }
    const b = {
      select: () => b,
      update: (v) => { st.update = v; return b },
      eq: (k, v) => { st.filters.push((r) => r[k] === v); return b },
      is: (k, v) => { st.filters.push((r) => (r[k] ?? null) === v); return b },
      not: (k, _op, v) => { st.filters.push((r) => (r[k] ?? null) !== v); return b },
      in: (k, vs) => { st.filters.push((r) => vs.includes(r[k])); return b },
      gte: (k, v) => { st.filters.push((r) => r[k] >= v); return b },
      order: () => b,
      range: async (from, to) => { const r = run(); return { ...r, data: r.data.slice(from, to + 1) } },
      then: (res, rej) => Promise.resolve(run()).then(res, rej),
    }
    return b
  }
  return { from: builder, log }
}

describe('runWeeklyDigest', () => {
  const now = Date.parse('2026-12-21T08:00:00Z')
  const event = { id: 'e1', name: 'NieboCross', date: '2027-04-18', status: 'active', registration_deadline: '2027-04-17' }
  const tables = () => ({
    profiles: [
      { id: 'u1', email: 'a@example.pl', username: 'ola', digest_sent_at: null, weekly_digest: true, deleted_at: null },
      { id: 'u2', email: 'b@example.pl', username: null, digest_sent_at: '2026-12-19T08:00:00Z', weekly_digest: true, deleted_at: null },
      { id: 'u3', email: 'c@example.pl', username: null, digest_sent_at: null, weekly_digest: false, deleted_at: null },
    ],
    event_favorites: [
      { user_id: 'u1', event_id: 'e1', created_at: '2026-11-21T10:00:00Z' },
      { user_id: 'u2', event_id: 'e1', created_at: '2026-11-21T10:00:00Z' },
      { user_id: 'u3', event_id: 'e1', created_at: '2026-11-21T10:00:00Z' },
    ],
    event_notifications: [
      { event_id: 'e1', type: 'registration_opened', created_at: '2026-12-15T10:00:00Z', calendar_events: event },
    ],
    calendar_events: [event],
  })

  it('mails a subscriber their news once, stamps them, and skips one mailed two days ago', async () => {
    const t = tables()
    const admin = fakeAdmin(t)
    const sent = []
    const out = await runWeeklyDigest(admin, { signingKey: KEY, send: async (m) => { sent.push(m); return { ok: true, status: 202 } }, now })
    assert.deepEqual(sent.map((m) => m.to), ['a@example.pl'], 'not u2 (too soon), not u3 (digest off)')
    assert.equal(out.sent, 1)
    assert.equal(out.skipped, 1)
    assert.equal(t.profiles[0].digest_sent_at, new Date(now).toISOString())

    const again = await runWeeklyDigest(fakeAdmin(t), { signingKey: KEY, send: async (m) => { sent.push(m); return { ok: true } }, now: now + 3_600_000 })
    assert.equal(again.sent, 0, 'a second run the same day mails nobody')
    assert.equal(sent.length, 1)
  })

  it('a refused send puts the old stamp back, so the next run tries again', async () => {
    const t = tables()
    const out = await runWeeklyDigest(fakeAdmin(t), { signingKey: KEY, send: async () => ({ ok: false, status: 400 }), now })
    assert.equal(out.failed, 1)
    assert.equal(t.profiles[0].digest_sent_at, null)
  })

  it('a send with an unknown outcome keeps the claim: never two copies', async () => {
    const t = tables()
    const out = await runWeeklyDigest(fakeAdmin(t), { signingKey: KEY, send: async () => { throw Object.assign(new Error('timeout'), { deliveryUnknown: true }) }, now })
    assert.equal(out.unknown, 1)
    assert.equal(t.profiles[0].digest_sent_at, new Date(now).toISOString())
  })

  it('a user another run already claimed is not mailed', async () => {
    const t = tables()
    const admin = fakeAdmin(t)
    let sends = 0
    // The other run stamps u1 between this run's read and its claim.
    const send = async () => { sends++; return { ok: true } }
    const origFrom = admin.from
    let stolen = false
    admin.from = (table) => {
      if (table === 'profiles' && !stolen && t.profiles[0].digest_sent_at === null && admin.log.length === 0) {
        const b = origFrom(table)
        const origUpdate = b.update
        b.update = (v) => { stolen = true; t.profiles[0].digest_sent_at = '2026-12-21T07:59:00Z'; return origUpdate(v) }
        return b
      }
      return origFrom(table)
    }
    const out = await runWeeklyDigest(admin, { signingKey: KEY, send, now })
    assert.equal(sends, 0)
    assert.equal(out.skipped, 2)
  })

  it('a dry run sends and stamps nothing', async () => {
    const t = tables()
    const out = await runWeeklyDigest(fakeAdmin(t), { signingKey: KEY, send: async () => { throw new Error('no') }, now, dryRun: true })
    assert.equal(out.wouldSend, 1)
    assert.equal(t.profiles[0].digest_sent_at, null)
  })

  it('a missed Monday loses nothing: news from two weeks ago still reaches a user never mailed', async () => {
    const t = tables()
    t.event_notifications[0].created_at = '2026-12-02T10:00:00Z'
    const sent = []
    await runWeeklyDigest(fakeAdmin(t), { signingKey: KEY, send: async (m) => { sent.push(m); return { ok: true } }, now })
    assert.equal(sent.length, 1)
  })
})

describe('runWeeklyDigest time budget', () => {
  it('leaves users unclaimed once the budget is spent, for the next hourly call', async () => {
    const now = Date.parse('2026-12-21T08:00:00Z')
    const ev = { id: 'e1', name: 'NieboCross', date: '2027-04-18', status: 'active', registration_deadline: null }
    const t = {
      profiles: [
        { id: 'u1', email: 'a@example.pl', digest_sent_at: null, weekly_digest: true, deleted_at: null },
        { id: 'u2', email: 'b@example.pl', digest_sent_at: null, weekly_digest: true, deleted_at: null },
      ],
      event_favorites: ['u1', 'u2'].map((u) => ({ user_id: u, event_id: 'e1', created_at: '2026-11-21T10:00:00Z' })),
      event_notifications: [{ event_id: 'e1', type: 'registration_opened', created_at: '2026-12-15T10:00:00Z', calendar_events: ev }],
      calendar_events: [ev],
    }
    let tick = 0
    const clock = () => (tick++ < 2 ? 0 : 200_000) // the first user is inside the budget, the second is not
    const out = await runWeeklyDigest(fakeAdmin(t), { signingKey: KEY, send: async () => ({ ok: true }), now, budgetMs: 100_000, clock })
    assert.equal(out.sent, 1)
    assert.equal(out.deferred, 1)
    assert.equal(t.profiles[1].digest_sent_at, null, 'not claimed: the next call mails them')
  })
})

describe('one-click unsubscribe', () => {
  const id = '00000000-0000-4000-8000-000000000001'
  it('signs a profile id, and the token opens only that id', async () => {
    const t = await digestUnsubscribeToken(id, KEY)
    assert.match(t, /^[A-Za-z0-9_-]{43}$/)
    assert.equal(await digestUnsubscribeValid(id, t, KEY), true)
    assert.equal(await digestUnsubscribeValid('00000000-0000-4000-8000-000000000002', t, KEY), false)
    assert.equal(await digestUnsubscribeValid(id, t, 'another-key'), false)
    assert.equal(await digestUnsubscribeValid(id, t.slice(0, -1) + (t.endsWith('A') ? 'B' : 'A'), KEY), false)
    assert.equal(await digestUnsubscribeValid(id, t, ''), false, 'no key, no match')
    assert.equal(await digestUnsubscribeValid('not-a-uuid', t, KEY), false)
    assert.equal(await digestUnsubscribeValid(id, undefined, KEY), false)
  })

  it('every digest carries the link and the List-Unsubscribe headers, with click tracking off', async () => {
    const now = Date.parse('2026-12-21T08:00:00Z')
    const ev = { id: 'e1', name: 'NieboCross', date: '2027-04-18', status: 'active', registration_deadline: null }
    const t = {
      profiles: [{ id, email: 'a@example.pl', digest_sent_at: null, weekly_digest: true, deleted_at: null }],
      event_favorites: [{ user_id: id, event_id: 'e1', created_at: '2026-11-21T10:00:00Z' }],
      event_notifications: [{ event_id: 'e1', type: 'registration_opened', created_at: '2026-12-15T10:00:00Z', calendar_events: ev }],
      calendar_events: [ev],
    }
    const sent = []
    await runWeeklyDigest(fakeAdmin(t), { signingKey: KEY, send: async (m) => { sent.push(m); return { ok: true } }, now, siteUrl: 'https://www.leszy.run' })
    const { pageUrl, oneClickUrl } = digestUnsubscribeUrls('https://www.leszy.run', id, await digestUnsubscribeToken(id, KEY))
    assert.equal(sent.length, 1)
    assert.ok(sent[0].html.includes(pageUrl.replace(/&/g, '&amp;')))
    assert.ok(sent[0].text.includes(pageUrl))
    assert.deepEqual(sent[0].headers, { 'List-Unsubscribe': `<${oneClickUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' })
    assert.equal(sent[0].noTracking, true)
    assert.match(oneClickUrl, /^https:\/\/www\.leszy\.run\/edge\/digest-unsubscribe\?u=/)
  })

  it('the SendGrid body carries extra headers only when given', () => {
    const base = { to: 'a@example.pl', subject: 's', text: 't' }
    assert.equal(buildSendGridBody(base, 'from@example.pl').headers, undefined)
    assert.deepEqual(buildSendGridBody({ ...base, headers: { 'List-Unsubscribe': '<https://x>' } }, 'from@example.pl').headers, { 'List-Unsubscribe': '<https://x>' })
  })
})

describe('deadline_soon in the digest', () => {
  const now = Date.parse('2027-04-12T08:00:00Z')
  const ev = (over = {}) => ({ id: 'c1', name: 'NieboCross', date: '2027-04-18', status: 'active', registration_deadline: '2027-04-17', source: 'leszyrun', source_id: 'ev-1', ...over })
  const world = (event, registrations = []) => ({
    profiles: [
      { id: 'runner', email: 'r@example.pl', digest_sent_at: null, weekly_digest: true, deleted_at: null },
      { id: 'fan', email: 'f@example.pl', digest_sent_at: null, weekly_digest: true, deleted_at: null },
    ],
    event_favorites: ['runner', 'fan'].map((u) => ({ user_id: u, event_id: 'c1', created_at: '2027-01-01T10:00:00Z' })),
    event_notifications: [],
    calendar_events: [event],
    registrations,
  })
  const run = async (t) => {
    const sent = []
    await runWeeklyDigest(fakeAdmin(t), { signingKey: KEY, send: async (m) => { sent.push(m.to); return { ok: true } }, now })
    return sent
  }

  it('is not mailed to someone already entered in the race, only to who still can enter', async () => {
    const t = world(ev(), [{ id: 'r1', event_id: 'ev-1', status: 'confirmed', profile_id: 'runner', registered_by_profile_id: null, guardian_profile_id: null }])
    assert.deepEqual(await run(t), ['f@example.pl'])
  })

  it('counts the person who registered the entry and the guardian', async () => {
    const t = world(ev(), [{ id: 'r1', event_id: 'ev-1', status: 'confirmed', profile_id: null, registered_by_profile_id: 'fan', guardian_profile_id: 'runner' }])
    assert.deepEqual(await run(t), [])
  })

  it('an unpaid entry holds no place: its holder still gets the nudge', async () => {
    const t = world(ev(), [{ id: 'r1', event_id: 'ev-1', status: 'pending_payment', profile_id: 'runner', registered_by_profile_id: null, guardian_profile_id: null }])
    assert.deepEqual(await run(t), ['r@example.pl', 'f@example.pl'])
  })

  it('a cancelled entry does not count', async () => {
    const t = world(ev(), [{ id: 'r1', event_id: 'ev-1', status: 'cancelled', profile_id: 'runner', registered_by_profile_id: null, guardian_profile_id: null }])
    assert.deepEqual(await run(t), ['r@example.pl', 'f@example.pl'])
  })

  it('is never mailed for a cancelled race', async () => {
    assert.deepEqual(await run(world(ev({ status: 'cancelled' }))), [])
  })
})
