# RFID audit queries

## RFID Audit Queries

DB credentials: container `leszyrun-db-1`, user `leszyrun`, db `leszyrun`.

The commands below are for the Mac's Docker database. A race timed on checkpoint1 has its
`gate_events` and `gate_crossings` only in that Pi's native Postgres, so run the same SQL
there over ssh: `PGPASSWORD=leszyrun psql -U leszyrun -d leszyrun -h localhost -f q.sql`
(plain `psql` fails authentication). Copy the query over as a file, because quoting through
ssh breaks. The Pi's journald keeps only the current boot, and reads below the event's
`rssi_threshold` are never stored, so `gate_events` is the only record of a past race. It
holds only reads of the tags of a race that was running (participants mapped at race start
and baton tags), plus the 2 minutes after Stop.

Investigation flow: start with query 5 to get the EPC, then query 1 to check that the R700 saw
the tag, and if it has rows, query 2 to check antenna coverage.

1. Did the R700 see this EPC at all?
```bash
docker exec -it leszyrun-db-1 psql -U leszyrun -d leszyrun \
  -c "SELECT received_at, antenna_port, rssi_cdbm, topic FROM gate_events WHERE epc = '<EPC>' ORDER BY received_at;"
```
Zero rows: the reader never reported the tag while a race that knew it was running (a hardware
or RF issue, or a tag that was not on the participant at race start). Rows present: look at the
detector logic.

2. What did each antenna see for a participant?
```bash
docker exec -it leszyrun-db-1 psql -U leszyrun -d leszyrun \
  -c "SELECT antenna_port, COUNT(*) as pings, MIN(rssi_cdbm) as worst_rssi, MAX(rssi_cdbm) as best_rssi FROM gate_events WHERE epc = '<EPC>' GROUP BY antenna_port ORDER BY antenna_port;"
```

3. All pings for a race, the full timeline
```bash
docker exec -it leszyrun-db-1 psql -U leszyrun -d leszyrun \
  -c "SELECT ge.received_at, ge.epc, ge.antenna_port, ge.rssi_cdbm, p.first_name, p.last_name FROM gate_events ge LEFT JOIN participants p ON p.rfid_epc = ge.epc WHERE ge.race_run_id = '<RACE_RUN_ID>' ORDER BY ge.received_at;"
```

4. Participants with no finish crossing
```bash
docker exec -it leszyrun-db-1 psql -U leszyrun -d leszyrun \
  -c "SELECT p.first_name, p.last_name, p.rfid_epc, r.status, r.start_time, r.finish_time FROM results r JOIN participants p ON p.id = r.participant_id WHERE r.race_run_id = '<RACE_RUN_ID>' AND r.finish_time IS NULL ORDER BY r.start_time;"
```

5. Find the EPC by participant name
```bash
docker exec -it leszyrun-db-1 psql -U leszyrun -d leszyrun \
  -c "SELECT first_name, last_name, rfid_epc FROM participants WHERE last_name ILIKE '%<NAME>%';"
```

6. Find the race_run_id of a recent race
```bash
docker exec -it leszyrun-db-1 psql -U leszyrun -d leszyrun \
  -c "SELECT rr.id, rr.started_at, rr.status, c.name as category FROM race_runs rr JOIN categories c ON c.id = rr.category_id ORDER BY rr.created_at DESC LIMIT 10;"
```

7. Ping density per minute, to spot RF blackout windows
```bash
docker exec -it leszyrun-db-1 psql -U leszyrun -d leszyrun \
  -c "SELECT date_trunc('minute', received_at) as minute, COUNT(*) as pings FROM gate_events WHERE race_run_id = '<RACE_RUN_ID>' GROUP BY 1 ORDER BY 1;"
```
