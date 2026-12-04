// Manual checkpoint passes (volunteer entries of an every-pass checkpoint) shown beside a
// relay's laps. Read-only: nothing here counts toward a lap or a standing.
import { lapStream } from './teamLapReview.js'

const ms = (v) => new Date(v).getTime()

/** Laps and passes in one list, the newest first; a lap before a pass at the same ms. */
export function streamWithPasses(laps, passes) {
  const rows = [
    ...lapStream(laps).map(lap => ({ kind: 'lap', lap, at: ms(lap.closedAt), rank: 0 })),
    ...passes.map(pass => ({ kind: 'pass', pass, at: ms(pass.observedAt), rank: 1 })),
  ]
  rows.sort((a, b) => b.at - a.at || a.rank - b.rank)
  return rows.map(({ kind, lap, pass }) => (kind === 'lap' ? { kind, lap } : { kind, pass }))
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
