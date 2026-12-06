import { pgTable, uuid, text, integer, real, boolean, timestamp, bigint, jsonb, unique, date, numeric, doublePrecision, uniqueIndex } from 'drizzle-orm/pg-core'
import { relations, sql } from 'drizzle-orm'

export const events = pgTable('events', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  description: text('description'),
  date: text('date'),
  location: text('location'),
  rfidMode: text('rfid_mode').notNull().default('single'),        // 'single' | 'separate'
  rfidTopicMain: text('rfid_topic_main').notNull().default('leszyrun'),
  rfidTopicFinish: text('rfid_topic_finish').notNull().default('leszyrun/finish'),
  // Tracking floor, in cdbm. -9000 is below anything the R700 reports, so every
  // read is followed: start AND finish are timed at the peak of the pass, so a
  // weak read can no longer set a time. confirmRssiCdbm decides what counts.
  rssiThreshold: integer('rssi_threshold').notNull().default(-9000),
  // Crossing bar, in cdbm: the PEAK of a start or finish pass must reach it, or
  // the pass is dropped. NULL = disabled, the default: a runner 5 m before the
  // antennas reads -7000…-7700 (measured 2026-10-15), so a bar there drops real
  // passes. Set it per event only after measuring the gate.
  confirmRssiCdbm: integer('confirm_rssi_cdbm'),
  declineThresholdCdbm: integer('decline_threshold_cdbm').notNull().default(1000), // UNUSED — no reference in crossingDetector.js; kept for schema compat
  goneWindowSeconds: integer('gone_window_seconds').notNull().default(3),
  fallbackSeconds: integer('fallback_seconds').notNull().default(10), // unused since the finish force-confirm timer was removed; kept for schema compat
  gunBackfillSeconds: integer('gun_backfill_seconds').notNull().default(60),
  gunBackfillEnabled: boolean('gun_backfill_enabled').notNull().default(true), // false = never auto-assign gun start time (timer + finish fallback both off)
  minFinishSeconds: integer('min_finish_seconds').notNull().default(300),
  // Relay in any order: a read closes a team lap only after the tag was unheard this long.
  lapArrivalSilenceSeconds: integer('lap_arrival_silence_seconds').notNull().default(15),
  // Relay in any order: reads weaker than this are stored but ignored by the lap logic. NULL = off.
  lapRssiCdbm: integer('lap_rssi_cdbm'),
  slug: text('slug').notNull().unique(),
  publicResultsUrl: text('public_results_url'),
  eventUrl: text('event_url'),
  visibility: text('visibility').notNull().default('private'),  // 'private' | 'public' | 'unlisted' (a registration event's „Tylko przez link”: published, on no listing)
  // Owning club. `clubs` lives only in Supabase, so there is no local foreign key.
  clubId: uuid('club_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  syncedAt: timestamp('synced_at', { withTimezone: true }),
})

export const categories = pgTable('categories', {
  id: uuid('id').primaryKey().defaultRandom(),
  eventId: uuid('event_id').notNull().references(() => events.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  slug: text('slug').notNull(),   // human-readable import key, e.g. 'bieg-5km'
  untimed: boolean('untimed').notNull().default(false),   // no timing/classification (e.g. kids' run); hidden from public results
  // Team category. NULL: an individual category.
  //   'relay_free' sztafeta in any order (the default for a team competition): laps are counted
  //                per team, each belongs to whoever closed it, a member may run several (team_laps)
  //   'relay'      sztafeta with a fixed leg order: leg k starts at leg k-1's finish
  teamMode: text('team_mode'),
  // 'relay_free' only: a fixed number of laps. NULL: as many as the team can.
  teamLapCount: integer('team_lap_count'),
  teamLapMeters: integer('team_lap_meters'),
  // 'relay_free' only: laps closed later than this after the gun do not count. NULL: no limit
  // (the operator stops the race).
  teamTimeLimitSeconds: integer('team_time_limit_seconds'),
  // Deprecated, unused: a relay in any order always counts laps from the team's baton, whatever
  // this holds. Kept mapped because hosts on older code push categories with it and Supabase has
  // the column; do not drop it, and do not read it.
  teamLapSource: text('team_lap_source').notNull().default('runner'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  syncedAt: timestamp('synced_at', { withTimezone: true }),
}, (t) => [
  unique().on(t.eventId, t.slug),
])

export const participants = pgTable('participants', {
  id: uuid('id').primaryKey().defaultRandom(),
  eventId: uuid('event_id').notNull().references(() => events.id, { onDelete: 'cascade' }),
  categoryId: uuid('category_id').references(() => categories.id, { onDelete: 'set null' }),
  firstName: text('first_name').notNull(),
  lastName: text('last_name').notNull(),
  email: text('email'),
  gender: text('gender'),        // 'M' | 'K' | null
  birthDate: date('birth_date'),
  club: text('club'),
  bibNumber: integer('bib_number'),
  rfidEpc: text('rfid_epc'),    // hex EPC, e.g. '8A450224' (decoded from base64 at ingestion)
  emoji: text('emoji'),
  phone: text('phone'),
  smsSentAt: timestamp('sms_sent_at', { withTimezone: true }),
  tshirtSize: text('tshirt_size'),
  // Set when the runner came but will not start. Their result is DNS and their tag is ignored.
  withdrawnAt: timestamp('withdrawn_at', { withTimezone: true }),
  // The online registration this row came from (Supabase `registrations`, no local FK). Unique when set.
  registrationId: uuid('registration_id'),
  // Set when the registration was cancelled or refunded after the row reached this host.
  removedAt: timestamp('removed_at', { withTimezone: true }),
  // The team this runner belongs to (Supabase `teams.id` for a registration team; no local FK,
  // and never its name: a team name is personal data the host does not hold) and their leg
  // in a relay. Each member keeps their own tag, bib and result; the team is derived.
  teamId: uuid('team_id'),
  teamLeg: integer('team_leg'),
  updatedAt: timestamp('updated_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  syncedAt: timestamp('synced_at', { withTimezone: true }),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
}, (t) => [
  unique().on(t.eventId, t.rfidEpc),
  unique().on(t.eventId, t.bibNumber),
  uniqueIndex('participants_registration_id_unique').on(t.registrationId).where(sql`${t.registrationId} IS NOT NULL`),
])

export const raceRuns = pgTable('race_runs', {
  id: uuid('id').primaryKey().defaultRandom(),
  categoryId: uuid('category_id').notNull().references(() => categories.id, { onDelete: 'cascade' }),
  startedAt: timestamp('started_at', { withTimezone: true }),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
  status: text('status').notNull().default('pending'),  // 'pending'|'active'|'finished'|'cancelled'
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  syncedAt: timestamp('synced_at', { withTimezone: true }),
})

export const gateEvents = pgTable('gate_events', {
  id: uuid('id').primaryKey().defaultRandom(),
  raceRunId: uuid('race_run_id').references(() => raceRuns.id, { onDelete: 'set null' }),
  topic: text('topic').notNull(),
  epc: text('epc').notNull(),
  antennaPort: integer('antenna_port').notNull(),
  rssiCdbm: integer('rssi_cdbm').notNull(),
  frequency: integer('frequency'),
  raw: jsonb('raw').notNull(),
  receivedAt: timestamp('received_at', { withTimezone: true }).notNull(),
  crossingId: uuid('crossing_id'),
})

// One lap of a 'relay_free' team: the moment the member who ran it crossed the gate. A lap's
// number and time are derived when read (its team's live laps in closed_at order), so a
// correction changes one row. Removed by `deleted_at`, never DELETE: deletes do not sync.
export const teamLaps = pgTable('team_laps', {
  id: uuid('id').primaryKey().defaultRandom(),
  raceRunId: uuid('race_run_id').notNull().references(() => raceRuns.id, { onDelete: 'cascade' }),
  teamId: uuid('team_id').notNull(),
  participantId: uuid('participant_id').references(() => participants.id, { onDelete: 'cascade' }),   // NULL: a baton lap nobody has been assigned yet
  closedAt: timestamp('closed_at', { withTimezone: true }).notNull(),
  peakRssiCdbm: integer('peak_rssi_cdbm'),
  source: text('source').notNull().default('chip'),   // 'chip' | 'manual' | 'baton'
  status: text('status').notNull().default('counted'),   // 'counted' | 'candidate' (a baton read awaiting review)
  reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  syncedAt: timestamp('synced_at', { withTimezone: true }),
})

// The name of a relay team set up on this host (participants.team_id shared by its members,
// no online registration). Pushed and pulled like categories, so every host shows it. A
// registration team's name is never stored here (lib/hostTeams.js refuses it); it stays in
// Supabase's `teams`. Supabase replaces the name 30 days after the race (purge_host_team_names).
export const hostTeams = pgTable('host_teams', {
  id: uuid('id').primaryKey(),
  eventId: uuid('event_id').notNull().references(() => events.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
  syncedAt: timestamp('synced_at', { withTimezone: true }),
})

// The tag a relay-in-any-order team carries as its baton (its laps come only from it). One per
// team; an EPC belongs to one team per event. epc NULL: the team has no baton assigned yet.
// id is the team id (like host_teams), so every host writes the same row for a team.
export const teamBatons = pgTable('team_batons', {
  id: uuid('id').primaryKey(),
  eventId: uuid('event_id').notNull().references(() => events.id, { onDelete: 'cascade' }),
  teamId: uuid('team_id').notNull(),
  epc: text('epc'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
  syncedAt: timestamp('synced_at', { withTimezone: true }),
  // UNIQUE (event_id, epc) DEFERRABLE INITIALLY DEFERRED lives in 0045_relay_baton.sql only:
  // Drizzle's schema API cannot express DEFERRABLE. Checked at commit, so a swap of two teams'
  // tags pulled in one transaction applies (configSync.js).
})

export const gateCrossings = pgTable('gate_crossings', {
  id: uuid('id').primaryKey().defaultRandom(),
  raceRunId: uuid('race_run_id').notNull().references(() => raceRuns.id, { onDelete: 'cascade' }),
  participantId: uuid('participant_id').notNull().references(() => participants.id, { onDelete: 'cascade' }),
  gate: text('gate').notNull(),          // 'start' | 'finish'
  crossingNumber: integer('crossing_number').notNull(),
  confirmedAt: timestamp('confirmed_at', { withTimezone: true }).notNull(),
  peakRssiCdbm: integer('peak_rssi_cdbm'),
  antennaPort: integer('antenna_port'),
  syncedAt: timestamp('synced_at', { withTimezone: true }),
})

export const results = pgTable('results', {
  id: uuid('id').primaryKey().defaultRandom(),
  raceRunId: uuid('race_run_id').notNull().references(() => raceRuns.id, { onDelete: 'cascade' }),
  participantId: uuid('participant_id').notNull().references(() => participants.id, { onDelete: 'cascade' }),
  startTime: timestamp('start_time', { withTimezone: true }),
  finishTime: timestamp('finish_time', { withTimezone: true }),
  durationMs: bigint('duration_ms', { mode: 'number' }),
  gunDurationMs: bigint('gun_duration_ms', { mode: 'number' }),
  startCrossingId: uuid('start_crossing_id'),
  finishCrossingId: uuid('finish_crossing_id'),
  position: integer('position'),
  status: text('status').notNull().default('registered'),
  // 'registered'|'checked_in'|'started'|'finished'|'dnf'|'dns'|'dsq'
  statusNote: text('status_note'),
  manualOverride: boolean('manual_override').notNull().default(false),
  startTimeSource:  text('start_time_source'),
  startTimeTrigger: text('start_time_trigger'),
  syncedAt: timestamp('synced_at', { withTimezone: true }),
}, (t) => [
  unique().on(t.raceRunId, t.participantId),
])

export const checkpointImports = pgTable('checkpoint_imports', {
  id: uuid('id').primaryKey().defaultRandom(),
  raceRunId: uuid('race_run_id').notNull().references(() => raceRuns.id, { onDelete: 'cascade' }),
  label: text('label').notNull(),
  importedAt: timestamp('imported_at', { withTimezone: true }).defaultNow(),
  fileName: text('file_name'),
})

export const checkpointReadings = pgTable('checkpoint_readings', {
  id: uuid('id').primaryKey().defaultRandom(),
  importId: uuid('import_id').notNull().references(() => checkpointImports.id, { onDelete: 'cascade' }),
  epc: text('epc').notNull(),
  participantId: uuid('participant_id').references(() => participants.id, { onDelete: 'set null' }),
  recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull(),
  rssiCdbm: integer('rssi_cdbm'),
})

export const settings = pgTable('settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
})

export const checkpoints = pgTable('checkpoints', {
  id: uuid('id').primaryKey().defaultRandom(),
  eventId: uuid('event_id').notNull().references(() => events.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  kmMarker: numeric('km_marker', { precision: 6, scale: 2 }),
  private: boolean('private').default(false),
  isNearFinish: boolean('is_near_finish').default(false),
  // The volunteer's finish entry ("Ręczna meta"). The admin live view compares
  // its observations with the chip finish; it never changes a result.
  isFinish: boolean('is_finish').notNull().default(false),
  // Every volunteer entry kept as its own row (relay gate: the same bib many times).
  recordEveryPass: boolean('record_every_pass').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  syncedAt: timestamp('synced_at', { withTimezone: true }),
})

export const checkpointCategories = pgTable('checkpoint_categories', {
  checkpointId: uuid('checkpoint_id').notNull().references(() => checkpoints.id, { onDelete: 'cascade' }),
  categoryId: uuid('category_id').notNull().references(() => categories.id, { onDelete: 'cascade' }),
}, (t) => [
  { primaryKey: [t.checkpointId, t.categoryId] },
])

export const checkpointObservations = pgTable('checkpoint_observations', {
  id: uuid('id').primaryKey().defaultRandom(),
  checkpointId: uuid('checkpoint_id').notNull().references(() => checkpoints.id, { onDelete: 'cascade' }),
  bibNumber: integer('bib_number').notNull(),
  participantId: uuid('participant_id').references(() => participants.id, { onDelete: 'set null' }),
  observedAt: timestamp('observed_at', { withTimezone: true }).notNull(),
  // How the pass was recorded: 'rfid' (Raspberry-Pi checkpoint-agent read) or
  // 'manual' (volunteer phone entry / admin POST). RFID is authoritative — the
  // priority trigger (migration 0030) upgrades an earlier 'manual' row to 'rfid'
  // in place; a 'manual' entry never overrides an existing 'rfid' one.
  source: text('source').notNull().default('manual'),
  syncedAt: timestamp('synced_at', { withTimezone: true }),
})

// ─── Camera audit (finish-gate bib recognition) ──────────────────────────────
// DEVICE-LOCAL, like gateCrossings. Never pushed to Supabase: there is no
// syncedAt column and no trg_reset_synced_at_* trigger, and these tables are
// deliberately absent from configSync.js's pull list. Camera evidence staying
// on the machine that captured it is the data protection position.

export const visionSessions = pgTable('vision_sessions', {
  id: uuid('id').primaryKey().defaultRandom(),
  eventId: uuid('event_id').notNull().references(() => events.id, { onDelete: 'cascade' }),
  // Nullable: the operator checks the camera BEFORE starting a run.
  raceRunId: uuid('race_run_id').references(() => raceRuns.id, { onDelete: 'set null' }),
  label: text('label'),
  queueDir: text('queue_dir').notNull(),
  clockOffset: doublePrecision('clock_offset'),
  // Byte offset into sightings.jsonl already ingested, so a backend restart
  // resumes without losing or repeating a line.
  logCursor: bigint('log_cursor', { mode: 'number' }).notNull().default(0),
  health: jsonb('health'),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
  stoppedAt: timestamp('stopped_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const visionSightings = pgTable('vision_sightings', {
  id: uuid('id').primaryKey().defaultRandom(),
  sessionId: uuid('session_id').notNull().references(() => visionSessions.id, { onDelete: 'cascade' }),
  // Nullable on purpose — "somebody crossed and could not be read" is the row
  // an operator needs when a runner is missing.
  bibNumber: text('bib_number'),
  participantId: uuid('participant_id').references(() => participants.id, { onDelete: 'set null' }),
  confidence: doublePrecision('confidence').notNull().default(0),
  frameCount: integer('frame_count').notNull().default(0),
  sightedAt: timestamp('sighted_at', { withTimezone: true }).notNull(),
  bestFrameTs: bigint('best_frame_ts', { mode: 'number' }),
  cropName: text('crop_name'),
  votes: jsonb('votes'),
  frameTs: jsonb('frame_ts'),
  // Byte offset of the line in sightings.jsonl: one row per line, so a
  // re-ingest after a cursor reset adds nothing.
  logOffset: bigint('log_offset', { mode: 'number' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

// A person's verdict on a finisher the camera did not read. `visible` carries
// the frame and the point (0..1 of the frame) where the runner is, which is
// what the torso reader is retrained from. Device-local, never synced.
export const visionReviews = pgTable('vision_reviews', {
  id: uuid('id').primaryKey().defaultRandom(),
  sessionId: uuid('session_id').notNull().references(() => visionSessions.id, { onDelete: 'cascade' }),
  participantId: uuid('participant_id').notNull().references(() => participants.id, { onDelete: 'cascade' }),
  verdict: text('verdict').notNull(),     // 'visible' | 'covered' | 'no_front' | 'absent'
  bibNumber: text('bib_number'),
  frameTs: bigint('frame_ts', { mode: 'number' }),
  x: doublePrecision('x'),
  y: doublePrecision('y'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique().on(t.sessionId, t.participantId),
])

export const eventDocuments = pgTable('event_documents', {
  id: uuid('id').primaryKey().defaultRandom(),
  eventId: uuid('event_id').notNull().references(() => events.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  type: text('type').notNull(),           // 'acknowledge' | 'provide' | 'info'
  url: text('url'),
  requiredFor: text('required_for').notNull().default('all'),  // 'all' | 'minors'
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }),
  syncedAt: timestamp('synced_at', { withTimezone: true }),
})

export const checkins = pgTable('checkins', {
  id: uuid('id').primaryKey().defaultRandom(),
  participantId: uuid('participant_id').notNull().unique().references(() => participants.id, { onDelete: 'cascade' }),
  eventId: uuid('event_id').notNull().references(() => events.id, { onDelete: 'cascade' }),
  checkedInAt: timestamp('checked_in_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }),
  syncedAt: timestamp('synced_at', { withTimezone: true }),
})

export const checkinDocuments = pgTable('checkin_documents', {
  id: uuid('id').primaryKey().defaultRandom(),
  checkinId: uuid('checkin_id').notNull().references(() => checkins.id, { onDelete: 'cascade' }),
  documentId: uuid('document_id').notNull().references(() => eventDocuments.id, { onDelete: 'cascade' }),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  completedBy: text('completed_by'),    // 'participant' | 'admin'
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }),
  syncedAt: timestamp('synced_at', { withTimezone: true }),
}, (t) => [
  unique().on(t.checkinId, t.documentId),
])

// ─── Relations ───────────────────────────────────────────────────────────────

export const eventsRelations = relations(events, ({ many }) => ({
  categories: many(categories),
  eventDocuments: many(eventDocuments),
  checkins: many(checkins),
  teamBatons: many(teamBatons),
}))

export const teamBatonsRelations = relations(teamBatons, ({ one }) => ({
  event: one(events, { fields: [teamBatons.eventId], references: [events.id] }),
}))

export const categoriesRelations = relations(categories, ({ one, many }) => ({
  event: one(events, { fields: [categories.eventId], references: [events.id] }),
  participants: many(participants),
  raceRuns: many(raceRuns),
}))

export const participantsRelations = relations(participants, ({ one }) => ({
  category: one(categories, { fields: [participants.categoryId], references: [categories.id] }),
  event: one(events, { fields: [participants.eventId], references: [events.id] }),
  checkin: one(checkins, { fields: [participants.id], references: [checkins.participantId] }),
}))

export const raceRunsRelations = relations(raceRuns, ({ one, many }) => ({
  category: one(categories, { fields: [raceRuns.categoryId], references: [categories.id] }),
  results: many(results),
  gateCrossings: many(gateCrossings),
  gateEvents: many(gateEvents),
}))

export const resultsRelations = relations(results, ({ one }) => ({
  raceRun: one(raceRuns, { fields: [results.raceRunId], references: [raceRuns.id] }),
  participant: one(participants, { fields: [results.participantId], references: [participants.id] }),
}))

export const gateCrossingsRelations = relations(gateCrossings, ({ one }) => ({
  raceRun: one(raceRuns, { fields: [gateCrossings.raceRunId], references: [raceRuns.id] }),
  participant: one(participants, { fields: [gateCrossings.participantId], references: [participants.id] }),
}))

export const gateEventsRelations = relations(gateEvents, ({ one }) => ({
  raceRun: one(raceRuns, { fields: [gateEvents.raceRunId], references: [raceRuns.id] }),
}))

export const checkpointImportsRelations = relations(checkpointImports, ({ one, many }) => ({
  raceRun: one(raceRuns, { fields: [checkpointImports.raceRunId], references: [raceRuns.id] }),
  readings: many(checkpointReadings),
}))

export const checkpointReadingsRelations = relations(checkpointReadings, ({ one }) => ({
  import: one(checkpointImports, { fields: [checkpointReadings.importId], references: [checkpointImports.id] }),
  participant: one(participants, { fields: [checkpointReadings.participantId], references: [participants.id] }),
}))

export const checkpointsRelations = relations(checkpoints, ({ one, many }) => ({
  event: one(events, { fields: [checkpoints.eventId], references: [events.id] }),
  checkpointCategories: many(checkpointCategories),
  observations: many(checkpointObservations),
}))

export const checkpointObservationsRelations = relations(checkpointObservations, ({ one }) => ({
  checkpoint: one(checkpoints, { fields: [checkpointObservations.checkpointId], references: [checkpoints.id] }),
  participant: one(participants, { fields: [checkpointObservations.participantId], references: [participants.id] }),
}))

export const visionSessionsRelations = relations(visionSessions, ({ one, many }) => ({
  event: one(events, { fields: [visionSessions.eventId], references: [events.id] }),
  raceRun: one(raceRuns, { fields: [visionSessions.raceRunId], references: [raceRuns.id] }),
  sightings: many(visionSightings),
}))

export const visionSightingsRelations = relations(visionSightings, ({ one }) => ({
  session: one(visionSessions, { fields: [visionSightings.sessionId], references: [visionSessions.id] }),
  participant: one(participants, { fields: [visionSightings.participantId], references: [participants.id] }),
}))

export const eventDocumentsRelations = relations(eventDocuments, ({ one }) => ({
  event: one(events, { fields: [eventDocuments.eventId], references: [events.id] }),
}))

export const checkinsRelations = relations(checkins, ({ one, many }) => ({
  participant: one(participants, { fields: [checkins.participantId], references: [participants.id] }),
  event: one(events, { fields: [checkins.eventId], references: [events.id] }),
  documents: many(checkinDocuments),
}))

export const checkinDocumentsRelations = relations(checkinDocuments, ({ one }) => ({
  checkin: one(checkins, { fields: [checkinDocuments.checkinId], references: [checkins.id] }),
  document: one(eventDocuments, { fields: [checkinDocuments.documentId], references: [eventDocuments.id] }),
}))
