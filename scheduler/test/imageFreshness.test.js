import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IMAGES, staleImages, rebuildCommand } from '../src/imageFreshness.js';

// The state found on 2026-12-08.
const built = {
  'leszyrun-backend': '2026-11-25T08:41:25Z',
  'leszyrun-enricher': '2026-11-09T11:43:02Z',
};

test('an image built before the newest commit to its code is stale', () => {
  const stale = staleImages(IMAGES, built, {
    backend: '2026-11-26T13:55:24Z', 'packages/ui/src': '2026-11-01T00:00:00Z', 'enricher/enricher': '2026-11-22T17:22:32Z',
  });
  assert.deepEqual(stale.map((s) => s.service), ['backend', 'enricher']);
  assert.equal(stale[0].newestCommitAt, '2026-11-26T13:55:24Z');
  assert.equal(rebuildCommand(stale), 'docker compose --profile docker --profile run-once build backend enricher');
});

test('a fresh image, or one the check could not read, is not reported', () => {
  assert.deepEqual(staleImages(IMAGES, built, {
    backend: '2026-11-20T00:00:00Z', 'packages/ui/src': null, 'enricher/enricher': '2026-11-01T00:00:00Z',
  }), []);
  assert.deepEqual(staleImages(IMAGES, { 'leszyrun-backend': null }, { backend: '2026-12-01T00:00:00Z' }), []);
});
