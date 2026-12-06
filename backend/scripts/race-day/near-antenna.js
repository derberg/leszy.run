#!/usr/bin/env node
// Who is near the antenna right now: listens to the reader's MQTT for a few seconds and names
// every tag it heard (runner bib, team baton, or unknown). Read-only. Works before the gun, when
// the backend stores no reads (gate_events are written only during an active race).
import { spawn } from 'node:child_process'
import { createWriteStream } from 'node:fs'
import { parseArgs, uuid, num, connection, query, table, shellQuote, SSH_OPTS } from './lib/host.js'
import { clock, teamNumbers } from './lib/relay.js'

const usage = `Usage: node near-antenna.js --event <event id> [--seconds 20] [--topic '#'] [--save reads.jsonl]
                              [--ssh <host>] [--db <url>]

Runs mosquitto_sub on the host (over ssh with --ssh) for --seconds, decodes each tagInventory
message and prints one row per tag: who it is, reads, strongest and last RSSI, last seen.
--save appends every read as JSON lines {epc, at, rssi} for lap-threshold.js --reads.`

const args = parseArgs(process.argv.slice(2), { usage })
const conn = connection(args)
const ev = uuid(args.event, 'event')
const seconds = num(args.seconds, 'seconds', 20)
const topic = args.topic || '#'

const people = query(conn, `SELECT p.bib_number, p.last_name, p.rfid_epc, p.team_id, p.category_id, p.created_at
  FROM participants p WHERE p.event_id = '${ev}' AND p.removed_at IS NULL`)
const cats = query(conn, `SELECT id, name FROM categories WHERE event_id = '${ev}' AND team_mode = 'relay_free'`)
const batons = query(conn, `SELECT team_id, epc FROM team_batons WHERE event_id = '${ev}' AND epc IS NOT NULL`)
const numbers = teamNumbers(cats, people.map(p => ({ teamId: p.team_id, categoryId: p.category_id, createdAt: Date.parse(p.created_at) })))
const name = new Map()
for (const p of people) if (p.rfid_epc) name.set(p.rfid_epc, `#${p.bib_number} ${p.last_name}${p.team_id ? ` (team ${numbers.get(p.team_id) ?? '?'})` : ''}`)
for (const b of batons) name.set(b.epc, `BATON ${numbers.get(b.team_id) ?? '?'}`)

const sub = ['mosquitto_sub', '-h', 'localhost', '-t', shellQuote(topic), '-W', String(seconds)]
const child = args.ssh
  ? spawn('ssh', [...SSH_OPTS, args.ssh, sub.join(' ')])
  : spawn('mosquitto_sub', ['-h', 'localhost', '-t', topic, '-W', String(seconds)])
const save = args.save ? createWriteStream(args.save, { flags: 'a' }) : null
const seen = new Map()
let buf = ''
child.stdout.on('data', (d) => {
  buf += d
  let i
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1)
    let m
    try { m = JSON.parse(line) } catch { continue }
    if (m.eventType !== 'tagInventory' || !m.tagInventoryEvent) continue
    const { epc: raw, peakRssiCdbm: rssi } = m.tagInventoryEvent
    const epc = Buffer.from(raw, 'base64').toString('hex').toUpperCase()   // as backend/src/mqtt/client.js
    const at = Date.now()
    save?.write(JSON.stringify({ epc, at, rssi }) + '\n')
    const s = seen.get(epc) || { n: 0, max: -Infinity, last: null, at: 0 }
    s.n++; s.max = Math.max(s.max, rssi); s.last = rssi; s.at = at
    seen.set(epc, s)
  }
})
child.stderr.on('data', (d) => process.stderr.write(d))
child.on('close', () => {
  save?.end()
  console.log(`== ${seen.size} tags heard in ${seconds} s`)
  table([...seen].sort((a, b) => b[1].max - a[1].max).map(([epc, s]) => ({
    who: name.get(epc) || `unknown …${epc.slice(-6)}`, reads: s.n, max: s.max, last: s.last, seen: clock(s.at),
  })))
})
