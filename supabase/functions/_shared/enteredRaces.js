// Who already holds a place in a race they follow, so "registration closes soon" is not sent to
// them: a LESZY.RUN entry stars its race by itself (registration_auto_follow), and without this
// every runner would be told to hurry up and enter the race they entered. Used by the weekly digest
// and by get-notifications, so the e-mail and the in-app feed agree.
//
// Only a confirmed entry counts: an unpaid order holds no place (P3-R15), and the deadline notice
// is the nudge that gets it paid before it expires.

const IN_CHUNK = 100

/**
 * @param admin    a service-role supabase-js client
 * @param events   calendar_events rows with { id, source, source_id }
 * @param userIds  optional: keep only these profiles
 * @returns Set of `${profile id}|${calendar event id}`
 */
export async function enteredRaceKeys(admin, events, userIds = null) {
  const byEventId = new Map((events ?? [])
    .filter((ev) => ev.source === 'leszyrun' && ev.source_id)
    .map((ev) => [ev.source_id, ev.id]))
  const keys = new Set()
  if (!byEventId.size) return keys
  const only = userIds ? new Set(userIds) : null
  const ids = [...byEventId.keys()]
  for (let i = 0; i < ids.length; i += IN_CHUNK) {
    for (let from = 0; ; from += 1000) {
      const { data, error } = await admin
        .from('registrations')
        .select('id, event_id, profile_id, registered_by_profile_id, guardian_profile_id')
        .in('event_id', ids.slice(i, i + IN_CHUNK))
        .eq('status', 'confirmed')
        .order('id')
        .range(from, from + 999)
      if (error) throw new Error(error.message)
      for (const r of data ?? []) {
        const calendarId = byEventId.get(r.event_id)
        for (const p of [r.profile_id, r.registered_by_profile_id, r.guardian_profile_id]) {
          if (p && (!only || only.has(p))) keys.add(`${p}|${calendarId}`)
        }
      }
      if (!data || data.length < 1000) break
    }
  }
  return keys
}
