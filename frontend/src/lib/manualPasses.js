// Manual checkpoint passes (volunteer entries of an every-pass checkpoint) shown beside a
// relay's laps. Read-only: nothing here counts toward a lap or a standing.

const ms = (v) => new Date(v).getTime()

/**
 * One row per antenna lap / volunteer pass pair, the newest first (a lap before a pass on a tie).
 * A pass pairs only with a lap of its runner's team within windowMs, nearest first, once each.
 * flag: 'no_pass' | 'no_lap' | 'runner_mismatch' | null.
 */
export function pairLapsWithPasses(laps, passes, { teamOf, windowMs = 30000 }) {
  const open = laps.filter(l => !l.deletedAt)
  const cands = []
  for (const lap of open) {
    for (const pass of passes) {
      if (pass.participantId == null) continue
      const team = teamOf(pass.participantId)
      if (!team || team !== lap.teamId) continue
      const dt = Math.abs(ms(lap.closedAt) - ms(pass.observedAt))
      if (dt <= windowMs) cands.push({ lap, pass, dt })
    }
  }
  cands.sort((a, b) => a.dt - b.dt || ms(a.lap.closedAt) - ms(b.lap.closedAt))
  const lapUsed = new Map()
  const passUsed = new Set()
  for (const c of cands) {
    if (lapUsed.has(c.lap.id) || passUsed.has(c.pass.id)) continue
    lapUsed.set(c.lap.id, c.pass)
    passUsed.add(c.pass.id)
  }
  const rows = []
  for (const lap of laps) {
    const pass = lapUsed.get(lap.id) ?? null
    const flag = !pass ? (lap.deletedAt ? null : 'no_pass')
      : lap.participantId && lap.participantId !== pass.participantId ? 'runner_mismatch' : null
    rows.push({ key: `lap-${lap.id}`, teamId: lap.teamId ?? null, lap, pass, flag, at: ms(lap.closedAt), rank: 0 })
  }
  for (const pass of passes) {
    if (passUsed.has(pass.id)) continue
    rows.push({ key: `pass-${pass.id}`, teamId: (pass.participantId != null && teamOf(pass.participantId)) || null, lap: null, pass, flag: 'no_lap', at: ms(pass.observedAt), rank: 1 })
  }
  // A paired row sorts by its later half.
  for (const r of rows) if (r.lap && r.pass) r.at = Math.max(ms(r.lap.closedAt), ms(r.pass.observedAt))
  rows.sort((a, b) => b.at - a.at || a.rank - b.rank)
  return rows.map(({ at, rank, ...row }) => row)
}

/** Passes per participant id (null: a bib nobody in the relay wears), oldest first. */
export function passesByRunner(passes) {
  const map = new Map()
  for (const p of [...passes].sort((a, b) => ms(a.observedAt) - ms(b.observedAt))) {
    const key = p.participantId ?? null
    if (!map.has(key)) map.set(key, [])
    map.get(key).push(p)
  }
  return map
}

/**
 * The passes to show: an `online: false` answer carries none, so keep the last online answer's.
 * prev: { passes } from before; body: the endpoint's { data, online } (or undefined while loading).
 * @returns {{ passes: object[], offline: boolean }} offline only when there are passes to label.
 */
export function keepLastOnline(prev, body) {
  const before = prev?.passes ?? []
  if (!body) return { passes: before, offline: false }
  if (body.online === false) return { passes: before, offline: before.length > 0 }
  return { passes: body.data ?? [], offline: false }
}
