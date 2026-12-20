import cron from 'node-cron';
import { runPipeline } from './pipeline.js';
import { runWatchdog } from './watchdog.js';
import { purgeRfidLogs } from './jobs/purgeRfidLogs.js';
import { purgeVisionEvidence } from './jobs/purgeVisionEvidence.js';
import { runPurgeAuthTables, runWeeklyDigest } from './notifications.js';
import { lastSlot, isDigestDue, recordAttempt, readState, writeState } from './digestCatchUp.js';

const TZ = process.env.TZ || 'Europe/Warsaw';
const PIPELINE_CRON = process.env.PIPELINE_CRON || '0 8 * * *';
const WATCHDOG_CRON = process.env.WATCHDOG_CRON || '0 10 * * *';
const PURGE_RFID_CRON = process.env.PURGE_RFID_CRON || '0 3 * * *';
const DIGEST_CRON = process.env.DIGEST_CRON || '0 9 * * 1';       // Monday 09:00
const PURGE_AUTH_CRON = process.env.PURGE_AUTH_CRON || '40 3 * * *';   // daily 03:40, after the RFID purge
const DIGEST_CATCHUP_CRON = process.env.DIGEST_CATCHUP_CRON || '17 * * * *'; // hourly: runs a missed digest
const LOG_DIR = process.env.LOG_DIR || '/app/logs';
const PURGE_VISION_CRON = process.env.PURGE_VISION_CRON || '20 3 * * *'; // daily 03:20, between the RFID and auth purges

// PIPELINE_CRON / WATCHDOG_CRON set to "off" skip the job. docker-compose sets
// both to "off" by default: Orca automations on the host run the scrape and the
// data audit now, and a watchdog with no container pipeline would alert daily.
const isOff = (v) => v.trim().toLowerCase() === 'off';

// A bad expression must not crash the process: node-cron throws on it, and the
// restart loop would take the purges and the digest down with the one bad job.
function schedule(name, expr, task) {
  if (isOff(expr)) {
    console.log(`[scheduler] ${name} is off`);
    return;
  }
  if (!cron.validate(expr)) {
    console.error(`[scheduler] ${name}: invalid cron expression "${expr}", job not scheduled`);
    return;
  }
  cron.schedule(expr, task, { timezone: TZ });
}

let pipelineRunning = false;
let watchdogRunning = false;
let digestRunning = false;

schedule('pipeline', PIPELINE_CRON, async () => {
    if (pipelineRunning) {
      console.log(`[cron] pipeline already running, skipping ${new Date().toISOString()}`);
      return;
    }
    pipelineRunning = true;
    console.log(`[cron] pipeline trigger at ${new Date().toISOString()}`);
    try {
      const result = await runPipeline();
      console.log(`[cron] pipeline finished:`, JSON.stringify(result));
    } catch (err) {
      console.error(`[cron] pipeline threw:`, err);
    } finally {
      pipelineRunning = false;
    }
  });

schedule('watchdog', WATCHDOG_CRON, async () => {
    if (watchdogRunning) return;
    watchdogRunning = true;
    console.log(`[cron] watchdog trigger at ${new Date().toISOString()}`);
    try {
      const result = await runWatchdog();
      console.log(`[cron] watchdog finished:`, JSON.stringify(result));
    } catch (err) {
      console.error(`[cron] watchdog threw:`, err);
    } finally {
      watchdogRunning = false;
    }
  });

schedule('purge-rfid-logs', PURGE_RFID_CRON, async () => {
    console.log(`[cron] purge-rfid-logs trigger at ${new Date().toISOString()}`);
    try {
      await purgeRfidLogs();
      console.log(`[cron] purge-rfid-logs finished`);
    } catch (err) {
      console.error(`[cron] purge-rfid-logs threw:`, err);
    }
  });

// The 08:30 deadline-notifications job is retired. "Registration closes soon"
// is derived when a notification list is read (supabase/functions/_shared/
// deadlineSoon.js), because a stored row fires once per event — UNIQUE(event_id,
// type) — and every reader drops rows older than the user's star, so the one
// row was invisible to everyone who starred the race afterwards. A nightly job
// writing rows nobody reads only grew the table.

// Expired login codes, dead sessions and spent throttle windows. Nothing ever
// deleted them, so every token and code hash ever issued accumulated — and
// auth_sessions rows carry the plaintext email of accounts since deleted.
// Camera frames and bib crops past their retention (30 days, vs 90 for tag
// reads — a photograph of a person is more sensitive than an EPC, and its
// usefulness ends once the results are final). The frames never left the
// capture machine, so this is the only thing that ever removes them.
schedule('purge-vision-evidence', PURGE_VISION_CRON, async () => {
    console.log(`[cron] purge-vision-evidence trigger at ${new Date().toISOString()}`);
    try {
      await purgeVisionEvidence();
      console.log(`[cron] purge-vision-evidence finished`);
    } catch (err) {
      console.error(`[cron] purge-vision-evidence threw:`, err);
    }
  });

schedule('purge-auth-tables', PURGE_AUTH_CRON, async () => {
    console.log(`[cron] purge-auth-tables trigger at ${new Date().toISOString()}`);
    try {
      const result = await runPurgeAuthTables();
      console.log(`[cron] purge-auth-tables finished:`, JSON.stringify({ exitCode: result.exitCode, durationMs: result.durationMs }));
    } catch (err) {
      console.error(`[cron] purge-auth-tables threw:`, err);
    }
  });

async function runDigest(reason) {
  if (digestRunning) {
    console.log(`[cron] weekly-digest already running, skipping ${new Date().toISOString()}`);
    return;
  }
  digestRunning = true;
  const startedAt = new Date().toISOString();
  console.log(`[cron] weekly-digest trigger (${reason}) at ${startedAt}`);
  let ok = false;
  try {
    const result = await runWeeklyDigest();
    console.log(`[cron] weekly-digest finished:`, JSON.stringify({ exitCode: result.exitCode, durationMs: result.durationMs }));
    ok = result.exitCode === 0;
  } catch (err) {
    console.error(`[cron] weekly-digest threw:`, err);
  } finally {
    try {
      const state = await readState(LOG_DIR);
      await writeState(LOG_DIR, recordAttempt(state, lastSlot(DIGEST_CRON, new Date(startedAt)), startedAt, ok));
    } catch (err) { console.error(`[cron] weekly-digest state not saved:`, err); }
    digestRunning = false;
  }
}

schedule('weekly-digest', DIGEST_CRON, () => runDigest('schedule'));

// The Mac sleeps, and node-cron does not run a trigger it slept through: the
// digest fired on 9 of 22 Mondays from July to December 2026. This runs the
// week's digest later the same week instead of dropping it.
async function digestCatchUp() {
  if (isOff(DIGEST_CRON) || digestRunning) return;
  const now = new Date();
  const state = await readState(LOG_DIR);
  if (isDigestDue({ slot: lastSlot(DIGEST_CRON, now), now, ...state })) await runDigest('catch-up');
}
schedule('weekly-digest-catch-up', DIGEST_CATCHUP_CRON, digestCatchUp);
// Not right at boot: give Docker a minute to settle after the Mac wakes.
setTimeout(() => { digestCatchUp().catch((err) => console.error('[cron] weekly-digest catch-up threw:', err)); }, 60_000);

console.log(
  `[scheduler] up. pipeline="${PIPELINE_CRON}" watchdog="${WATCHDOG_CRON}" purge="${PURGE_RFID_CRON}" ` +
  `digest="${DIGEST_CRON}" purge-auth="${PURGE_AUTH_CRON}" purge-vision="${PURGE_VISION_CRON}" tz=${TZ} ` +
  `now=${new Date().toLocaleString('sv-SE', { timeZone: TZ })}`
);

// Keep alive forever; node-cron uses setTimeout chains which already keep the loop busy.
