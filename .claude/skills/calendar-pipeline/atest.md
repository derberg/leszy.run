# Course atest (PZLA)

## Course atest (PZLA certification)

A race page marks a distance „✓ atest” and lists it under „Atest PZLA” when that
course is in the PZLA register of certified courses
(http://www.taddziek.pl/rejestr_tras_atestowanych.html, plain http: its https serves
the hosting company's certificate). It is the only national list. It certifies a
course, not an edition, and has no date or URL, so it is matched by town, distance
(±50 m) and name (`backend/src/lib/atestMatch.js`), together with what the regulamin
says (`scraper_all.atest_claim`, extracted from the regulamin by both step 7, the Ollama enricher
(`atest_claim_from` in `enricher/enricher/steps/merge.py`), and step 8.1, Claude, behind the same
evidence gate: the document must mention atest, certyfikat, AIMS or a course measurement,
„pomiar trasy”):

- Published (`scraper_all.atest` → `calendar_events.atest`, `[{ km, certified_on, source }]`):
  the regulamin claims it and a valid register row matches at least half the name
  (`both`), or no claim and the town (and its adjective, „Opolski”, „Żorski”) removed
  from both names (`register`) with either at least half the name and a shared word
  that is not generic (niepodległości, półmaraton, …), or every word of the shorter
  name, generic or not, when both names carry the town, or when that row is the only
  candidate of its distance in a town with fewer than 20 register rows (Ryki's
  BIEG NIEPODLEGŁOŚCI; Warsaw's stays in review). A children's row or a nordic walking
  row without a run never gets one: a festival lists every distance on each row;
- Review only (printed by `run-atest.js`, never shown): a regulamin that says the
  course has no atest (it wins over the register), a claim the register cannot back
  or backs with a void row, and a same-town same-distance near miss.

/kalendarz has an „Atest PZLA” filter (`?atest=1`, `hasCertifiedDistance` in
`public/src/lib/calendarData.js`); with the distance filter on, a race passes only when a
certified distance is inside it, so „Półmaraton” + atest means a certified half. List rows
carry a „✓ atest” tag. `atest` is one of `CALENDAR_FIELDS`, so it is in `events.json`.

To take an atest back, use `backend/scripts/revert-atest.js` (dry run by default,
`--apply` writes). `--id <scraper_all id>` nulls the atest in `scraper_all` and
`calendar_events` and adds `atest` to the calendar row's `locked_fields`, which is what
keeps the next daily run-atest + publish from putting it back (`--unlock` releases it).
`--run-log logs/atest-<ts>.json` restores every row a run changed to its value before
the run, where the row still holds that run's value; add `--lock` to keep it, or fix the
matching first, since the next run decides the same again.

A register row with any status („nie rozgrywa się”, expired, course changed) or
certified five or more years before the race does not count. The register is stored
in `atest_register` (service_role only); a failed fetch uses the stored copy.
