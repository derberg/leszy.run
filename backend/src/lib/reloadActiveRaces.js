import { eq } from 'drizzle-orm'
import { raceRuns } from '../db/schema.js'
import { startListFor } from './registrationGuards.js'
import { batonsForCategory } from './batonConfig.js'
import { readerTopics } from './readerTopics.js'

// After a host restart mid-race, feed every active run back to the crossing
// detector. The start list is the same one race start uses (`startListFor`):
// a runner removed online must not get back into the detector's EPC map, or a
// chip read would give them a start, a finish or gun time. The topics are the
// reader settings' (`readerTopics`), as at race start, not the event's columns.
export async function reloadActiveRaces(db, detector) {
  if (!detector) return 0
  const activeRuns = await db.query.raceRuns.findMany({
    where: eq(raceRuns.status, 'active'),
    with: {
      category: {
        with: {
          event: true,
          participants: true,
        },
      },
    },
  })
  if (!activeRuns.length) return 0
  const topics = await readerTopics(db)
  for (const run of activeRuns) {
    // A team category's mode rides on the config, as at race start (routes/races.js).
    const { event, teamMode, teamLapCount, teamTimeLimitSeconds } = run.category
    const batons = await batonsForCategory(db, run.category, event.id)
    const config = { ...event, ...topics, ...(teamMode ? { teamMode, teamLapCount, teamTimeLimitSeconds, batons } : {}) }
    await detector.startRace(run, config, startListFor(run.category.participants))
  }
  return activeRuns.length
}
