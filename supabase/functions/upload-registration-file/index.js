import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
// Same pin as upload-club-logo. It decodes PNG and JPEG (not WebP: the
// browser's resizePoster turns every poster into a JPEG first) and its
// encoders write pixels only, which is what strips EXIF.
import { Image } from 'https://deno.land/x/imagescript@1.2.15/mod.ts'
import { getCorsHeaders, guardRequest } from '../_shared/cors.js'
import { getSession } from '../_shared/session.js'
import { logOrganizerAction } from '../_shared/organizer.js'
import { loadOrganizerEvent } from '../_shared/registration/organizerEvent.js'
import { parseGpx, GpxError } from '../_shared/registration/gpx.js'

// POST upload-registration-file (owner or admin of the event's club)
//   poster, extra, message: { eventId, kind: 'poster' | 'extra' | 'message', dataUrl, fileName }  → 201 { data: { uploadId, url, meta } }
//                    (extra: the image of an extra on sale, Plan 7; message: an image inside an organizer's message)
//   regulamin, gpx:  { eventId, kind, fileName, action: 'start' }               → 200 { data: { pendingPath, signedUrl, token } }
//                    the browser PUTs the file to the PRIVATE registration-pending bucket, then
//                    { eventId, kind, pendingPath, action: 'finish' }           → 201 { data: { uploadId, url, meta } }
// A PDF or GPX is too big for a base64 JSON body through the /edge rewrite,
// hence the two steps. Only a validated file reaches the public
// registration-files bucket (<eventId>/<kind>/<uuid>.<ext>); finish deletes
// the pending object whatever the outcome.

const PENDING = 'registration-pending'
const FILES = 'registration-files'

const MB = 1024 * 1024
const POSTER_MAX_BYTES = 5 * MB
const POSTER_MIN_WIDTH = 1200
const POSTER_MAX_WIDTH = 1600
const POSTER_MAX_PIXELS = 40_000_000
const POSTER_MAX_HEIGHT = 6000
const POSTER_JPEG_QUALITY = 85
// An extra's image is shown small on the event page and the form: a product photo, not a poster.
const EXTRA_MIN_WIDTH = 400
const EXTRA_MAX_WIDTH = 1200
const REGULAMIN_MAX_BYTES = 10 * MB
const GPX_MAX_BYTES = 5 * MB

const INVALID = 'Nieprawidłowe dane.'
const POSTER_TYPE = 'Plakat musi być plikiem JPG lub PNG.'
const POSTER_TOO_BIG = 'Plakat może mieć najwyżej 5 MB.'
const POSTER_WIDTH = 'Plakat musi mieć co najmniej 1200 px szerokości.'
const POSTER_DIMENSIONS = 'Plakat ma zbyt duże wymiary.'
const SERVER_ERROR = 'Błąd serwera.'
const REGULAMIN_BAD = 'Regulamin musi być plikiem PDF do 10 MB.'
const GPX_TOO_BIG = 'Plik GPX może mieć najwyżej 5 MB.'

const DATA_URL_RE = /^data:image\/(png|jpe?g);base64,/

// The one-step images: decoded, scaled to maxWidth at most, re-encoded as JPEG (which drops EXIF).
const IMAGES = {
  poster: {
    minWidth: POSTER_MIN_WIDTH, maxWidth: POSTER_MAX_WIDTH,
    type: POSTER_TYPE, tooBig: POSTER_TOO_BIG, width: POSTER_WIDTH, dimensions: POSTER_DIMENSIONS,
  },
  extra: {
    minWidth: EXTRA_MIN_WIDTH, maxWidth: EXTRA_MAX_WIDTH,
    type: 'Zdjęcie dodatku musi być plikiem JPG lub PNG.',
    tooBig: 'Zdjęcie dodatku może mieć najwyżej 5 MB.',
    width: `Zdjęcie dodatku musi mieć co najmniej ${EXTRA_MIN_WIDTH} px szerokości.`,
    dimensions: 'Zdjęcie dodatku ma zbyt duże wymiary.',
  },
  // An image inside an e-mail to runners: small minimum, 1200 px is plenty for a mail client.
  message: {
    minWidth: 100, maxWidth: 1200,
    type: 'Obraz musi być plikiem JPG lub PNG.',
    tooBig: 'Obraz może mieć najwyżej 5 MB.',
    width: 'Obraz musi mieć co najmniej 100 px szerokości.',
    dimensions: 'Obraz ma zbyt duże wymiary.',
  },
}
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d] // %PDF-

// What a regulamin or GPX must pass at finish. `tooBig` doubles as the answer
// for a pending object that is missing: for an honest client that only
// happens when Storage refused the PUT over the bucket's size limit.
const TWO_STEP = {
  regulamin: { maxBytes: REGULAMIN_MAX_BYTES, tooBig: REGULAMIN_BAD, ext: 'pdf', contentType: 'application/pdf' },
  // Never an XML type: a browser renders application/gpx+xml (any +xml) as a
  // document and runs an XHTML-namespaced <script> in it, which parseGpx does
  // not refuse. Served as octet-stream, the public file is only ever downloaded.
  gpx: { maxBytes: GPX_MAX_BYTES, tooBig: GPX_TOO_BIG, ext: 'gpx', contentType: 'application/octet-stream' },
}

class Rejected extends Error {}

function json(body, status, req) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...getCorsHeaders(req), 'Content-Type': 'application/json' },
  })
}

/**
 * Width and height from the PNG IHDR or the JPEG SOFn header, read without
 * decoding, so a small file declaring a huge canvas is refused before
 * imagescript allocates it. null when neither header is found.
 */
function imageHeaderSize(b) {
  if (b.length >= 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
    const u32 = (o) => ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3]
    return { width: u32(16), height: u32(20) }
  }
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    let o = 2
    while (o + 9 < b.length) {
      if (b[o] !== 0xff) return null
      const marker = b[o + 1]
      if (marker === 0xff) { o += 1; continue } // fill byte
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { o += 2; continue }
      const len = (b[o + 2] << 8) + b[o + 3]
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { height: (b[o + 5] << 8) + b[o + 6], width: (b[o + 7] << 8) + b[o + 8] }
      }
      if (len < 2) return null
      o += 2 + len
    }
  }
  return null
}

const cleanFileName = (v) => (typeof v === 'string' ? v.trim().slice(0, 200) : '') || null

async function image(dataUrl, rule) {
  const match = typeof dataUrl === 'string' ? dataUrl.match(DATA_URL_RE) : null
  if (!match) throw new Rejected(rule.type)
  const base64 = dataUrl.slice(match[0].length)
  // Checked before decoding so an oversized body never becomes a buffer.
  if (base64.length > Math.ceil(POSTER_MAX_BYTES / 3) * 4) throw new Rejected(rule.tooBig)
  let raw
  try {
    raw = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
  } catch {
    throw new Rejected(rule.type)
  }
  const declared = imageHeaderSize(raw)
  if (!declared) throw new Rejected(rule.type)
  if (declared.height > POSTER_MAX_HEIGHT || declared.width * declared.height > POSTER_MAX_PIXELS) {
    throw new Rejected(rule.dimensions)
  }
  let img
  try {
    img = await Image.decode(raw)
  } catch {
    throw new Rejected(rule.type)
  }
  if (img.width < rule.minWidth) throw new Rejected(rule.width)
  // resizePoster already caps a poster's width; a client that skipped it is scaled here.
  if (img.width > rule.maxWidth) {
    img = img.resize(rule.maxWidth, Math.round((img.height * rule.maxWidth) / img.width))
  }
  const bytes = await img.encodeJPEG(POSTER_JPEG_QUALITY)
  return { bytes, ext: 'jpg', contentType: 'image/jpeg', meta: { width: img.width, height: img.height } }
}

function checkTwoStep(kind, bytes) {
  const rule = TWO_STEP[kind]
  if (bytes.length > rule.maxBytes) throw new Rejected(rule.tooBig)
  if (kind === 'regulamin') {
    if (!PDF_MAGIC.every((b, i) => bytes[i] === b)) throw new Rejected(REGULAMIN_BAD)
    return { meta: { bytes: bytes.length } }
  }
  // Size is capped above before the regex-based parser sees the text.
  try {
    const { km, upM, downM, points, profile } = parseGpx(new TextDecoder().decode(bytes))
    return { meta: { km, upM, downM, points, profile } }
  } catch (err) {
    if (err instanceof GpxError) throw new Rejected(err.message)
    throw err
  }
}

/** Stores a validated file in the public bucket and records it; removes the object if the row fails. */
async function store(admin, { eventId, kind, bytes, ext, contentType, meta, userId }) {
  const path = `${eventId}/${kind}/${crypto.randomUUID()}.${ext}`
  const { error: upErr } = await admin.storage.from(FILES).upload(path, bytes, { contentType, upsert: false })
  if (upErr) throw upErr
  const { data, error } = await admin.from('registration_uploads')
    .insert({ event_id: eventId, kind, path, meta, uploaded_by: userId }).select('id').single()
  if (error) {
    await admin.storage.from(FILES).remove([path])
    throw error
  }
  const { data: pub } = admin.storage.from(FILES).getPublicUrl(path)
  return { uploadId: data.id, url: pub.publicUrl, meta }
}

/** true when the pending object is there; a failed listing counts as there (→ 500, not a misleading 400). */
async function pendingExists(admin, path) {
  const [dir, name] = path.split('/')
  const { data, error } = await admin.storage.from(PENDING).list(dir, { search: name, limit: 10 })
  if (error) return true
  return (data ?? []).some((o) => o.name === name)
}

Deno.serve(async (req) => {
  const guard = guardRequest(req)
  if (guard) return guard

  const admin = createClient(Deno.env.get('SUPABASE_URL'), Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'),
    { auth: { autoRefreshToken: false, persistSession: false } })
  const session = await getSession(req, admin)
  if (!session) return json({ error: 'Authorization required' }, 401, req)

  let body
  try { body = await req.json() } catch { return json({ error: 'Invalid JSON' }, 400, req) }
  const { kind, action, fileName, dataUrl, pendingPath } = body ?? {}

  let pendingToRemove = null
  try {
    const loaded = await loadOrganizerEvent(admin, body?.eventId, session, { write: true, req })
    if (loaded instanceof Response) return loaded
    const { settings } = loaded
    // Validated as a uuid above; one spelling for paths, the regex and the row.
    const eventId = body.eventId.toLowerCase()

    // The file is stored by now: a failed audit write must not turn that into a 500.
    const audit = async (target, payload) => {
      try {
        await logOrganizerAction(admin, req, {
          actorId: session.userId, clubId: settings.club_id, eventId, action: 'file_uploaded', target, payload,
        })
      } catch (err) {
        console.error('upload-registration-file: audit failed:', err?.message)
      }
    }

    if (Object.hasOwn(IMAGES, kind ?? '') && action === undefined) {
      const file = await image(dataUrl, IMAGES[kind])
      const meta = { ...file.meta, fileName: cleanFileName(fileName) }
      const data = await store(admin, { eventId, kind, ...file, meta, userId: session.userId })
      await audit(data.uploadId, { kind })
      return json({ data }, 201, req)
    }

    if (!Object.hasOwn(TWO_STEP, kind ?? '')) return json({ error: INVALID }, 400, req)

    if (action === 'start') {
      const path = `${eventId}/${crypto.randomUUID()}`
      const { data, error } = await admin.storage.from(PENDING).createSignedUploadUrl(path)
      if (error) throw error
      return json({ data: { pendingPath: data.path, signedUrl: data.signedUrl, token: data.token } }, 200, req)
    }

    if (action === 'finish') {
      // Only this event's own pending objects: never read or delete another event's.
      if (typeof pendingPath !== 'string' || !new RegExp(`^${eventId}/${UUID}$`).test(pendingPath)) {
        return json({ error: INVALID }, 400, req)
      }
      pendingToRemove = pendingPath
      const { data: blob, error: dlErr } = await admin.storage.from(PENDING).download(pendingPath)
      if (dlErr || !blob) {
        // The error's shape differs between storage-js versions, so ask
        // Storage whether the object exists rather than parsing the error.
        if (await pendingExists(admin, pendingPath)) {
          console.error('upload-registration-file: pending download failed:', dlErr?.message)
          return json({ error: SERVER_ERROR }, 500, req)
        }
        throw new Rejected(TWO_STEP[kind].tooBig)
      }
      if (blob.size > TWO_STEP[kind].maxBytes) throw new Rejected(TWO_STEP[kind].tooBig)
      const bytes = new Uint8Array(await blob.arrayBuffer())
      const { meta } = checkTwoStep(kind, bytes)
      const { ext, contentType } = TWO_STEP[kind]
      const data = await store(admin, { eventId, kind, bytes, ext, contentType, meta, userId: session.userId })
      await audit(data.uploadId, { kind })
      return json({ data }, 201, req)
    }

    return json({ error: INVALID }, 400, req)
  } catch (err) {
    if (err instanceof Rejected) return json({ error: err.message }, 400, req)
    console.error('upload-registration-file error:', err?.message, err?.code)
    return json({ error: 'Internal server error' }, 500, req)
  } finally {
    if (pendingToRemove) {
      const { error } = await admin.storage.from(PENDING).remove([pendingToRemove])
      if (error) console.error('upload-registration-file: pending cleanup failed:', error.message)
    }
  }
})
