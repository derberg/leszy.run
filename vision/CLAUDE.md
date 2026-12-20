# vision/

Before changing anything under `vision/`, invoke the `vision-bib-recognition` skill (design, GDPR limits) and, for running or retraining, `running-vision-pipeline`.

## Never

- Do not add an AGPL dependency to `vision/`. The YOLOv8 and Ultralytics family is banned. LeszyRun itself is AGPL-3.0-only, but only because its author chose so: third-party AGPL code would remove the author's freedom to license it any other way. Person detection is MediaPipe, Apache 2.0, and it is enough.
- Do not report a vision read rate measured on runners the model trained on. Race photographs may train the torso reader only with runners held out by bib number, and only the held-out runners measure it. Do not commit the torso reader's labels, crops or weights: they come from photographs of people.
- Do not give `vision/` a database client, a Supabase client, or any outbound network call. The GDPR position rests on the photographs staying on the capture machine. The only way data leaves `vision/` is a file on disk (`sightings.jsonl`, `health.json`, `crops/`) that the Node backend tails: extend that log rather than opening a socket. The one download is the setup script `scripts/fetch_models.py`, which fetches the person detector's weights once and sends nothing.
- Do not add a `trg_reset_synced_at_*` trigger or a `configSync.js` entry for `vision_sessions`, `vision_sightings` or `vision_reviews`, and do not add a `synced_at` column to them. They are device-local on purpose; syncing them would push camera evidence to Supabase and break the data protection position.
