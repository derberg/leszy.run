# vision

Reads leszy.run bib numbers from photographs taken at the finish gate. This is
phase 0: the goal is a measured read rate, not a running system. See
`docs/superpowers/specs/2026-09-30-vision-bib-recognition-design.md`.

## What this package never does

It never opens a network connection, never talks to a database, and never
uploads a photograph anywhere. Frames stay on the machine that captured them.
The data protection position rests on that, so keep it.

## How anything gets out, then

A file, and only a file.

```
scripts/capture.py     --> <queue>/<sensor_ns>.jpg      frames
scripts/read_queue.py  --> <queue>/sightings.jsonl      one line per runner
                       --> <queue>/crops/<ts>.jpg       the bib, or the torso below the chin
                       --> <queue>/health.json          heartbeat + diagnostics
```

The Fastify backend on the same machine tails those three and owns every
database write. Nothing here knows the backend exists. If the camera needs to
tell the app something new, add a field to the log rather than giving this
package a socket. The one file going the other way is `<queue>/recording.json`,
the pause switch of the camera audit tab, which the backend writes and
capture only reads.

### Running the reader

```bash
python scripts/capture.py --queue /mnt/ssd/frames --seconds 7200 &
python scripts/read_queue.py --queue /mnt/ssd/frames
```

The Pi 5 has no accelerator and reads about 8 frames a second, so capture
records 6 (`--fps`). The reader reads 3 frames at once (`--workers`), is
throttled at 10 a second (`--max-fps`) to leave CPU for the timing backend,
and skips frames more than 3 s behind the newest (`--max-lag-s`), moving them
to `done/` unread and keeping them on disk. What it feeds the admin screen is
a diagnostic view, not a timing source: the chip still times the race.

On a race Pi both run as systemd services: see section 8a of
[INSTALL-RASPBERRY-PI.md](INSTALL-RASPBERRY-PI.md).

Then open the event in the admin app and add the queue directory under
**Audyt kamery**.

## Running the tests

```bash
cd vision
python3.12 -m venv .venv
.venv/bin/pip install -e ".[dev]"
.venv/bin/python scripts/fetch_models.py
.venv/bin/python -m pytest
```

Add the `train` extra (`".[dev,train]"`) only if you intend to retrain the
recognizer. It pulls in PyTorch, which the Pi never needs.

Python 3.12 rather than the system default, because mediapipe publishes no
wheels for 3.14 yet.

## Models

`models/digits.onnx` (with its `.data` sidecar) is committed, so the tests and
the phase 0 measurement are reproducible against the exact weights that
produced the number. Regenerate it with `scripts/train_recognizer.py`.

`models/efficientdet_lite0.tflite` is 14 MB and is not committed. Fetch it
once. Tests that need it skip with an instruction until you do.

The torso reader's weights (`models/torso_reader.onnx`, or the files
`VISION_TORSO_MODEL` names) are trained on race photographs and never
committed. Without them the pipeline reads with the colour locator alone.

## Licensing

The project is AGPL-3.0-only (see the root LICENSE), but it takes no AGPL
dependencies: the YOLOv8 and Ultralytics family is not used here, because
third-party AGPL code would stop the author from ever licensing this code
any other way. Person detection is MediaPipe, Apache 2.0.
