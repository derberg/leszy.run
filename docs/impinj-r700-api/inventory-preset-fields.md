# Impinj R700 inventory preset field reference

Researched 2026-03-04. Sources: Impinj Support Portal articles (403 on direct access),
web search results, cross-referenced with working LeszyRun preset (firmware 9.1.0).

Official docs (login required):
- RF Modes: https://support.impinj.com/hc/en-us/articles/1500003045181-Impinj-R700-Reader-Modes-RF-Modes
- TX Power table: https://support.impinj.com/hc/en-us/articles/1500003981601-Receive-Sensitivity-and-Transmit-Power-Index-Value-Table
- Session/SearchMode guide: https://support.impinj.com/hc/en-us/articles/360017167239

"LeszyRun default" below is the value in `backend/src/inventory-preset.json`.
That file seeds the `inventory_preset` setting, which the reader page edits and
the backend uploads to the reader. The checkpoint agent uploads its own
`checkpoint-agent/src/inventory-preset.json`, which has the same values.

## transmitPowerCdbm

Unit: centidBm (cdbm = dBm × 100). Step: 25 cdbm (0.25 dBm).

Max depends on power source and regulatory region:

| Power source | Max cdbm | Max dBm |
|---|---|---|
| PoE (802.3af) | ~3000 | 30.0 |
| PoE+ ETSI lower band | 3150 | 31.5 |
| PoE+ FCC / ETSI upper band | 3300 | 33.0 |

Minimum: ~1000 cdbm (10 dBm).

LeszyRun default: 3150 (31.5 dBm, PoE+).

## inventorySession

EPC Gen2 session flag. Controls how long a tag stays "quiet" (in state B) after being read,
before returning to state A (readable again).

| Value | Approx. quiet time |
|---|---|
| 0 | Immediate: the tag returns to A almost at once |
| 1 | ~500 ms (recommended for gates) |
| 2 | ~2 s |
| 3 | ~8 s |

Exact times depend on the tag (set by the persistence flag in the tag firmware).

Session 1 is the LeszyRun default, and session 2 is a trap for gate timing. The
usual reason given for session 2, fewer duplicate reads, gets the priority
backwards: at a finish line you want duplicates, because each read is an
independent chance to clear the RSSI floor. Measured at the 2026-08-07 night
race on session 2 + dual-target: ~0.9 reads/second/tag. Over a 12 s mass start
that gave ~10.5 reads per runner, but over a 1-2 s finish pass it gave exactly
one read per finisher, 36 out of 36, with no redundancy at all, and 3 of 36
runners produced no finish read. Session 1 (~500 ms quiet) gives about four
times as many chances per pass.

Use session 2 or 3 only where tags stay in the field for many seconds
(equipment check-in, bag drop), not at a gate people run through.

LeszyRun default: 1 (both presets). The checkpoint agent used 2 until
2026-12: its confirmer times a pass at its peak read, the same rule as the
finish, so it needs several reads per pass too.

## inventorySearchMode

Controls whether the reader cycles between tag state A and state B.

| Value | Behaviour |
|---|---|
| `single-target` | Reads only tags in state A. Faster but may miss tags that flip to B. |
| `dual-target` | Reads A, flips to B, reads B, flips back to A. Covers tags in both states. |
| `single-target-with-suppression` | Like single-target but with reader-side duplicate suppression. |

LeszyRun default: dual-target (both presets).

## estimatedTagPopulation

Hint for the EPC Gen2 Q algorithm. The reader uses this to tune the number of
timeslots in each inventory round to minimize collisions.

- Too low: many collisions, slow reads.
- Too high: wasted empty slots, slow reads.
- Rule of thumb: set it to the maximum number of tags you expect in the
  antenna field at the same time (not the total number of participants).

LeszyRun default: 32 (suitable for up to ~20 runners in the gate at once)

Increase to 64–128 for mass-start events. Decrease to 8–16 for single-runner testing.

## rfMode

Impinj-specific DRMID (Dense Reader Mode ID). Defines the RF physical layer:
Backscatter Link Frequency (BLF) and encoding (FM0 / Miller M2/M4/M8).

The R700 does not support mode 1000. If you need mode 1000 behaviour, use 1002.
(Confirmed by Impinj: "R700 supports the same RF Modes as Speedway R420 except for mode 1000.")

### AutoSet modes (dynamic: the reader cycles through several sub-modes automatically)

| ID | Name |
|---|---|
| 1002 | AutoSet Dense Reader Deep Scan |
| 1003 | AutoSet Static Fast |
| 1004 | AutoSet Static Dense Reader |

AutoSet modes optimise automatically but add variable latency. Avoid them for
gate timing, where read behaviour must be predictable.

### Static modes (R700-specific)

| ID | Notes |
|---|---|
| 1210 | Default R700 static mode. LeszyRun default. Good balance of range and speed. |
| 1220 | Higher range variant. Use with long cable runs or difficult RF environments. |

Exact BLF/encoding values for 1210/1220 are not published in accessible Impinj docs
(portal returns 403). Values confirmed to work on firmware 9.1.0.

LeszyRun default: 1210

## Notes on what was not verified

- Exact BLF (kHz) and Miller encoding (M2/M4) for modes 1210 and 1220: not found
  in publicly accessible docs. If you have portal access, see the RF Modes article above.
- Full list of all valid rfMode IDs: the portal is blocked. The list above is what
  was found through web search and cross-referenced with working configs.
- Minimum transmitPowerCdbm: 1000 cdbm (10 dBm) was found in one source and is
  unconfirmed.
