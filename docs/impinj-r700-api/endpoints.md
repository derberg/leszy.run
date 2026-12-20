# Impinj R700 REST API: known endpoints

- Base URL: `https://<reader-ip>/api/v1`
- Auth: HTTP Basic (`root` / empty password by default)
- TLS: self-signed certificate. Node.js clients must skip verification
  (`rejectUnauthorized: false`); the backend and the checkpoint agent use an
  undici `Agent` with that option (`backend/src/reader/r700.js`,
  `checkpoint-agent/src/r700.js`).
- Firmware tested: 9.1.0
- Official API docs (login required): https://platform.impinj.com/site/docs/reader_api/index.gsp
- OpenAPI spec download (login required): https://support.impinj.com/hc/en-us/articles/32195454977555-Impinj-IoT-Device-Interface-API-OpenAPI-Spec

## Status

| Method | Path | Description |
|---|---|---|
| GET | `/status` | Reader status (see schema below) |
| GET | `/system` | Static hardware info: manufacturer, model, SKU, serial |
| GET | `/system/image` | Firmware version: `primaryFirmware`, `secondaryFirmware`, `buildDate` |
| GET | `/system/temperature` | `{ "systemTemperature": 47 }`, in degrees Celsius |
| GET | `/system/time` | `{ "systemTime": "...", "upTime": 38628 }`, `upTime` in seconds |
| GET | `/system/power` | `{ "powerSource": "auto", "allocatedPowerMilliwatts": 25500 }` |
| GET | `/system/hostname` | `{ "hostname": "impinj-17-0a-30" }` |

The backend's `GET /api/reader/:role/status` combines `/status`,
`/system/image`, `/system/temperature`, `/system/time` and `/system/power`
(`backend/src/routes/reader.js`).

### `/status` response schema

```json
{
  "interface": "IoT",
  "status": "running",
  "time": "2026-03-04T07:43:07Z",
  "serialNumber": "37025450820",
  "mqttBrokerConnectionStatus": "connected",
  "mqttTlsAuthentication": "none",
  "kafkaClusterConnectionStatus": "disconnected",
  "activePreset": { "id": "leszyrun", "profile": "inventory" },
  "eventWebhookStatus": { "status": "disabled" }
}
```

`status` values: `"running"`, `"idle"`, `"starting"`, `"stopping"`. The
checkpoint agent treats any value other than `"running"` as a reader that is
not reading and configures and starts it again
(`checkpoint-agent/src/app.js`, `pollReaderHealth`).

## MQTT

| Method | Path | Description |
|---|---|---|
| GET | `/mqtt` | Read current MQTT config |
| PUT | `/mqtt` | Write MQTT config (see mqtt.md for the full schema) |

## Inventory profiles

| Method | Path | Description |
|---|---|---|
| GET | `/profiles/inventory/presets` | List preset IDs |
| GET | `/profiles/inventory/presets/{presetId}` | Read a preset |
| PUT | `/profiles/inventory/presets/{presetId}` | Create or update an inventory preset |
| POST | `/profiles/inventory/presets/{presetId}/start` | Start inventory using preset |
| POST | `/profiles/stop` | Stop any running inventory/profile |

LeszyRun always uses the preset ID `leszyrun`.

### Start / stop notes

- Start: `POST` with body `{}`. Returns 204 on success, 409 if already running.
- Stop: `POST /profiles/stop` with body `{}`. Returns 204 on success.
- A running preset cannot be changed: `PUT` returns 409 "The preset is
  running". The checkpoint agent therefore stops the reader before it uploads
  the preset (`checkpoint-agent/src/r700.js`, `stopQuietly`).
- Wrong paths (all return 404): `PUT /profiles/inventory/presets/{id}/start`, `PUT /profiles/inventory/stop`, `POST /profiles/inventory/stop`

### Preset body schema (LeszyRun preset)

```json
{
  "antennaConfigs": [
    {
      "antennaPort": 1,
      "transmitPowerCdbm": 3150,
      "inventorySession": 1,
      "inventorySearchMode": "dual-target",
      "estimatedTagPopulation": 32,
      "rfMode": 1210
    }
  ]
}
```

Repeat for ports 1–4 (or only the ports with connected antennas). Both preset
files list all four ports.

The backend's preset is `backend/src/inventory-preset.json`. It seeds the
`inventory_preset` setting on the first `GET /api/reader/preset`, and from then
on the backend uploads the stored setting, which the reader page edits
(`backend/src/routes/reader.js`). The checkpoint agent uploads its own
`checkpoint-agent/src/inventory-preset.json`, which is the same except
`inventorySession: 2`.

## Antenna hub

| Method | Path | Description |
|---|---|---|
| GET | `/system/antenna-hub` | Antenna hub status |
| PUT | `/system/antenna-hub/enable` | Enable hub |
| PUT | `/system/antenna-hub/disable` | Disable hub |

Returns `{ "status": "Disabled" }` when no hub is attached.
When enabled returns `{ "status": "Enabled", "antennaStates": [...] }`.

The antenna hub is an optional accessory. Antennas connected directly to the
R700 ports (1–4) are not reported by this endpoint.

## MQTT event format (published by the reader to the broker)

Topic: the configured `eventTopic` field (e.g. `leszyrun`).

The reader publishes RFID reads as JSON to the configured `eventTopic`. Only
`tagInventory` events are used: the EPC arrives base64-encoded in
`tagInventoryEvent.epc`, next to `peakRssiCdbm` and `antennaPort`.

The backend's MQTT client (`backend/src/mqtt/client.js`) subscribes to the main
reader's topic and its subtopics (`leszyrun` and `leszyrun/#` by default, the
`mqtt_topic_main` setting), and to the finish reader's topic and subtopics
when it differs (`mqtt_topic_finish`, default `leszyrun/finish`). The
checkpoint agent subscribes to `leszyrun/checkpoint` and
`leszyrun/checkpoint/#` (`MQTT_TOPIC`).

## Notes

- `additionalProperties: false` is enforced on all PUT bodies: unknown fields cause HTTP 400.
- `active: true` must be set in the MQTT config PUT for the connection to actually establish.
- Firmware 7.4+ requires HTTPS.
- There is no `workState` field. Use the `status` field from the `/status` endpoint.
- There is no `/system/status`. The correct path is `/status`.
- There is no `/system/antennas`. The correct path is `/system/antenna-hub`.
