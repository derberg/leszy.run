import { publishToCalendar } from '../src/scrapers/index.js'
import { writeRunLog } from './lib/run-log.js'

// Usage: cd backend && node --env-file=../.env scripts/run-publish.js [--apply] [--source a,b]
//   --source limits the run to scraper_all rows of those sources.
//   --include-unenriched also creates events the enricher has not read yet (by default they
//   wait for the next pipeline, see src/lib/awaitsEnrichment.js).
// Pushes scraper_all rows into calendar_events.
//   - new event (no matching CE row) → INSERT as 'pending'
//   - existing CE row, scraper_all has fresher data → UPDATE non-locked, fill-empty fields
//   - existing CE row whose own source record moved the race → UPDATE date
//     (guards in src/lib/publishDateMove.js; every move made or refused is listed)
//   - a row left with no distances → its previous edition's, marked
//     distances_copied_from (src/lib/previousEditionDistances.js; every copy and
//     near miss is listed)
//   - rejected CE row → never touched
//   - fuzzy match (same date + similar name) → skipped, surfaced for admin
// Dry run by default — use --apply to write to DB.

const COLOR = process.stdout.isTTY && !process.env.NO_COLOR
const c = COLOR
  ? {
      reset: '\x1b[0m', bold: '\x1b[1m', dim: '\x1b[2m', italic: '\x1b[3m',
      red: '\x1b[31m', green: '\x1b[32m', yellow: '\x1b[33m', blue: '\x1b[34m',
      magenta: '\x1b[35m', cyan: '\x1b[36m', gray: '\x1b[90m',
    }
  : new Proxy({}, { get: () => '' })
const HR_HEAVY = '═'.repeat(80)
const HR_LIGHT = '─'.repeat(80)

const startedAt = new Date().toISOString()
const dryRun = !process.argv.includes('--apply')
const includeUnenriched = process.argv.includes('--include-unenriched')
// Field-level "skip" details (already_populated, locked, terrain_conflict,
// etc.) are rarely actionable in normal review — they describe "the
// publisher dropped this incoming field on purpose". Hide all of them by
// default. Pass --show-skips for the full report.
const showSkips = process.argv.includes('--show-skips')
const sourceArg = process.argv.indexOf('--source')
const sources = sourceArg >= 0
  ? String(process.argv[sourceArg + 1] || '').split(',').map((s) => s.trim()).filter(Boolean)
  : null
if (sourceArg >= 0 && !sources.length) {
  console.error('--source needs a comma-separated list of sources')
  process.exit(1)
}

if (dryRun) {
  console.log(c.bold + c.yellow + '\n' + HR_HEAVY)
  console.log('  DRY RUN — no DB writes. Use --apply to commit.')
  console.log(HR_HEAVY + c.reset)
  console.log(c.dim + '  legend: ' + c.reset
    + c.green + '+' + c.reset + ' new pending CE row, '
    + c.yellow + '~' + c.reset + ' update existing CE')
  console.log(c.dim + '  hidden by default: per-field skip details (already_populated, locked, terrain_conflict, …). Pass --show-skips for the full report.' + c.reset)
  console.log()
} else {
  console.log(c.bold + c.red + '\n' + HR_HEAVY)
  console.log('  --APPLY MODE — writing to calendar_events.')
  console.log(HR_HEAVY + c.reset + '\n')
}

function locationToString(loc) {
  if (!loc) return ''
  if (typeof loc === 'string') return loc
  if (typeof loc === 'object') {
    return [loc.city, loc.region, loc.country].filter(Boolean).join(', ') || JSON.stringify(loc)
  }
  return String(loc)
}

function fmtVal(v) {
  if (v === null || v === undefined) return '∅'
  if (Array.isArray(v)) return `[${v.join(', ')}]`
  if (typeof v === 'string' && v.length > 60) return `"${v.slice(0, 57)}…"`
  if (typeof v === 'string') return `"${v}"`
  return String(v)
}

publishToCalendar({ dryRun, sources, includeUnenriched })
  .then(async ({ created, updated, unchanged, rejectedSkipped, fuzzySkipped, awaitingEnrichment, errors, createdLog, updatedLog, fuzzyLog, dateMoveLog, editionCopyLog }) => {
    // ─── Created ─────────────────────────────────────────────────
    if (createdLog && createdLog.length > 0) {
      console.log(c.bold + HR_HEAVY + c.reset)
      console.log(c.bold + `  ${dryRun ? 'Would create' : 'Created'} ${createdLog.length} new pending CE row(s)` + c.reset)
      console.log(c.gray + HR_LIGHT + c.reset)
      for (const ce of createdLog) {
        const place = [locationToString(ce.location), ce.voivodeship].filter(Boolean).join(' / ')
        console.log(
          `  ${c.green}+${c.reset} `
          + c.cyan + `[${ce.date}]` + c.reset
          + ' ' + c.bold + `"${ce.name}"` + c.reset
          + (place ? c.dim + ` — ${place}` + c.reset : '')
          + c.gray + `  (${ce.source}:${ce.source_id})` + c.reset
        )
        if (ce.missing && ce.missing.length > 0) {
          console.log('      ' + c.yellow + 'missing: ' + c.reset + ce.missing.join(', '))
        }
      }
    }

    // ─── Updated ─────────────────────────────────────────────────
    if (updatedLog && updatedLog.length > 0) {
      const realUpdates = updatedLog.filter(u => !u.no_op)
      const noOpSkips = updatedLog.filter(u => u.no_op)

      // Aggregate skip stats so we can show a one-line summary even when
      // hiding details. Useful for spotting unusual spikes without scrolling.
      const skipReasonCounts = {}
      let totalSkipFields = 0
      for (const u of updatedLog) {
        for (const s of u.skipped || []) {
          totalSkipFields++
          skipReasonCounts[s.reason] = (skipReasonCounts[s.reason] || 0) + 1
        }
      }

      if (realUpdates.length > 0) {
        console.log()
        console.log(c.bold + HR_HEAVY + c.reset)
        console.log(c.bold + `  ${dryRun ? 'Would update' : 'Updated'} ${realUpdates.length} existing CE row(s)` + c.reset)
        console.log(c.gray + HR_LIGHT + c.reset)
        for (const u of realUpdates) {
          // Skip-detail mode: print row only if it has writes OR (when --show-skips) any skips
          const skipsToPrint = showSkips ? (u.skipped || []) : []
          if ((!u.fields || u.fields.length === 0) && skipsToPrint.length === 0) continue

          console.log(
            `  ${c.yellow}~${c.reset} `
            + c.cyan + `[${u.date}]` + c.reset
            + ' ' + c.bold + `"${u.name}"` + c.reset
            + c.gray + `  (ce.id=${u.ce_id})` + c.reset
          )
          if (u.writes && u.writes.length > 0) {
            for (const w of u.writes) {
              const tag = w.overwrite
                ? c.red + 'overwrite' + c.reset
                : c.green + 'fill' + c.reset
              console.log(
                '      ' + c.green + 'writes:  ' + c.reset
                + c.bold + w.field + c.reset
                + c.gray + ' [' + c.reset + tag + c.gray + ']' + c.reset
                + '  ' + c.dim + fmtVal(w.ce_value) + c.reset
                + c.gray + ' → ' + c.reset + fmtVal(w.sa_value)
              )
            }
          } else if (u.fields && u.fields.length > 0) {
            // Fallback for older run logs without per-field write detail
            console.log('      ' + c.green + 'writes:  ' + c.reset + u.fields.join(', '))
          }
          if (u.missing && u.missing.length > 0) {
            console.log('      ' + c.yellow + 'missing: ' + c.reset + u.missing.join(', '))
          }
          for (const s of skipsToPrint) {
            const reasonColor = s.reason === 'locked' ? c.red : c.yellow
            console.log(
              '      ' + c.red + '!skip:   ' + c.reset
              + c.bold + s.field + c.reset
              + c.gray + ' (' + c.reset + reasonColor + s.reason + c.reset + c.gray + ')' + c.reset
              + c.dim + `  ce=${fmtVal(s.ce_value)} sa=${fmtVal(s.sa_value)}` + c.reset
            )
          }
        }
      }

      // No-op skips section — only shown with --show-skips. Otherwise rolled
      // into the aggregate skip stats below.
      if (showSkips && noOpSkips.length > 0) {
        console.log()
        console.log(c.bold + HR_HEAVY + c.reset)
        console.log(c.bold + `  ${noOpSkips.length} CE row(s) with all-skipped fields (data not landing)` + c.reset)
        console.log(c.gray + HR_LIGHT + c.reset)
        for (const u of noOpSkips) {
          console.log(
            `  ${c.red}!${c.reset} `
            + c.cyan + `[${u.date}]` + c.reset
            + ' ' + c.bold + `"${u.name}"` + c.reset
            + c.gray + `  (ce.id=${u.ce_id})` + c.reset
          )
          for (const s of u.skipped || []) {
            const reasonColor = s.reason === 'locked' ? c.red : c.yellow
            console.log(
              '      ' + c.red + '!skip:   ' + c.reset
              + c.bold + s.field + c.reset
              + c.gray + ' (' + c.reset + reasonColor + s.reason + c.reset + c.gray + ')' + c.reset
              + c.dim + `  ce=${fmtVal(s.ce_value)} sa=${fmtVal(s.sa_value)}` + c.reset
            )
          }
        }
      }

      // One-line skip-stats summary (always shown when there are skips)
      if (!showSkips && totalSkipFields > 0) {
        const noOpCount = noOpSkips.length
        const breakdown = Object.entries(skipReasonCounts)
          .sort((a, b) => b[1] - a[1])
          .map(([reason, n]) => `${reason}=${n}`)
          .join(', ')
        console.log()
        console.log(c.dim + `  ${totalSkipFields} field-level skips suppressed (${breakdown})` + c.reset)
        if (noOpCount > 0) {
          console.log(c.dim + `  ${noOpCount} CE row(s) had every field skipped (no data landed). Pass --show-skips for details.` + c.reset)
        }
      }
    }

    // ─── Date moves ──────────────────────────────────────────────
    // Always shown, refused ones too: a refused move is a race whose public
    // date may be wrong, and only an admin can settle it.
    if (dateMoveLog && dateMoveLog.length > 0) {
      const moved = dateMoveLog.filter(m => m.moved)
      const refused = dateMoveLog.filter(m => !m.moved)
      console.log()
      console.log(c.bold + HR_HEAVY + c.reset)
      console.log(c.bold + `  Date moves: ${moved.length} ${dryRun ? 'would move' : 'moved'}, ${refused.length} refused` + c.reset)
      console.log(c.gray + HR_LIGHT + c.reset)
      for (const m of dateMoveLog) {
        const mark = m.moved ? c.yellow + '→' + c.reset : c.red + '✗' + c.reset
        console.log(
          `  ${mark} `
          + c.cyan + `[${m.ce_date} → ${m.sa_date}]` + c.reset
          + ' ' + c.bold + `"${m.name}"` + c.reset
          + c.gray + `  (ce.id=${m.ce_id}, ${m.source}:${m.source_id})` + c.reset
          + (m.moved ? '' : '  ' + c.yellow + m.reason + c.reset + (m.collides_with ? c.gray + ` with ce.id=${m.collides_with}` + c.reset : ''))
        )
        if (m.deadline) {
          console.log('      ' + c.dim + 'registration_deadline: ' + c.reset + fmtVal(m.deadline.from) + c.gray + ' → ' + c.reset + fmtVal(m.deadline.to))
        }
      }
      if (moved.length > 0) {
        console.log(c.bold + `  Then run publish-event-pages.js --apply and commit public/data-version.json:` + c.reset
          + c.dim + ` a moved row's /kalendarz/<name>-<date> address changes, and that run leaves a redirect at the old one.` + c.reset)
      }
    }

    // ─── Distances from the previous edition ────────────────────
    // Always shown, near misses too: a copy is a guess an admin may want to
    // check, and a near miss is a race that may deserve one.
    if (editionCopyLog && editionCopyLog.length > 0) {
      const copies = editionCopyLog.filter(e => e.copied)
      const misses = editionCopyLog.reduce((n, e) => n + e.near_misses.length, 0)
      console.log()
      console.log(c.bold + HR_HEAVY + c.reset)
      console.log(c.bold + `  Distances from the previous edition: ${copies.length} ${dryRun ? 'would copy' : 'copied'}, ${misses} near miss(es)` + c.reset)
      console.log(c.gray + HR_LIGHT + c.reset)
      for (const e of editionCopyLog) {
        const mark = e.copied ? c.green + '⇐' + c.reset : c.gray + '·' + c.reset
        console.log(
          `  ${mark} `
          + c.cyan + `[${e.date}]` + c.reset
          + ' ' + c.bold + `"${e.name}"` + c.reset
          + c.dim + ` — ${locationToString(e.location)}` + c.reset
          + c.gray + `  (${e.ce_id ? 'ce.id=' + e.ce_id : 'new'}, ${e.source}:${e.source_id})` + c.reset
        )
        if (e.from) {
          console.log('      ' + c.green + 'from:    ' + c.reset
            + c.cyan + `[${e.from.date}]` + c.reset + ` "${e.from.name}"`
            + c.gray + `  (ce.id=${e.from.id}, similarity ${e.from.similarity})` + c.reset
            + '  ' + fmtVal(e.from.distances))
        }
        for (const m of e.near_misses) {
          console.log('      ' + c.yellow + 'near:    ' + c.reset
            + c.cyan + `[${m.date}]` + c.reset + ` "${m.name}"`
            + c.gray + `  (ce.id=${m.id}, similarity ${m.similarity}, ` + c.reset + c.yellow + m.reason + c.reset + c.gray + ')' + c.reset)
        }
      }
    }

    // ─── Fuzzy-skipped ───────────────────────────────────────────
    if (fuzzyLog && fuzzyLog.length > 0) {
      console.log()
      console.log(c.bold + HR_HEAVY + c.reset)
      console.log(c.bold + `  Fuzzy-skipped: ${fuzzyLog.length} scraper_all row(s) match an existing CE on date+name (would create duplicate)` + c.reset)
      console.log(c.gray + HR_LIGHT + c.reset)
      for (const f of fuzzyLog) {
        console.log(
          `  ${c.yellow}≈${c.reset} `
          + c.cyan + `[${f.date}]` + c.reset
          + ' ' + c.bold + `"${f.sa_name}"` + c.reset
          + c.gray + `  (${f.sa_source}:${f.sa_source_id})` + c.reset
        )
        console.log(
          '      ' + c.dim + 'matches CE: ' + c.reset
          + c.italic + `"${f.ce_name}"` + c.reset
          + c.gray + `  sa.loc=${fmtVal(f.sa_location)}  ce.loc=${fmtVal(f.ce_location)}` + c.reset
        )
        console.log('      ' + c.dim + 'reason=' + c.reset + c.yellow + f.reason + c.reset)
      }
    }

    // ─── Completeness summary ────────────────────────────────────
    // Across the events touched this run (created + real updates), report how
    // many are still missing valuable enrichment fields — and specifically how
    // many are missing more than just `website` (the most commonly-empty one).
    const completenessRows = [
      ...(createdLog || []).filter(r => Array.isArray(r.missing)),
      ...(updatedLog || []).filter(r => !r.no_op && Array.isArray(r.missing)),
    ]
    if (completenessRows.length > 0) {
      const fieldCounts = {}
      let complete = 0
      let onlyWebsite = 0
      let moreThanWebsite = 0
      for (const r of completenessRows) {
        const miss = r.missing
        if (miss.length === 0) { complete++; continue }
        for (const f of miss) fieldCounts[f] = (fieldCounts[f] || 0) + 1
        if (miss.length === 1 && miss[0] === 'website') onlyWebsite++
        else moreThanWebsite++
      }
      const breakdown = Object.entries(fieldCounts)
        .sort((a, b) => b[1] - a[1])
        .map(([f, n]) => `${f}=${n}`)
        .join(', ')

      console.log()
      console.log(c.bold + HR_HEAVY + c.reset)
      console.log(c.bold + `  Completeness  ` + c.reset
        + c.dim + `(${completenessRows.length} event(s) touched this run)` + c.reset)
      console.log(c.gray + HR_LIGHT + c.reset)
      console.log('  ' + c.green + 'fully populated:        ' + c.reset + complete)
      console.log('  ' + c.dim + 'missing only website:   ' + c.reset + onlyWebsite)
      console.log('  ' + c.yellow + 'missing more than that: ' + c.reset + c.bold + moreThanWebsite + c.reset
        + c.dim + ' (missing fields beyond just website)' + c.reset)
      if (breakdown) {
        console.log('  ' + c.dim + 'per-field missing:      ' + c.reset + breakdown)
      }
    }

    // ─── Summary footer ──────────────────────────────────────────
    console.log()
    console.log(c.bold + HR_HEAVY + c.reset)
    console.log(
      c.bold + '  Publish Summary  ' + c.reset
      + c.dim + 'created=' + c.reset + c.green + created + c.reset
      + c.dim + '  updated=' + c.reset + c.yellow + updated + c.reset
      + c.dim + '  unchanged=' + c.reset + unchanged
      + c.dim + '  rejectedSkipped=' + c.reset + (rejectedSkipped ? c.gray : '') + rejectedSkipped + c.reset
      + c.dim + '  fuzzySkipped=' + c.reset + (fuzzySkipped ? c.yellow : '') + (fuzzySkipped || 0) + c.reset
      + c.dim + '  errors=' + c.reset + (errors.length ? c.red : c.gray) + errors.length + c.reset
    )
    console.log(c.bold + HR_HEAVY + c.reset)
    for (const e of errors) {
      console.log(c.red + `    ERR: ${e.name || ''} ${e.message}` + c.reset)
    }

    if (!dryRun) {
      const logFile = await writeRunLog('publish', {
        script: 'publish',
        started_at: startedAt,
        ended_at: new Date().toISOString(),
        created,
        updated,
        unchanged,
        rejected_skipped: rejectedSkipped,
        awaiting_enrichment: awaitingEnrichment || 0,
        fuzzy_skipped: fuzzySkipped || 0,
        errors: errors.map(e => ({ name: e.name || null, message: String(e.message || e) })),
        created_events: (createdLog || []).map(ce => ({
          name: ce.name,
          date: ce.date,
          location: ce.location,
          voivodeship: ce.voivodeship,
          source: ce.source,
          source_id: ce.source_id,
        })),
        updated_events: (updatedLog || []).map(u => ({
          name: u.name,
          date: u.date,
          ce_id: u.ce_id,
          fields: u.fields || [],
          writes: u.writes || [],
          skipped: u.skipped || [],
          no_op: !!u.no_op,
        })),
        fuzzy_log: fuzzyLog || [],
        date_moves: dateMoveLog || [],
        previous_edition_distances: editionCopyLog || [],
      })
      console.log(c.dim + `\nRun log: ${logFile}` + c.reset)
    }
    process.exit(0)
  })
  .catch(async err => {
    console.error(c.red + c.bold + 'CRASH:' + c.reset, err)
    await writeRunLog('publish', {
      script: 'publish',
      started_at: startedAt,
      ended_at: new Date().toISOString(),
      crashed: true,
      error: { message: String(err.message || err), stack: err.stack || null },
    }).catch(() => {})
    process.exit(1)
  })
