// Catch-up for the weekly digest.
//
// node-cron only fires while the process is running at the exact minute. The
// scheduler container lives in Docker Desktop on a Mac that sleeps, so between
// 2026-07-20 and 2026-12-14 the Monday 09:00 trigger fired on 9 of 22 Mondays
// and a missed week was simply gone. Now an hourly check (and one at start-up)
// runs the digest whenever the most recent scheduled slot has no successful
// run after it.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';

// After a failed attempt, wait this long before trying again, so a broken
// SendGrid key does not send a failure e-mail every hour.
export const RETRY_AFTER_MS = 6 * 60 * 60 * 1000;
// And give up on a slot after this many attempts: each failed run sends a
// failure e-mail, and one address SendGrid keeps refusing fails every run.
export const MAX_ATTEMPTS_PER_SLOT = 3;

/**
 * The most recent moment at or before `now` that a "M H * * D" cron expression
 * names, in the process's local time zone (the container runs with
 * TZ=Europe/Warsaw). Any other expression returns null: no catch-up then, only
 * the plain cron trigger.
 */
export function lastSlot(expr, now) {
  const m = /^(\d{1,2}) (\d{1,2}) \* \* (\d)$/.exec(String(expr).trim());
  if (!m) return null;
  const [minute, hour, weekday] = [Number(m[1]), Number(m[2]), Number(m[3]) % 7];
  if (minute > 59 || hour > 23) return null;
  const slot = new Date(now);
  slot.setHours(hour, minute, 0, 0);
  slot.setDate(slot.getDate() - ((slot.getDay() - weekday + 7) % 7));
  if (slot > now) slot.setDate(slot.getDate() - 7);
  return slot;
}

/**
 * @param {{ slot: Date|null, now: Date, lastOkAt?: string|null, lastAttemptAt?: string|null,
 *           slotAt?: string|null, attempts?: number }} s  slotAt/attempts: the slot the
 *           attempt count belongs to, and how many runs it has had
 */
export function isDigestDue({ slot, now, lastOkAt, lastAttemptAt, slotAt, attempts }) {
  if (!slot) return false;
  if (lastOkAt && new Date(lastOkAt) >= slot) return false;
  if (slotAt === slot.toISOString() && (attempts ?? 0) >= MAX_ATTEMPTS_PER_SLOT) return false;
  if (lastAttemptAt && new Date(lastAttemptAt) >= slot && now - new Date(lastAttemptAt) < RETRY_AFTER_MS) return false;
  return true;
}

/** The state after one more run for `slot` (null: a cron we cannot read). */
export function recordAttempt(state, slot, startedAt, ok) {
  const slotAt = slot ? slot.toISOString() : null;
  const attempts = state.slotAt === slotAt ? (state.attempts ?? 0) + 1 : 1;
  return { ...state, slotAt, attempts, lastAttemptAt: startedAt, ...(ok ? { lastOkAt: startedAt } : {}) };
}

export function stateFile(logDir) {
  return path.join(logDir, 'weekly-digest-state.json');
}

export async function readState(logDir) {
  try {
    return JSON.parse(await readFile(stateFile(logDir), 'utf8'));
  } catch {
    return {};
  }
}

export async function writeState(logDir, state) {
  await mkdir(logDir, { recursive: true });
  await writeFile(stateFile(logDir), JSON.stringify(state, null, 2) + '\n');
}
