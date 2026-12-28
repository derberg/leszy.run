import { useState, useEffect, useRef, useCallback } from 'react'
import { useEvent } from '../hooks/useEvent.js'
import useOpensAtTop from '../hooks/useOpensAtTop.js'
import { supabase } from '../lib/supabase.js'
import { participantIdFromQr, isRepeatScan } from '../lib/qrScan.js'
import { getQrDetector } from '../lib/qrDetector.js'

const PIN_KEY = 'leszyrun_checkin_pin'

export default function AdminCheckin() {
  const { event, loading: eventLoading, error: eventError } = useEvent()
  const preselectedParticipantId = new URLSearchParams(window.location.search).get('p')
  const [pin, setPin] = useState(() => localStorage.getItem(PIN_KEY) || '')
  const [pinVerified, setPinVerified] = useState(false)
  const [pinError, setPinError] = useState(null)
  const [pinInput, setPinInput] = useState('')
  const [verifying, setVerifying] = useState(false)

  // Check stored pin on load
  useEffect(() => {
    if (!event || !pin) return
    supabase.rpc('check_checkin_pin', { p_event_id: event.id, p_pin: pin })
      .then(({ data, error }) => {
        // Only a definite "wrong PIN" forgets it. An error (a lockout someone
        // else caused, no signal) keeps the tablet's PIN for the next try.
        if (!error && data === true) setPinVerified(true)
        else if (!error && data === false) { localStorage.removeItem(PIN_KEY); setPin('') }
      })
  }, [event, pin])

  const handlePinSubmit = async (e) => {
    e.preventDefault()
    if (!event || !pinInput.trim()) return
    setVerifying(true)
    setPinError(null)

    const { data, error } = await supabase.rpc('verify_checkin_pin', { p_event_id: event.id, p_pin: pinInput.trim() })
    if (error || data !== true) {
      const msg = JSON.stringify(error || '')
      setPinError(msg.includes('Too many') ? 'Zbyt wiele prób. Spróbuj ponownie za 15 minut.' : 'Nieprawidłowy PIN.')
      setVerifying(false)
      return
    }

    localStorage.setItem(PIN_KEY, pinInput.trim())
    setPin(pinInput.trim())
    setPinVerified(true)
    setVerifying(false)
  }

  if (eventLoading) return <div className="flex items-center justify-center min-h-screen text-apex-muted">Ładowanie...</div>
  if (eventError) return <div className="flex items-center justify-center min-h-screen text-apex-red">{eventError}</div>

  if (pinVerified) {
    return <AdminPanel event={event} pin={pin} preselectedParticipantId={preselectedParticipantId} />
  }

  if (!pinVerified) {
    return (
      <div className="min-h-screen bg-apex-bg text-apex-text-bright flex items-center justify-center">
        <form onSubmit={handlePinSubmit} className="max-w-sm w-full px-6">
          <div className="text-center mb-8">
            <div className="font-display text-3xl uppercase tracking-widest mb-2">Odprawa</div>
            <div className="text-apex-muted text-sm">{event.name}</div>
          </div>
          <div className="mb-4">
            <label className="text-xs text-apex-muted uppercase tracking-wider block mb-2">PIN</label>
            <input
              type="password"
              inputMode="numeric"
              maxLength={12}
              value={pinInput}
              onChange={(e) => setPinInput(e.target.value)}
              className="w-full bg-apex-surface border border-apex-border px-4 py-3 text-center text-2xl font-mono tracking-[0.5em] text-apex-text-bright focus:outline-none focus:border-apex-yellow"
              autoFocus
            />
          </div>
          {pinError && <div className="text-apex-red text-sm text-center mb-4">{pinError}</div>}
          <button
            type="submit"
            disabled={verifying || pinInput.length < 4}
            className={`w-full py-3 font-bold uppercase tracking-wider transition-colors ${
              pinInput.length >= 4 && !verifying
                ? 'bg-apex-yellow text-apex-ink hover:bg-apex-yellow-bright'
                : 'bg-apex-surface-2 text-apex-muted cursor-not-allowed'
            }`}
          >
            {verifying ? 'Sprawdzanie...' : 'Zaloguj'}
          </button>
        </form>
      </div>
    )
  }

}

function AdminPanel({ event, pin, preselectedParticipantId }) {
  const [mode, setMode] = useState('search') // 'scan' | 'search'
  const [selectedParticipant, setSelectedParticipant] = useState(null)
  // A participant's card and the panel replace each other: each opens at its top.
  useOpensAtTop(selectedParticipant?.id ?? 'panel')
  const [flash, setFlash] = useState(null) // { type: 'success' | 'error', message }

  // Load preselected participant from QR link
  useEffect(() => {
    if (!preselectedParticipantId || selectedParticipant) return
    supabase
      .rpc('get_participant_admin', { p_event_id: event.id, p_pin: pin, p_participant_id: preselectedParticipantId })
      .then(async ({ data, error }) => {
        if (error || !data) return
        const { data: cats } = await supabase.from('categories').select('id, name').eq('event_id', event.id)
        const category = (cats || []).find(c => c.id === data.category_id)
        setSelectedParticipant({ ...data, categoryName: category?.name })
      })
  }, [preselectedParticipantId])

  const handleParticipantFound = (participant) => {
    setSelectedParticipant(participant)
  }

  const handleCheckinComplete = (message) => {
    setSelectedParticipant(null)
    setFlash({ type: 'success', message })
    setTimeout(() => setFlash(null), 3000)
  }

  const handleError = (message) => {
    setFlash({ type: 'error', message })
    setTimeout(() => setFlash(null), 3000)
  }

  // The panel stays mounted under the participant card, only hidden, so the
  // scanner's camera keeps running between participants.
  return (
    <>
    {selectedParticipant && (
      <ParticipantCheckin
        event={event}
        participant={selectedParticipant}
        pin={pin}
        onComplete={handleCheckinComplete}
        onBack={() => setSelectedParticipant(null)}
      />
    )}
    <div className={selectedParticipant ? 'hidden' : 'min-h-screen bg-apex-bg text-apex-text-bright'}>
      <div className="max-w-lg mx-auto px-6 py-8">
        <div className="text-center mb-6">
          <div className="font-display text-3xl uppercase tracking-widest mb-1">Odprawa</div>
          <div className="text-apex-muted text-sm">{event.name}</div>
        </div>

        {/* Flash */}
        {flash && (
          <div className={`border p-3 text-center text-sm mb-6 ${
            flash.type === 'success'
              ? 'border-green-700 bg-green-900/30 text-apex-text-bright'
              : 'border-apex-red bg-apex-red-dim/30 text-apex-red'
          }`}>
            {flash.message}
          </div>
        )}

        {/* Mode toggle */}
        <div className="flex border border-apex-border mb-6">
          <button
            onClick={() => setMode('scan')}
            className={`flex-1 py-3 text-xs font-bold uppercase tracking-wider transition-colors ${
              mode === 'scan' ? 'bg-apex-yellow-bright text-apex-ink' : 'text-apex-muted hover:text-apex-text'
            }`}
          >
            Skanuj QR
          </button>
          <button
            onClick={() => setMode('search')}
            className={`flex-1 py-3 text-xs font-bold uppercase tracking-wider transition-colors border-l border-apex-border ${
              mode === 'search' ? 'bg-apex-yellow-bright text-apex-ink' : 'text-apex-muted hover:text-apex-text'
            }`}
          >
            Szukaj
          </button>
        </div>

        {mode === 'scan' && (
          <QrScanner event={event} pin={pin} active={!selectedParticipant} onFound={handleParticipantFound} onError={handleError} />
        )}
        {mode === 'search' && (
          <ManualSearch event={event} pin={pin} onFound={handleParticipantFound} />
        )}
      </div>
    </div>
    </>
  )
}

// How often a frame is handed to the decoder. The next one is scheduled only
// after the previous decode returns, so a slow phone never queues frames up.
const SCAN_INTERVAL_MS = 100

const CAMERA = {
  audio: false,
  video: {
    facingMode: { ideal: 'environment' },
    width: { ideal: 1920 },
    height: { ideal: 1080 },
  },
}

function scanFeedback(ok, audioRef) {
  try { navigator.vibrate?.(ok ? 80 : [60, 60, 60]) } catch {}
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext
    if (!Ctx) return
    const ctx = audioRef.current || (audioRef.current = new Ctx())
    ctx.resume?.()
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.frequency.value = ok ? 1200 : 300
    gain.gain.value = 0.15
    osc.connect(gain).connect(ctx.destination)
    osc.start()
    osc.stop(ctx.currentTime + (ok ? 0.12 : 0.3))
  } catch {}
}

// The camera stays on while a participant's card is open (`active` false), so
// the next person is scanned the moment the volunteer comes back, without a
// new camera start or permission prompt.
function QrScanner({ event, pin, active, onFound, onError }) {
  const videoRef = useRef(null)
  const trackRef = useRef(null)
  const audioRef = useRef(null)
  const activeRef = useRef(active)
  const handlersRef = useRef({ onFound, onError })
  const [status, setStatus] = useState('starting') // 'starting' | 'running' | 'failed'
  const [failure, setFailure] = useState(null)
  const [torch, setTorch] = useState({ available: false, on: false })

  useEffect(() => {
    handlersRef.current = { onFound, onError }
  }, [onFound, onError])

  useEffect(() => {
    activeRef.current = active
    if (active) videoRef.current?.play().catch(() => {})
  }, [active])

  useEffect(() => {
    let stopped = false
    let stream = null
    let timer = null
    let last = null
    let categories = null

    const fail = (message) => {
      if (stopped) return
      setFailure(message)
      setStatus('failed')
    }

    const loadCategories = async () => {
      if (categories) return categories
      const { data, error } = await supabase.from('categories').select('id, name').eq('event_id', event.id)
      if (error) throw error
      categories = data || []
      return categories
    }

    const handle = async (text) => {
      const now = Date.now()
      if (isRepeatScan(last, text, now)) return
      last = { text, at: now }

      const participantId = participantIdFromQr(text)
      if (!participantId) {
        scanFeedback(false, audioRef)
        handlersRef.current.onError('To nie jest kod QR uczestnika.')
        return
      }

      let pData, cats
      try {
        const [res, loaded] = await Promise.all([
          supabase.rpc('get_participant_admin', { p_event_id: event.id, p_pin: pin, p_participant_id: participantId }),
          loadCategories(),
        ])
        if (res.error) throw res.error
        pData = res.data
        cats = loaded
      } catch {
        if (stopped) return
        last = null
        scanFeedback(false, audioRef)
        handlersRef.current.onError('Błąd połączenia. Zeskanuj kod jeszcze raz.')
        return
      }
      if (stopped) return

      if (!pData) {
        scanFeedback(false, audioRef)
        handlersRef.current.onError('Nie rozpoznano kodu QR.')
        return
      }
      const category = cats.find(c => c.id === pData.category_id)
      if (!category) {
        scanFeedback(false, audioRef)
        handlersRef.current.onError('Uczestnik nie należy do tego wydarzenia.')
        return
      }
      scanFeedback(true, audioRef)
      handlersRef.current.onFound({ ...pData, categoryName: category.name })
    }

    const loop = async (detector) => {
      if (stopped) return
      const video = videoRef.current
      if (activeRef.current && video && video.readyState >= 2) {
        try {
          const codes = await detector.detect(video)
          if (codes.length > 0) await handle(codes[0].rawValue)
        } catch {}
      }
      if (!stopped) timer = setTimeout(() => loop(detector), SCAN_INTERVAL_MS)
    }

    const start = async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        fail('Ta przeglądarka nie daje dostępu do kamery. Użyj zakładki Szukaj.')
        return
      }
      let detector
      try {
        detector = await getQrDetector()
      } catch {
        fail('Nie udało się uruchomić skanera. Odśwież stronę albo użyj zakładki Szukaj.')
        return
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia(CAMERA)
      } catch {
        fail('Nie udało się uruchomić kamery. Sprawdź, czy przeglądarka ma do niej dostęp.')
        return
      }
      if (stopped) {
        stream.getTracks().forEach(t => t.stop())
        return
      }

      const track = stream.getVideoTracks()[0]
      trackRef.current = track
      const caps = track?.getCapabilities?.() || {}
      if (caps.focusMode?.includes('continuous')) {
        track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {})
      }
      setTorch({ available: !!caps.torch, on: false })

      const video = videoRef.current
      video.srcObject = stream
      await video.play().catch(() => {})
      if (stopped) return
      setStatus('running')
      loop(detector)
    }

    start()

    return () => {
      stopped = true
      clearTimeout(timer)
      stream?.getTracks().forEach(t => t.stop())
      trackRef.current = null
    }
  }, [event.id, pin])

  const toggleTorch = () => {
    const track = trackRef.current
    if (!track) return
    const on = !torch.on
    track.applyConstraints({ advanced: [{ torch: on }] })
      .then(() => setTorch(t => ({ ...t, on })))
      .catch(() => {})
  }

  return (
    <div>
      <div className="relative bg-black aspect-[4/3] overflow-hidden mb-4">
        <video ref={videoRef} className="w-full h-full object-cover" playsInline muted autoPlay />
        {status === 'running' && (
          <div className="absolute left-1/2 top-1/2 w-3/5 aspect-square -translate-x-1/2 -translate-y-1/2 border-2 border-apex-yellow pointer-events-none" />
        )}
        {status === 'starting' && (
          <div className="absolute inset-0 flex items-center justify-center text-apex-muted text-sm">Uruchamianie kamery...</div>
        )}
        {status === 'failed' && (
          <div className="absolute inset-0 flex items-center justify-center text-apex-red text-sm text-center px-6">{failure}</div>
        )}
      </div>
      {torch.available && (
        <button
          type="button"
          onClick={toggleTorch}
          className={`w-full mb-4 py-2 text-xs font-bold uppercase tracking-wider border rounded-none transition-colors ${
            torch.on ? 'border-apex-yellow bg-apex-yellow-bright text-apex-ink' : 'border-apex-border text-apex-muted hover:text-apex-text'
          }`}
        >
          {torch.on ? 'Wyłącz latarkę' : 'Włącz latarkę'}
        </button>
      )}
      <div className="text-apex-muted text-xs text-center">Skieruj kamerę na kod QR uczestnika.</div>
    </div>
  )
}

function ManualSearch({ event, pin, onFound }) {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState([])
  const [searching, setSearching] = useState(false)

  const handleSearch = async () => {
    if (!query.trim()) return
    setSearching(true)

    // Get category names for display
    const { data: cats } = await supabase
      .from('categories')
      .select('id, name')
      .eq('event_id', event.id)

    const catMap = Object.fromEntries((cats || []).map(c => [c.id, c.name]))

    // Search via PIN-gated RPC (no direct table access to participant PII)
    const { data: d, error } = await supabase
      .rpc('search_participants_admin', { p_event_id: event.id, p_pin: pin, p_query: query.trim() })

    const data = error ? [] : (d || [])

    setResults(data.map(p => ({ ...p, categoryName: catMap[p.category_id] })))
    setSearching(false)
  }

  return (
    <div>
      <div className="flex gap-2 mb-4">
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && handleSearch()}
          placeholder="Numer startowy lub nazwisko"
          className="flex-1 bg-apex-surface border border-apex-border px-4 py-3 text-apex-text-bright focus:outline-none focus:border-apex-yellow"
          autoFocus
        />
        <button
          onClick={handleSearch}
          disabled={searching}
          className="px-6 py-3 bg-apex-yellow text-apex-ink font-bold uppercase tracking-wider hover:bg-apex-yellow-bright transition-colors"
        >
          Szukaj
        </button>
      </div>

      {results.length > 0 && (
        <div className="space-y-1">
          {results.map(p => (
            <button
              key={p.id}
              onClick={() => onFound(p)}
              className="w-full text-left border border-apex-border bg-apex-surface px-4 py-3 hover:bg-apex-surface-2 transition-colors"
            >
              <span className="font-mono text-apex-yellow mr-2">#{p.bib_number}</span>
              <span className="text-apex-text-bright">{p.first_name} {p.last_name}</span>
              {p.categoryName && <span className="text-apex-muted text-xs ml-2">{p.categoryName}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function ParticipantCheckin({ event, participant, pin, onComplete, onBack }) {
  const [documents, setDocuments] = useState([])
  const [checkinDocs, setCheckinDocs] = useState({}) // { docId: status }
  const [alreadyCheckedIn, setAlreadyCheckedIn] = useState(false)
  const [loading, setLoading] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [minorPaperConfirmed, setMinorPaperConfirmed] = useState(false)
  const [tshirtConfirmed, setTshirtConfirmed] = useState(false)
  // Shown by the button: the panel's own message is hidden under this card.
  const [error, setError] = useState(null)

  useEffect(() => {
    loadDocuments()
  }, [participant.id])

  const loadDocuments = async () => {
    // Check if already checked in
    const { data: existing } = await supabase
      .from('checkins')
      .select('id, checked_in_at')
      .eq('participant_id', participant.id)
      .limit(1)

    if (existing?.[0]?.checked_in_at) {
      setAlreadyCheckedIn(true)
      setLoading(false)
      return
    }

    // Fetch event documents
    const minor = isMinor(participant.birth_date, event.date)
    const { data: docs } = await supabase
      .from('event_documents')
      .select('id, name, url, type, required_for')
      .eq('event_id', event.id)

    const applicableDocs = (docs || []).filter(d => {
      if (d.required_for === 'all') return true
      if (d.required_for === 'minors' && minor) return true
      if (d.required_for === 'adults' && !minor) return true
      return false
    })

    setDocuments(applicableDocs)

    // Initialize doc statuses (skip info docs — they're non-interactive)
    const initial = {}
    for (const d of applicableDocs) {
      if (d.type === 'info') continue
      initial[d.id] = d.type === 'acknowledge' ? 'accepted' : 'pending'
    }
    setCheckinDocs(initial)
    setLoading(false)
  }

  function isMinor(birthDate, eventDate) {
    if (!birthDate) return false
    const birth = new Date(birthDate)
    const evDate = new Date(eventDate)
    const age = evDate.getFullYear() - birth.getFullYear()
    const monthDiff = evDate.getMonth() - birth.getMonth()
    if (monthDiff < 0 || (monthDiff === 0 && evDate.getDate() < birth.getDate())) return age - 1 < 18
    return age < 18
  }

  const handleConfirm = async () => {
    if (submitting) return
    setSubmitting(true)
    setError(null)

    const docPayload = Object.entries(checkinDocs).map(([docId, status]) => ({
      document_id: docId,
      status,
    }))

    const { data, error: rpcError } = await supabase.rpc('checkin_confirm', {
      p_participant_id: participant.id,
      p_pin: pin,
      p_documents: docPayload,
    })

    // A wrong PIN comes back as data.error, not as an RPC error, so the
    // attempt is recorded for the lockout. It used to read as a success.
    if (rpcError || data?.error) {
      setError(`Błąd: ${rpcError?.message ?? data.error}`)
      setSubmitting(false)
      return
    }

    onComplete(`${participant.first_name} ${participant.last_name} (#${participant.bib_number}) zameldowany!`)
  }

  if (loading) {
    return <div className="flex items-center justify-center min-h-screen text-apex-muted">Ładowanie...</div>
  }

  const minor = isMinor(participant.birth_date, event.date)

  return (
    <div className="min-h-screen bg-apex-bg text-apex-text-bright">
      <div className="max-w-lg mx-auto px-6 py-8">
        <button onClick={onBack} className="text-xs text-apex-muted uppercase tracking-wider hover:text-apex-text mb-6 inline-block">
          &larr; Powrot
        </button>

        {/* Participant info */}
        <div className="border border-apex-border bg-apex-surface p-6 mb-6 text-center">
          <div className="font-display text-2xl tracking-wider mb-1">{participant.first_name} {participant.last_name}</div>
          <div className="font-display text-6xl text-apex-yellow tracking-wider my-4">#{participant.bib_number}</div>
          {participant.categoryName && (
            <div className="text-apex-muted text-sm">{participant.categoryName}</div>
          )}
          {minor && (
            <div className="text-apex-cyan text-xs mt-2 uppercase tracking-wider">Niepełnoletni</div>
          )}
        </div>

        {/* Minor warning — must confirm paper received */}
        {minor && !alreadyCheckedIn && (
          <div className="border-2 border-apex-red bg-apex-red-dim/20 p-5 mb-6">
            <div className="font-display text-lg uppercase tracking-wider text-apex-red mb-2">Uczestnik niepełnoletni</div>
            <div className="text-apex-text-bright text-sm leading-relaxed mb-3">
              Uczestnik niepełnoletni <strong>musi dostarczyć podpisaną zgodę opiekuna prawnego w formie papierowej</strong>.
              Bez tego dokumentu uczestnik <strong>nie może zostać dopuszczony do startu</strong>.
            </div>
            <label className="flex items-center gap-3 cursor-pointer border border-apex-red/40 bg-apex-bg p-3">
              <input
                type="checkbox"
                checked={minorPaperConfirmed}
                onChange={(e) => setMinorPaperConfirmed(e.target.checked)}
                className="accent-apex-yellow w-5 h-5"
              />
              <span className="text-apex-text-bright text-sm font-bold">
                Potwierdzam odbiór podpisanej zgody opiekuna w formie papierowej
              </span>
            </label>
          </div>
        )}

        {/* T-shirt confirmation — shown inline in document checklist style */}

        {alreadyCheckedIn && (
          <div className="border border-green-700 bg-green-900/30 p-4 text-center text-apex-text-bright mb-6">
            Ten uczestnik jest juz zameldowany.
          </div>
        )}

        {!alreadyCheckedIn && (
          <>
            {/* Document checklist — skip 'provide' docs for minors (covered by the red warning above), skip 'info' docs (shown separately) */}
            {documents.filter(d => d.type !== 'info' && !(minor && d.type === 'provide')).length > 0 && (
              <div className="mb-6">
                <div className="text-xs text-apex-muted uppercase tracking-wider mb-3">Dokumenty</div>
                {documents.filter(d => d.type !== 'info' && !(minor && d.type === 'provide')).map(doc => (
                  <label key={doc.id} className="flex items-center gap-3 mb-3 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={checkinDocs[doc.id] === 'accepted' || checkinDocs[doc.id] === 'verified'}
                      onChange={(e) => {
                        setCheckinDocs(prev => ({
                          ...prev,
                          [doc.id]: e.target.checked
                            ? (doc.type === 'provide' ? 'verified' : 'accepted')
                            : 'pending',
                        }))
                      }}
                      className="accent-apex-yellow"
                    />
                    <div>
                      {doc.url ? (
                        <a href={doc.url} target="_blank" rel="noopener noreferrer" className="text-apex-cyan hover:underline text-sm">{doc.name}</a>
                      ) : (
                        <span className="text-apex-text-bright text-sm">{doc.name}</span>
                      )}
                      <span className={`ml-2 text-xs uppercase tracking-wider ${
                        doc.type === 'provide' ? 'text-apex-cyan' : 'text-apex-muted'
                      }`}>
                        {doc.type === 'provide' ? 'do dostarczenia' : 'akceptacja'}
                      </span>
                    </div>
                  </label>
                ))}
              </div>
            )}


            {participant?.tshirt_size && (
              <label className="flex items-center gap-3 mb-6 cursor-pointer">
                <input
                  type="checkbox"
                  checked={tshirtConfirmed}
                  onChange={e => setTshirtConfirmed(e.target.checked)}
                  className="accent-apex-yellow"
                />
                <div>
                  <span className="text-apex-text-bright text-sm">Potwierdzam wydanie koszulki</span>
                  <span className="ml-2 text-xs uppercase tracking-wider text-apex-yellow">{participant.tshirt_size}</span>
                </div>
              </label>
            )}

            {error && <div className="border border-apex-red bg-apex-red-dim/30 text-apex-red p-3 text-center text-sm mb-4" role="alert">{error}</div>}
            <button
              onClick={handleConfirm}
              disabled={submitting || (minor && !minorPaperConfirmed) || (participant?.tshirt_size && !tshirtConfirmed)}
              className={`w-full py-4 font-bold text-lg uppercase tracking-wider transition-colors ${
                !submitting && (!minor || minorPaperConfirmed) && (!participant?.tshirt_size || tshirtConfirmed)
                  ? 'bg-apex-yellow text-apex-ink hover:bg-apex-yellow-bright cursor-pointer'
                  : 'bg-apex-surface-2 text-apex-muted cursor-not-allowed'
              }`}
            >
              {submitting ? 'Meldowanie...' : 'Zamelduj'}
            </button>
            {minor && !minorPaperConfirmed && (
              <div className="text-apex-red text-xs text-center mt-2 uppercase tracking-wider">
                Potwierdź odbiór zgody opiekuna, aby zameldować
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}
