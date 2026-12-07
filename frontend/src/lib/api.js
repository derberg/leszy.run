import { API_URL as BASE } from './apiOrigin.js'

async function send(method, path, body, isFile = false) {
  const opts = { method, headers: {} }
  if (isFile) {
    if (body) opts.body = body
  } else if (body !== undefined && body !== null) {
    opts.headers['Content-Type'] = 'application/json'
    opts.body = JSON.stringify(body)
  }

  const res = await fetch(`${BASE}/api${path}`, opts)
  if (res.status === 204) return null
  const json = await res.json()
  if (!res.ok) {
    const err = new Error(json.error || `HTTP ${res.status}`)
    err.status = res.status
    if (json.code) err.code = json.code
    throw err
  }
  return json
}

async function request(method, path, body, isFile = false) {
  const json = await send(method, path, body, isFile)
  return json && json.data
}

export const api = {
  // Generic methods for new routes
  get: (path) => request('GET', path),
  post: (path, body) => request('POST', path, body),
  patch: (path, body) => request('PATCH', path, body),
  del: (path) => request('DELETE', path),

  // Events
  events: {
    list: () => request('GET', '/events'),
    get: (id) => request('GET', `/events/${id}`),
    create: (body) => request('POST', '/events', body),
    update: (id, body) => request('PATCH', `/events/${id}`, body),
    delete: (id) => request('DELETE', `/events/${id}`),
  },

  // Categories
  categories: {
    list: (eventId) => request('GET', `/events/${eventId}/categories`),
    create: (eventId, body) => request('POST', `/events/${eventId}/categories`, body),
    update: (id, body) => request('PATCH', `/categories/${id}`, body),
    delete: (id) => request('DELETE', `/categories/${id}`),
    importCsv: (eventId, formData) => request('POST', `/events/${eventId}/import/categories`, formData, true),
  },

  // Participants
  participants: {
    list: (eventId) => request('GET', `/events/${eventId}/participants`),
    teamNames: (eventId) => request('GET', `/events/${eventId}/team-names`),
    teamCaptains: (eventId) => request('GET', `/events/${eventId}/team-captains`),
    // { data: { [participantId]: { role } }, online }: the whole answer, online included.
    consentPending: (eventId) => send('GET', `/events/${eventId}/consent-pending`),
    consentOffice: (id) => request('POST', `/participants/${id}/consent-office`),
    setHostTeamName: (eventId, teamId, name) => request('PUT', `/events/${eventId}/host-teams/${teamId}`, { name }),
    create: (eventId, body) => request('POST', `/events/${eventId}/participants`, body),
    update: (id, body) => request('PATCH', `/participants/${id}`, body),
    delete: (id) => request('DELETE', `/participants/${id}`),
    regenerateEmoji: (id) => request('POST', `/participants/${id}/regenerate-emoji`),
    importCsv: (eventId, formData) => request('POST', `/events/${eventId}/import/participants`, formData, true),
    checkin: (id, documents) => request('POST', `/participants/${id}/checkin`, { documents }),
    uncheckin: (id) => request('DELETE', `/participants/${id}/checkin`),
    withdraw: (id) => request('POST', `/participants/${id}/withdraw`),
    unwithdraw: (id) => request('DELETE', `/participants/${id}/withdraw`),
    startScan: () => request('POST', '/rfid/scan-mode/start'),
    stopScan: () => request('POST', '/rfid/scan-mode/stop'),
  },

  // Races
  races: {
    list: (eventId) => request('GET', `/events/${eventId}/races`),
    listForCategory: (categoryId) => request('GET', `/categories/${categoryId}/races`),
    start: (categoryId) => request('POST', `/categories/${categoryId}/races`, {}),
    update: (id, body) => request('PATCH', `/races/${id}`, body),
    audit: (raceRunId) => request('GET', `/races/${raceRunId}/audit`),
    assignGunStart: (raceRunId, participantIds) => request('POST', `/races/${raceRunId}/assign-gun-start`, { participantIds }),
  },

  // RFID
  rfid: {
    status: () => request('GET', '/rfid/status'),
  },

  // Reader (R700 management)
  reader: {
    getConfig: () => request('GET', '/reader/config'),
    saveConfig: (body) => request('PATCH', '/reader/config', body),
    preset: () => request('GET', '/reader/preset'),
    savePreset: (body) => request('PUT', '/reader/preset', body),
    status: (role) => request('GET', `/reader/${role}/status`),
    antennas: (role) => request('GET', `/reader/${role}/antennas`),
    configure: (role) => request('POST', `/reader/${role}/configure`),
    start: (role) => request('POST', `/reader/${role}/start`),
    stop: (role) => request('POST', `/reader/${role}/stop`),
  },

  // Camera audit (finish-gate bib recognition)
  // IMAGE_BASE is the raw URL, not request(): these endpoints return JPEG
  // bytes, not { data }. They are served by THIS backend on the capture
  // machine and the pictures never go anywhere else.
  vision: {
    sessions: (eventId) => request('GET', `/events/${eventId}/vision/sessions`),
    createSession: (eventId, body) => request('POST', `/events/${eventId}/vision/sessions`, body),
    session: (id) => request('GET', `/vision/sessions/${id}`),
    stop: (id) => request('POST', `/vision/sessions/${id}/stop`),
    resume: (id) => request('POST', `/vision/sessions/${id}/resume`),
    deleteSession: (id) => request('DELETE', `/vision/sessions/${id}`),
    recording: (id) => request('GET', `/vision/sessions/${id}/recording`),
    setRecording: (id, recording) => request('PUT', `/vision/sessions/${id}/recording`, { recording }),
    sightings: (id, params = {}) => {
      const q = new URLSearchParams(
        Object.entries(params).filter(([, v]) => v != null && v !== ''),
      ).toString()
      // The whole body, not just `data`: the tab pages with `total`.
      return send('GET', `/vision/sessions/${id}/sightings${q ? `?${q}` : ''}`)
    },
    review: (id, filter) => send('GET', `/vision/sessions/${id}/review${filter ? `?filter=${filter}` : ''}`),
    reviewFrames: (id, participantId, raceRunId) => request('GET', `/vision/sessions/${id}/review/${participantId}/frames${raceRunId ? `?raceRunId=${raceRunId}` : ''}`),
    setReview: (id, participantId, body) => request('PUT', `/vision/sessions/${id}/review/${participantId}`, body),
    clearReview: (id, participantId) => request('DELETE', `/vision/sessions/${id}/review/${participantId}`),
    cropUrl: (id, name) => `${BASE}/api/vision/sessions/${id}/crop/${encodeURIComponent(name)}`,
    frameUrl: (id, ts) => `${BASE}/api/vision/sessions/${id}/frame/${encodeURIComponent(ts)}`,
  },

  // Checkpoints
  checkpoints: {
    list: (eventId) => request('GET', `/events/${eventId}/checkpoints`),
    create: (eventId, body) => request('POST', `/events/${eventId}/checkpoints`, body),
    update: (id, body) => request('PATCH', `/checkpoints/${id}`, body),
    delete: (id) => request('DELETE', `/checkpoints/${id}`),
    observationsForRace: (raceRunId) => request('GET', `/races/${raceRunId}/checkpoint-observations`),
    postObservation: (checkpointId, body) => request('POST', `/checkpoints/${checkpointId}/observations`, body),
    agents: (eventId) => request('GET', `/events/${eventId}/checkpoint-agents`),
  },

  // Partners
  partners: {
    list: (eventId) => request('GET', `/events/${eventId}/partners`),
    create: (eventId, body) => request('POST', `/events/${eventId}/partners`, body),
    update: (id, body) => request('PATCH', `/partners/${id}`, body),
    delete: (id) => request('DELETE', `/partners/${id}`),
    uploadLogo: (id, formData) => request('POST', `/partners/${id}/logo`, formData, true),
    deleteLogo: (id) => request('DELETE', `/partners/${id}/logo`),
  },

  // Results
  results: {
    list: (raceRunId, gender) => request('GET', `/races/${raceRunId}/results${gender ? `?gender=${gender}` : ''}`),
    listForEvent: (eventId) => request('GET', `/events/${eventId}/results`),
    update: (id, body) => request('PATCH', `/results/${id}`, body),
    exportCsv: (raceRunId, gender) => `${BASE}/api/races/${raceRunId}/export/csv${gender ? `?gender=${gender}` : ''}`,
    exportPdf: (raceRunId, gender) => `${BASE}/api/races/${raceRunId}/export/pdf${gender ? `?gender=${gender}` : ''}`,
    importCheckpoint: (raceRunId, formData, label) =>
      request('POST', `/races/${raceRunId}/checkpoint-imports?label=${encodeURIComponent(label)}`, formData, true),
  },

  // Manual passes of an every-pass checkpoint: the whole body, { data, online }
  checkpointPasses: {
    list: (raceRunId) => send('GET', `/races/${raceRunId}/checkpoint-passes`),
  },

  // Relay in any order: a team's laps and the operator's corrections
  teamLaps: {
    list: (raceRunId) => request('GET', `/races/${raceRunId}/team-laps`),
    create: (raceRunId, body) => request('POST', `/races/${raceRunId}/team-laps`, body),
    update: (id, body) => request('PATCH', `/team-laps/${id}`, body),
  },

  // Relay baton tags: which tag each team hands over
  teamBatons: {
    list: (eventId) => request('GET', `/events/${eventId}/team-batons`),
    put: (eventId, teamId, epc) => request('PUT', `/events/${eventId}/team-batons/${teamId}`, { epc }),
  },

  // Event Documents
  documents: {
    list: (eventId) => request('GET', `/events/${eventId}/documents`),
    create: (eventId, body) => request('POST', `/events/${eventId}/documents`, body),
    update: (id, body) => request('PATCH', `/documents/${id}`, body),
    delete: (id) => request('DELETE', `/documents/${id}`),
  },

  // SMS
  sms: {
    sendToParticipants: (eventId, participantIds) =>
      request('POST', `/events/${eventId}/sms/checkin`, { participantIds }),
    sendToAll: (eventId) =>
      request('POST', `/events/${eventId}/sms/checkin-all`),
  },

  // Event Secrets
  secrets: {
    getCheckinPin: (eventId) => request('GET', `/events/${eventId}/secrets/checkin-pin`),
    generateCheckinPin: (eventId) => request('POST', `/events/${eventId}/secrets/checkin-pin`),
    getCheckpointPin: (eventId) => request('GET', `/events/${eventId}/secrets/checkpoint-pin`),
    generateCheckpointPin: (eventId) => request('POST', `/events/${eventId}/secrets/checkpoint-pin`),
  },

  // Checkin Sync
  checkinSync: {
    pullNow: (eventId) => request('POST', `/events/${eventId}/sync/checkins`),
  },
}
