import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lastSlot, isDigestDue, recordAttempt, RETRY_AFTER_MS } from '../src/digestCatchUp.js';

// Local-time constructors: lastSlot works in the process's time zone.
const at = (y, mo, d, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi);

test('lastSlot finds the most recent Monday 09:00', () => {
  // 2026-12-20 is a Sunday
  assert.deepEqual(lastSlot('0 9 * * 1', at(2026, 12, 20, 15)), at(2026, 12, 14, 9));
  // Monday before 09:00: still last week's slot
  assert.deepEqual(lastSlot('0 9 * * 1', at(2026, 12, 21, 8, 59)), at(2026, 12, 14, 9));
  // Monday at 09:00 exactly: this week's slot
  assert.deepEqual(lastSlot('0 9 * * 1', at(2026, 12, 21, 9)), at(2026, 12, 21, 9));
  // Sunday as 7 and as 0
  assert.deepEqual(lastSlot('30 18 * * 7', at(2026, 12, 23, 12)), at(2026, 12, 20, 18, 30));
  assert.deepEqual(lastSlot('30 18 * * 0', at(2026, 12, 23, 12)), at(2026, 12, 20, 18, 30));
});

test('lastSlot gives up on expressions it cannot read', () => {
  assert.equal(lastSlot('*/5 * * * *', at(2026, 12, 20)), null);
  assert.equal(lastSlot('0 9 * * 1-5', at(2026, 12, 20)), null);
  assert.equal(lastSlot('off', at(2026, 12, 20)), null);
});

test('a missed Monday is due; one already done is not', () => {
  const now = at(2026, 12, 16, 10); // Wednesday
  const slot = at(2026, 12, 14, 9);
  assert.equal(isDigestDue({ slot, now }), true, 'never run');
  assert.equal(isDigestDue({ slot, now, lastOkAt: at(2026, 12, 7, 9).toISOString() }), true, 'last ok a week before');
  assert.equal(isDigestDue({ slot, now, lastOkAt: at(2026, 12, 14, 9, 1).toISOString() }), false, 'ran this week');
  assert.equal(isDigestDue({ slot: null, now }), false, 'unreadable cron');
});

test('a failed attempt is retried, but not every hour', () => {
  const slot = at(2026, 12, 14, 9);
  const failedAt = at(2026, 12, 14, 9, 1);
  const soon = new Date(failedAt.getTime() + RETRY_AFTER_MS - 60_000);
  const later = new Date(failedAt.getTime() + RETRY_AFTER_MS);
  assert.equal(isDigestDue({ slot, now: soon, lastAttemptAt: failedAt.toISOString() }), false);
  assert.equal(isDigestDue({ slot, now: later, lastAttemptAt: failedAt.toISOString() }), true);
});

test('a slot that keeps failing stops after the attempt cap', () => {
  const slot = at(2026, 12, 14, 9);
  let state = {};
  const t = (h) => at(2026, 12, 14, h).toISOString();
  state = recordAttempt(state, slot, t(9), false);
  state = recordAttempt(state, slot, t(15), false);
  assert.equal(state.attempts, 2);
  assert.equal(isDigestDue({ slot, now: at(2026, 12, 14, 22), ...state }), true);
  state = recordAttempt(state, slot, t(22), false);
  assert.equal(isDigestDue({ slot, now: at(2026, 12, 15, 12), ...state }), false, 'cap reached');
  // next week's slot starts a fresh count
  const next = at(2026, 12, 21, 9);
  assert.equal(isDigestDue({ slot: next, now: at(2026, 12, 21, 10), ...state }), true);
  state = recordAttempt(state, next, at(2026, 12, 21, 9, 1).toISOString(), true);
  assert.equal(state.attempts, 1);
  assert.equal(isDigestDue({ slot: next, now: at(2026, 12, 21, 12), ...state }), false, 'ok');
});
