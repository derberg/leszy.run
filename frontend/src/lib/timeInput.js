// Clock times typed by hand. The time picker of iOS has no seconds, so the phone and tablet
// layout types them on the digit keypad and gets the colons added (components/ui/time-field.jsx).

/** „93015” → „93:01:5”, „101502” → „10:15:02”. */
export const withColons = (text) => (String(text).replace(/\D/g, '').slice(0, 6).match(/\d{1,2}/g) ?? []).join(':')

/** [h, m, s] of a full HH:MM:SS or HH:MM (the hour also with one digit), or null. */
export function clockParts(text) {
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(String(text ?? '').trim())
  if (!m) return null
  const parts = [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)]
  return parts[0] < 24 && parts[1] < 60 && parts[2] < 60 ? parts : null
}

/**
 * The finish an operator typed, on the day of the runner's start. The field holds whole
 * seconds: an unchanged second keeps the stored milliseconds, which order a chip tie.
 * @returns {string} ISO time
 */
export function finishFromClock(text, { startTime, finishTime }) {
  const [h, m, s] = text.split(':').map(Number)
  const d = new Date(startTime || Date.now())
  const prev = finishTime ? new Date(finishTime) : null
  const sameSecond = prev && prev.getHours() === h && prev.getMinutes() === m && prev.getSeconds() === (s || 0)
  d.setHours(h, m, s || 0, sameSecond ? prev.getMilliseconds() : 0)
  return d.toISOString()
}

/** HH:MM:SS of a stored time, as the finish field shows it. */
export const clockText = (iso) => new Date(iso).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })

/** Time since `iso` as H:MM:SS. A phone clock behind the host's never shows a minus. */
export function elapsedText(iso, now = Date.now()) {
  const total = Math.max(0, Math.floor((now - Date.parse(iso)) / 1000))
  const pad = (n) => String(n).padStart(2, '0')
  return `${Math.floor(total / 3600)}:${pad(Math.floor(total / 60) % 60)}:${pad(total % 60)}`
}
