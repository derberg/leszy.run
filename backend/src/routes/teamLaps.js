import { eq, and, isNull } from 'drizzle-orm'
import { createClient } from '@supabase/supabase-js'
import { raceRuns, participants, teamLaps, checkpoints } from '../db/schema.js'
import { fetchCheckpointPasses, attachRunners, everyPassCheckpointIds } from '../lib/checkpointPasses.js'
import { broadcast } from '../ws/broadcaster.js'
import { getDetector } from '../mqtt/client.js'
import { lapEdit } from '../lib/teamLapEdits.js'

// Operator corrections of a relay-in-any-order lap: add one the chip missed, move one to the
// teammate who really ran it, fix its time, remove a false one (and undo that). A removed lap
// keeps its row with deleted_at set, because a DELETE would never reach the other hosts.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const isUuid = (v) => typeof v === 'string' && UUID.test(v)

function getSupabase() {
  const url = process.env.SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) return null
  return createClient(url, key)
}

export async function teamLapsRoutes(fastify) {
  const { db } = fastify

  // A malformed id is a missing row, not a database error.
  const loadRun = (id) => isUuid(id) ? db.query.raceRuns.findFirst({ where: eq(raceRuns.id, id), with: { category: true } }) : null
  const loadParticipant = (id) => isUuid(id) ? db.query.participants.findFirst({ where: eq(participants.id, id) }) : null

  // Every lap of the run, removed ones included (the panel shows them struck through).
  fastify.get('/races/:raceRunId/team-laps', async (req, reply) => {
    if (!isUuid(req.params.raceRunId)) return reply.code(404).send({ error: 'Race run not found' })
    const rows = await db.select().from(teamLaps).where(eq(teamLaps.raceRunId, req.params.raceRunId))
    return { data: rows }
  })

  // The volunteer's manual passes at the event's every-pass checkpoints for this run's category,
  // since the gun, read from Supabase per request (none offline: online false, the panel keeps its data).
  fastify.get('/races/:raceRunId/checkpoint-passes', async (req, reply) => {
    const run = await loadRun(req.params.raceRunId)
    if (!run) return reply.code(404).send({ error: 'Race run not found' })
    const cps = await db.query.checkpoints.findMany({
      where: eq(checkpoints.eventId, run.category.eventId),
      with: { checkpointCategories: true },
    })
    const checkpointIds = everyPassCheckpointIds(cps, run.categoryId)
    // enabled: an every-pass checkpoint applies to this category (the panel's „Wolontariusz” column).
    const enabled = checkpointIds.length > 0
    if (!run.startedAt || !enabled) return { data: [], online: true, enabled }
    const { online, rows } = await fetchCheckpointPasses(getSupabase(), { checkpointIds, since: new Date(run.startedAt).toISOString() })
    const runners = await db.select({ id: participants.id, bibNumber: participants.bibNumber, categoryId: participants.categoryId }).from(participants)
      .where(and(eq(participants.eventId, run.category.eventId), isNull(participants.removedAt)))
    return { data: attachRunners(rows, runners, run.categoryId), online, enabled }
  })

  fastify.post('/races/:raceRunId/team-laps', async (req, reply) => {
    const run = await loadRun(req.params.raceRunId)
    if (!run) return reply.code(404).send({ error: 'Race run not found' })
    const body = req.body ?? {}
    const out = lapEdit({ run, participant: await loadParticipant(body.participantId), lap: null, body })
    if (out.error) return reply.code(out.status).send({ error: out.error })
    const [row] = await db.insert(teamLaps).values({ raceRunId: run.id, ...out.values }).returning()
    await afterEdit(run.id, row)
    return reply.code(201).send({ data: row })
  })

  fastify.patch('/team-laps/:id', async (req, reply) => {
    const lap = isUuid(req.params.id) ? await db.query.teamLaps.findFirst({ where: eq(teamLaps.id, req.params.id) }) : null
    if (!lap) return reply.code(404).send({ error: 'Lap not found' })
    const run = await loadRun(lap.raceRunId)
    const body = req.body ?? {}
    const out = lapEdit({ run, participant: typeof body.participantId === 'string' ? await loadParticipant(body.participantId) : null, lap, body })
    if (out.error) return reply.code(out.status).send({ error: out.error })
    if (!Object.keys(out.values).length) return reply.code(400).send({ error: 'No fields to update' })
    const [row] = await db.update(teamLaps).set(out.values).where(eq(teamLaps.id, lap.id)).returning()
    await afterEdit(run.id, row)
    return { data: row }
  })

  // The detector counts from the corrected laps, and every open panel refetches.
  async function afterEdit(raceRunId, row) {
    await getDetector()?.reloadTeamLaps(raceRunId)
    broadcast('team:lap', { ...row, corrected: true })
  }
}
