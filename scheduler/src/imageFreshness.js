import { runCommand } from './exec.js';

// The pipeline runs the backend and enricher as one-shot containers from images
// nothing rebuilds: a merge to main changes the repository, not the image. On
// 2026-12-08 the backend image dated from 2026-11-25 and the enricher image from
// 2026-11-09, so two weeks of scraper and enricher fixes had never run in the
// daily pipeline. The maratonypolskie fix for names the listing cuts (#532,
// 2026-11-26) was one: "XX Integracyjny Biegu Świąteczno–S..." reached the admin
// queue twelve days after it merged. The scheduler cannot build (it sees only
// the compose file), so it says so instead: an image built before the newest
// commit on main that touches its code is stale.
//
// paths are what each Dockerfile copies, no wider: a commit to a path the image
// does not hold (enricher/tests/) changes no layer, so a rebuild keeps the old
// build time and the warning would come back every day until a real change.
export const IMAGES = [
  { service: 'backend', image: 'leszyrun-backend', paths: ['backend', 'packages/ui/src', 'packages/ui/package.json'] },
  { service: 'enricher', image: 'leszyrun-enricher', paths: ['enricher/enricher', 'enricher/pyproject.toml'] },
];

const REPO = process.env.PIPELINE_REPO || 'derberg/leszy.run';

/** Images built before the newest commit to their code. Pure. */
export function staleImages(images, builtAt, committedAt) {
  const out = [];
  for (const img of images) {
    const built = builtAt[img.image];
    const commits = img.paths.map((p) => committedAt[p]).filter(Boolean);
    if (!built || !commits.length) continue;
    const newest = commits.reduce((a, b) => (a > b ? a : b));
    if (Date.parse(newest) > Date.parse(built)) {
      out.push({ ...img, builtAt: built, newestCommitAt: newest });
    }
  }
  return out;
}

export function rebuildCommand(stale) {
  return `docker compose --profile docker --profile run-once build ${stale.map((s) => s.service).join(' ')}`;
}

async function imageCreated(image, cwd) {
  const r = await runCommand({
    argv: ['docker', 'image', 'inspect', image, '--format', '{{.Created}}'],
    cwd,
    logWrite: () => {},
    timeoutMs: 30 * 1000,
  });
  const line = String(r.stdoutTail || '').split('\n').map((l) => l.trim()).find(Boolean);
  return r.exitCode === 0 && line ? line : null;
}

async function lastCommitAt(path) {
  const url = `https://api.github.com/repos/${REPO}/commits?sha=main&path=${encodeURIComponent(path)}&per_page=1`;
  const res = await fetch(url, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'leszyrun-scheduler' },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`GitHub ${res.status} for ${path}`);
  const [c] = await res.json();
  return c?.commit?.committer?.date || null;
}

/** Stale images, or null when the check could not be made. Never throws. */
export async function checkImageFreshness({ cwd } = {}) {
  try {
    const builtAt = {};
    for (const img of IMAGES) builtAt[img.image] = await imageCreated(img.image, cwd);
    const committedAt = {};
    for (const p of new Set(IMAGES.flatMap((i) => i.paths))) committedAt[p] = await lastCommitAt(p);
    return staleImages(IMAGES, builtAt, committedAt);
  } catch {
    return null;
  }
}
