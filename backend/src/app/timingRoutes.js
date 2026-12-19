// The race timing API: events, participants, races, results, the reader, the
// camera. It runs on every timing host (the Mac, checkpoint1) and must work
// with no internet. The leszy.run admin (Kalendarz, Kluby, Statystyki,
// scrapers) is a separate process, src/adminServer.js, never on a timing host.
import { eventsRoutes } from '../routes/events.js'
import { categoriesRoutes } from '../routes/categories.js'
import { participantsRoutes } from '../routes/participants.js'
import { racesRoutes } from '../routes/races.js'
import { resultsRoutes } from '../routes/results.js'
import { teamLapsRoutes } from '../routes/teamLaps.js'
import { teamBatonsRoutes } from '../routes/teamBatons.js'
import { rfidRoutes } from '../routes/rfid.js'
import { readerRoutes } from '../routes/reader.js'
import { checkpointsRoutes } from '../routes/checkpoints.js'
import { smsRoutes } from '../routes/sms.js'
import { eventDocumentsRoutes } from '../routes/eventDocuments.js'
import { eventSecretsRoutes } from '../routes/eventSecrets.js'
import { eventPartnersRoutes } from '../routes/eventPartners.js'
import { visionRoutes } from '../routes/vision.js'

export const TIMING_ROUTES = [
  eventsRoutes,
  categoriesRoutes,
  participantsRoutes,
  racesRoutes,
  resultsRoutes,
  teamLapsRoutes,
  teamBatonsRoutes,
  rfidRoutes,
  readerRoutes,
  checkpointsRoutes,
  smsRoutes,
  eventDocumentsRoutes,
  eventSecretsRoutes,
  eventPartnersRoutes,
  visionRoutes,
]
