// How the race-day scripts reach a timing host: psql and the backend API, either on this machine
// or on a Pi over ssh. Node built-ins only, so a script runs on the Mac against checkpoint1
// (`--ssh cp1`) or on the Pi itself, without npm install.
//
// Reads go through psql (read-only SELECTs). Every write goes through the backend API, never SQL:
// the API applies the same checks as the admin panel and reloads the detector.
import { spawnSync } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { teamNumbers } from './relay.js'

const DEFAULT_DB = 'postgres://leszyrun:leszyrun@localhost:5432/leszyrun'   // backend/src/db/index.js
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Parse `--key value` and `--flag` arguments.
 * @param {string[]} argv
 * @param {{ flags?: string[], usage: string }} spec
 */
export function parseArgs(argv, { flags = [], usage }) {
  const out = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--help' || a === '-h') { console.log(usage); process.exit(0) }
    if (!a.startsWith('--')) { out._.push(a); continue }
    const key = a.slice(2)
    if (flags.includes(key)) out[key] = true
    else {
      const v = argv[++i]
      if (v === undefined) die(`--${key} needs a value\n\n${usage}`)
      out[key] = v
    }
  }
  return out
}

export function die(msg) {
  console.error(msg)
  process.exit(2)
}

export function uuid(v, name) {
  if (!v || !UUID.test(v)) die(`--${name} must be a UUID (got ${v ?? 'nothing'})`)
  return v.toLowerCase()
}

export function num(v, name, fallback) {
  if (v === undefined) return fallback
  const n = Number(v)
  if (!Number.isFinite(n)) die(`--${name} must be a number (got ${v})`)
  return n
}

// ServerAlive* end a session whose network went away (a hotspot dropping), instead of hanging.
export const SSH_OPTS = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=10', '-o', 'ServerAliveCountMax=3']

// One line instead of a stack trace when the host is unreachable or a query fails.
for (const ev of ['uncaughtException', 'unhandledRejection']) {
  process.on(ev, (err) => { console.error(`ERROR: ${err?.message ?? err}`); process.exit(1) })
}

/**
 * The connection options every script takes: --ssh <host>, --ssh-config <file>, --db <url>, --api <url>.
 * --ssh-config is passed to ssh as `-F <file>` (a scratch config with the host alias and its own
 * known_hosts), so nothing has to go into ~/.ssh/config.
 */
export function connection(args) {
  // A value starting with '-' would reach ssh as an option (e.g. -oProxyCommand=…), not a host.
  if (args.ssh && String(args.ssh).startsWith('-')) die(`--ssh must be a host name (got ${args.ssh})`)
  let sshConfig = null
  if (args['ssh-config'] !== undefined) {
    if (!args.ssh) die('--ssh-config needs --ssh <host>')
    // Absolute, so it can never start with '-'; a regular file, so a typo fails here, not in ssh.
    sshConfig = resolve(String(args['ssh-config']))
    if (!existsSync(sshConfig) || !statSync(sshConfig).isFile()) die(`--ssh-config: no such file ${sshConfig}`)
  }
  return { ssh: args.ssh || null, sshConfig, db: args.db || null, api: args.api || null }
}

/** ssh's arguments up to and including the host (no shell: each value is one argv entry). */
export function sshArgs(conn) {
  return [...SSH_OPTS, ...(conn.sshConfig ? ['-F', conn.sshConfig] : []), conn.ssh]
}

/** One shell word in single quotes, for a value that goes into a remote command line. */
export const shellQuote = (v) => `'${String(v).replace(/'/g, `'\\''`)}'`

// Every psql session is read-only on the server side too, not only by the SELECT check below.
const READ_ONLY = '-c default_transaction_read_only=on'

function run(cmd, argv, input, env) {
  const r = spawnSync(cmd, argv, { input, encoding: 'utf8', maxBuffer: 512 * 1024 * 1024, timeout: 180_000, env: env ? { ...process.env, ...env } : undefined })
  if (r.error) throw r.error
  return r
}

/**
 * Run one SELECT and return its rows as objects (json_agg, so types survive the trip).
 * Never pass it anything but a SELECT: the scripts write through the API only.
 */
export function query(conn, sql) {
  if (!/^\s*(select|with)\b/i.test(sql)) throw new Error('query() runs SELECTs only')
  const wrapped = `SELECT coalesce(json_agg(t), '[]'::json) FROM (${sql}) t;`
  let r
  if (conn.ssh) {
    // The Pi's own DATABASE_URL from ~/leszyrun/.env, unless --db names one.
    const db = conn.db ? shellQuote(conn.db) : `"\${DATABASE_URL:-${DEFAULT_DB}}"`
    const remote = `set -a; [ -f ~/leszyrun/.env ] && . ~/leszyrun/.env; PGOPTIONS=${shellQuote(READ_ONLY)} psql ${db} -X -A -t -q -v ON_ERROR_STOP=1 -f -`
    r = run('ssh', [...sshArgs(conn), remote], wrapped)
  } else {
    r = run('psql', [conn.db || process.env.DATABASE_URL || DEFAULT_DB, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-f', '-'], wrapped, { PGOPTIONS: READ_ONLY })
  }
  if (r.status !== 0) throw new Error(`psql failed (${r.status}): ${(r.stderr || r.stdout).trim()}`)
  return JSON.parse(r.stdout.trim() || '[]')
}

/**
 * Call the backend API (`/api/...`). Over --ssh without --api it runs curl on the host against
 * its own localhost:3001, so nothing needs to be reachable from outside.
 * @returns {{ status: number, body: any }}
 */
export async function api(conn, method, path, body) {
  const json = body === undefined ? undefined : JSON.stringify(body)
  if (conn.ssh && !conn.api) {
    const curl = ['curl', '-s', '-X', method, '-w', `'\\n%{http_code}'`, '-H', `'Content-Type: application/json'`]
    if (json !== undefined) curl.push('--data-binary', '@-')
    curl.push(`'http://localhost:3001/api${path}'`)
    const r = run('ssh', [...sshArgs(conn), curl.join(' ')], json)
    if (r.status !== 0) throw new Error(`ssh curl failed (${r.status}): ${r.stderr.trim()}`)
    const lines = r.stdout.trimEnd().split('\n')
    const status = Number(lines.pop())
    const text = lines.join('\n')
    return { status, body: text ? safeJson(text) : null }
  }
  const base = (conn.api || 'http://localhost:3001').replace(/\/$/, '')
  const res = await fetch(`${base}/api${path}`, {
    method,
    headers: json === undefined ? {} : { 'Content-Type': 'application/json' },
    body: json,
  })
  const text = await res.text()
  return { status: res.status, body: text ? safeJson(text) : null }
}

const safeJson = (t) => { try { return JSON.parse(t) } catch { return t } }

const ms = (iso) => (iso == null ? null : Date.parse(iso))

/**
 * Everything the relay scripts need about one race run, read from the host.
 * @param {object} conn
 * @param {string} raceRunId
 * @param {{ reads?: 'none'|'strong'|'all', strong?: number, from?: number, to?: number }} [opts]
 *        reads: which gate_events to load (members' reads at or above `strong`, or all reads)
 */
export async function loadRace(conn, raceRunId, opts = {}) {
  const [run] = query(conn, `
    SELECT rr.id, rr.status, rr.started_at, rr.finished_at, c.id AS category_id, c.name AS category,
           c.team_mode, c.team_lap_meters, e.id AS event_id, e.name AS event, e.slug,
           e.rssi_threshold, e.confirm_rssi_cdbm, e.gone_window_seconds, e.min_finish_seconds,
           e.lap_arrival_silence_seconds, e.lap_rssi_cdbm
    FROM race_runs rr JOIN categories c ON c.id = rr.category_id JOIN events e ON e.id = c.event_id
    WHERE rr.id = '${raceRunId}'`)
  if (!run) die(`race run ${raceRunId} not found on this host`)
  const ev = run.event_id

  const cats = query(conn, `SELECT id, name FROM categories WHERE event_id = '${ev}' AND team_mode = 'relay_free'`)
  const people = query(conn, `
    SELECT id, bib_number, first_name, last_name, gender, rfid_epc, team_id, category_id, created_at,
           withdrawn_at, removed_at
    FROM participants WHERE event_id = '${ev}'`)
  const numbers = teamNumbers(cats, people.filter(p => !p.removed_at).map(p => ({ teamId: p.team_id, categoryId: p.category_id, createdAt: ms(p.created_at) })))
  const batons = query(conn, `SELECT team_id, epc FROM team_batons WHERE event_id = '${ev}' AND epc IS NOT NULL`)
  const laps = query(conn, `
    SELECT id, team_id, participant_id, closed_at, peak_rssi_cdbm, source, status, reviewed_at, deleted_at
    FROM team_laps WHERE race_run_id = '${raceRunId}' ORDER BY closed_at`)

  // Team names: the API merges Supabase's registration teams with host_teams; offline, host_teams
  // alone, then the members' surnames.
  let names = {}
  try {
    const r = await api(conn, 'GET', `/events/${ev}/team-names`)
    if (r.status === 200 && r.body?.data) names = r.body.data
  } catch { /* offline: fall back below */ }
  if (!Object.keys(names).length) {
    for (const h of query(conn, `SELECT id, name FROM host_teams WHERE event_id = '${ev}'`)) names[h.id] = h.name
  }

  const byId = new Map(people.map(p => [p.id, p]))
  const teams = new Map()
  for (const p of people) {
    if (!p.team_id || p.category_id !== run.category_id || p.removed_at) continue
    if (!teams.has(p.team_id)) teams.set(p.team_id, { id: p.team_id, number: numbers.get(p.team_id) ?? null, members: [] })
    teams.get(p.team_id).members.push(p)
  }
  for (const t of teams.values()) {
    t.members.sort((a, b) => (a.bib_number ?? 1e9) - (b.bib_number ?? 1e9))
    t.name = names[t.id] || t.members.map(m => m.last_name).join('/')
    t.label = `${t.name} (baton ${t.number ?? '?'})`
    t.baton = batons.find(b => b.team_id === t.id)?.epc ?? null
    t.laps = laps.filter(l => l.team_id === t.id).map(l => ({ ...l, at: ms(l.closed_at) }))
    t.counted = t.laps.filter(l => !l.deleted_at && l.status === 'counted')
  }

  const out = {
    run: { ...run, gun: ms(run.started_at), end: ms(run.finished_at) },
    teams: [...teams.values()].sort((a, b) => (a.number ?? 1e9) - (b.number ?? 1e9)),
    people: byId,
    batons,
    reads: [],
  }

  if (opts.reads && opts.reads !== 'none') {
    const floor = opts.reads === 'strong' ? `AND (rssi_cdbm >= ${Number(opts.strong ?? -7000)} OR epc IN (SELECT epc FROM team_batons WHERE event_id = '${ev}' AND epc IS NOT NULL))` : ''
    const from = opts.from ? `AND received_at >= to_timestamp(${opts.from / 1000})` : ''
    const to = opts.to ? `AND received_at <= to_timestamp(${opts.to / 1000})` : ''
    out.reads = query(conn, `
      SELECT epc, (extract(epoch FROM received_at) * 1000)::bigint AS at, rssi_cdbm AS rssi
      FROM gate_events WHERE race_run_id = '${raceRunId}' ${floor} ${from} ${to} ORDER BY received_at`)
      .map(r => ({ epc: r.epc, at: Number(r.at), rssi: r.rssi }))
  }
  return out
}

/** Reads grouped by EPC, each list sorted by time. */
export function readsByEpc(reads) {
  const m = new Map()
  for (const r of reads) {
    if (!m.has(r.epc)) m.set(r.epc, [])
    m.get(r.epc).push(r)
  }
  return m
}

/** member id → sorted times of reads at or above `strong`. */
export function strongTimes(team, byEpc, strong) {
  const m = new Map()
  for (const p of team.members) {
    const rs = p.rfid_epc ? byEpc.get(p.rfid_epc) || [] : []
    m.set(p.id, rs.filter(r => r.rssi >= strong).map(r => r.at))
  }
  return m
}

/** "#12 Kowalska" for a participant id. */
export function who(race, id) {
  if (!id) return '—'
  const p = race.people.get(id)
  return p ? `#${p.bib_number} ${p.last_name}` : id.slice(0, 8)
}

/** Print rows as an aligned text table. */
export function table(rows, columns) {
  if (!rows.length) { console.log('(none)'); return }
  const cols = columns || Object.keys(rows[0])
  const w = cols.map(c => Math.max(c.length, ...rows.map(r => String(r[c] ?? '').length)))
  const line = (vals) => vals.map((v, i) => String(v ?? '').padEnd(w[i])).join('  ').trimEnd()
  console.log(line(cols))
  console.log(line(w.map(n => '-'.repeat(n))))
  for (const r of rows) console.log(line(cols.map(c => r[c])))
}
