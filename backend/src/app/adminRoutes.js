// The leszy.run admin API: the race calendar (review queue, duplicates, user
// reports, URL suggestions, website feedback), clubs, statistics and the
// scraper triggers. Everything here reads and writes Supabase; nothing touches
// the local timing database. Served by src/adminServer.js on 127.0.0.1 only
// (a phone comes in through the tailnet: tailnet.js).
import { calendarEventsRoutes } from '../routes/calendarEvents.js'
import { calendarEventReportsRoutes } from '../routes/calendarEventReports.js'
import { urlSuggestionsRoutes } from '../routes/urlSuggestions.js'
import { websiteFeedbackRoutes } from '../routes/websiteFeedback.js'
import { clubsRoutes } from '../routes/clubs.js'
import { adminStatsRoutes } from '../routes/adminStats.js'
import { scrapersRoutes } from '../routes/scrapers.js'

export const ADMIN_ROUTES = [
  calendarEventsRoutes,
  calendarEventReportsRoutes,
  urlSuggestionsRoutes,
  websiteFeedbackRoutes,
  clubsRoutes,
  adminStatsRoutes,
  scrapersRoutes,
]
