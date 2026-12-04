import { useState, useEffect, useLayoutEffect, useRef, useCallback } from 'react'
import { api } from '../../lib/api.js'
import { useWsEvent } from '../../lib/ws.js'
import { Button } from '../ui/button.jsx'
import { Wifi, Signal, Check, AlertTriangle } from 'lucide-react'
import { tagMatch } from '../../lib/rfidAssign.js'

const RECENT_TTL = 5000
const MAX_TAGS = 8
const DOMINANT_RSSI_GAP = 800  // cdBm gap to consider a tag "dominant" (8 dBm)

// `takenEpcs`: upper-cased tags already held in the event (takenTags in lib/batons.js). They are
// hidden from the list and never auto-locked, so only free chips near the antenna show.
// `currentEpc`: the tag the runner (or baton) holds now; the dialog says whether the chip at the
// antenna is that one. `holders`: upper-cased tag → who holds it, to name the owner of a held chip.
// `onAssignNext` + `nextLabel`: „Zapisz i dalej” saves and the parent opens the dialog for the
// next runner; with the runner's own chip („Dalej”) or no chip („Pomiń”) it only moves on.
export default function RfidAssignDialog({ participant, label, takenEpcs, currentEpc = null, holders, onAssign, onAssignNext, nextLabel, onClose }) {
  const [tags, setTags] = useState(new Map())
  const [selected, setSelected] = useState(null)
  const [error, setError] = useState(null)
  const tagsRef = useRef(tags)
  tagsRef.current = tags
  const [lockedEpc, setLockedEpc] = useState(null)

  // Moving to the next runner keeps the scan running and starts the list afresh. A layout
  // effect, so no frame shows the next runner with the previous chip still selected.
  const targetKey = participant?.id ?? label
  const firstTarget = useRef(targetKey)
  useLayoutEffect(() => {
    if (firstTarget.current === targetKey) return
    firstTarget.current = targetKey
    const fresh = new Map()
    tagsRef.current = fresh
    setTags(fresh)
    setLockedEpc(null)
    setSelected(null)
    setError(null)
  }, [targetKey])

  useEffect(() => {
    api.participants.startScan()
    return () => { api.participants.stopScan() }
  }, [])

  // Buffer WS events into ref, flush to state on interval to avoid render storm
  useWsEvent('rfid:scan', useCallback(({ epc, rssi, antennaPort }) => {
    const cur = tagsRef.current
    const existing = cur.get(epc)
    cur.set(epc, {
      peakRssi: existing ? Math.max(existing.peakRssi, rssi) : rssi,
      lastRssi: rssi,
      lastSeen: Date.now(),
      antennaPort,
      count: (existing?.count || 0) + 1,
    })
  }, []))

  useEffect(() => {
    const iv = setInterval(() => setTags(new Map(tagsRef.current)), 500)
    return () => clearInterval(iv)
  }, [])

  const isTaken = (epc) => !!takenEpcs?.has(epc.trim().toUpperCase())
  const allTags = [...tags.entries()]
    .map(([epc, data]) => ({ epc, ...data, isRecent: Date.now() - data.lastSeen < RECENT_TTL }))
    .sort((a, b) => b.peakRssi - a.peakRssi)
  const hiddenCount = allTags.filter(t => isTaken(t.epc)).length
  const sortedTags = allTags.filter(t => !isTaken(t.epc)).slice(0, MAX_TAGS)

  // The top recent tag is "dominant" if it's significantly stronger than the rest. Judged over
  // every tag, held ones included: a held chip at the antenna must not make a free chip lying
  // on the desk look dominant and get locked in its place.
  const recentTags = allTags.filter(t => t.isRecent)
  const strongestEpc = recentTags.length >= 1
    && (recentTags.length === 1 || recentTags[0].lastRssi - recentTags[1].lastRssi > DOMINANT_RSSI_GAP)
    ? recentTags[0].epc
    : null
  const heldAtAntenna = strongestEpc && isTaken(strongestEpc) ? strongestEpc : null
  const dominantEpc = strongestEpc && !heldAtAntenna ? strongestEpc : null
  const match = tagMatch(currentEpc, selected)
  const [busy, setBusy] = useState(false)

  // Auto-lock when a dominant tag is detected
  useEffect(() => {
    if (dominantEpc && !lockedEpc) {
      setLockedEpc(dominantEpc)
      setSelected(dominantEpc)
    }
  }, [dominantEpc, lockedEpc])

  // A tag that became held while the dialog was open (a sync pull, another tab) is dropped.
  const lockedTaken = !!lockedEpc && isTaken(lockedEpc)
  const selectedTaken = !!selected && isTaken(selected)
  useEffect(() => {
    if (lockedTaken) setLockedEpc(null)
    if (selectedTaken) setSelected(null)
  }, [lockedTaken, selectedTaken])

  const handleAssign = async (epc) => {
    setError(null)
    setBusy(true)
    try {
      await onAssign(epc)
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  const handleAssignNext = async (epc) => {
    setError(null)
    setBusy(true)
    try {
      await onAssignNext(!epc || tagMatch(currentEpc, epc) === 'same' ? null : epc)
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  const rssiBar = (rssi) => {
    const pct = Math.max(0, Math.min(100, ((rssi + 8000) / 5000) * 100))
    return pct
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
      <div className="bg-apex-surface border border-apex-border-mid w-full max-w-md shadow-xl">
        <div className="border-b border-apex-border px-5 py-4">
          <h2 className="font-display text-2xl uppercase tracking-wider">Przypisz RFID</h2>
          <p className="text-sm text-apex-muted mt-0.5">
            {label ?? `#${participant.bibNumber} ${participant.firstName} ${participant.lastName}`}
          </p>
          <p className="text-xs text-apex-muted mt-1">
            Obecny chip: {currentEpc ? <span className="font-mono text-apex-text">{currentEpc}</span> : 'brak'}
          </p>
        </div>

        <div className="px-5 py-4">
          <div className="flex items-center gap-2 text-sm text-apex-muted mb-3">
            <Wifi size={14} className="animate-pulse text-apex-yellow" />
            Przytrzymaj chip przy antenie — najsilniejszy sygnał pojawi się na górze
          </div>

          {heldAtAntenna && (
            <div className="border border-apex-red/60 bg-apex-red/10 px-3 py-2 mb-2 text-sm">
              Ten chip jest już przypisany: <span className="font-mono">{heldAtAntenna}</span>
              {holders?.get(heldAtAntenna.trim().toUpperCase()) && <> — {holders.get(heldAtAntenna.trim().toUpperCase())}</>}
            </div>
          )}

          {match === 'same' && (
            <div className="flex items-center gap-2 border border-green-700 bg-green-950/30 px-3 py-2 mb-2 text-sm">
              <Check size={14} className="text-green-400 shrink-0" /> Zgadza się z obecnym chipem
            </div>
          )}
          {match === 'different' && (
            <div className="flex items-center gap-2 border border-apex-yellow/60 bg-apex-yellow/10 px-3 py-2 mb-2 text-sm">
              <AlertTriangle size={14} className="text-apex-yellow shrink-0" /> Inny niż obecny chip — zapis go zastąpi
            </div>
          )}

          {hiddenCount > 0 && (
            <div className="text-xs text-apex-muted mb-2">Ukryte przypisane chipy: {hiddenCount}</div>
          )}

          {sortedTags.length === 0 && (
            <div className="py-6 text-center text-apex-muted text-sm border border-dashed border-apex-border-mid">
              Oczekiwanie na odczyty chipa...
            </div>
          )}

          {/* Locked tag — shown prominently */}
          {lockedEpc && (() => {
            const tag = sortedTags.find(t => t.epc === lockedEpc)
            if (!tag) return null
            return (
              <div className="border-2 border-apex-yellow bg-apex-yellow/10 px-4 py-3 space-y-2">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Signal size={14} className="text-apex-yellow" />
                    <span className="text-[10px] font-bold uppercase tracking-widest text-apex-yellow">Wykryty chip</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => { setLockedEpc(null); setSelected(null) }}
                    className="text-[10px] uppercase tracking-widest text-apex-muted hover:text-apex-text transition-colors"
                  >
                    Zmień
                  </button>
                </div>
                <div className="font-mono text-sm">{tag.epc}</div>
                <div className="flex items-center gap-2">
                  <div className="flex-1 h-1.5 bg-apex-surface-3 overflow-hidden">
                    <div
                      className="h-full transition-all duration-500 bg-apex-yellow"
                      style={{ width: `${tag.isRecent ? rssiBar(tag.lastRssi) : 0}%` }}
                    />
                  </div>
                  <span className="text-xs text-apex-muted font-mono">{tag.isRecent ? `${tag.lastRssi} cdBm` : '—'}</span>
                  <span className="text-xs text-apex-muted">×{tag.count}</span>
                </div>
              </div>
            )
          })()}

          {/* Other tags — only when not locked */}
          {!lockedEpc && (
            <>
              <div className="space-y-1.5">
                {sortedTags.map(tag => (
                  <button
                    key={tag.epc}
                    onClick={() => setSelected(selected === tag.epc ? null : tag.epc)}
                    className={`w-full flex items-center gap-3 px-3 py-2 border text-left transition-colors ${
                      selected === tag.epc
                        ? 'border-apex-yellow bg-apex-yellow/10'
                        : tag.isRecent
                        ? 'border-apex-border-mid hover:border-apex-yellow hover:bg-apex-surface-2'
                        : 'border-apex-border opacity-40 hover:opacity-70 hover:bg-apex-surface-2'
                    }`}
                  >
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 mb-1">
                        <Signal size={13} className={tag.isRecent ? 'text-apex-muted' : 'text-apex-muted/50'} />
                        <span className="font-mono text-sm">{tag.epc}</span>
                      </div>
                      <div className="flex items-center gap-2 pl-5">
                        <div className="flex-1 h-1.5 bg-apex-surface-3 overflow-hidden">
                          <div
                            className={`h-full transition-all duration-500 ${tag.isRecent ? 'bg-apex-muted' : 'bg-apex-muted/30'}`}
                            style={{ width: `${tag.isRecent ? rssiBar(tag.lastRssi) : 0}%` }}
                          />
                        </div>
                        <span className="text-xs text-apex-muted font-mono shrink-0">{tag.isRecent ? `${tag.lastRssi} cdBm` : '—'}</span>
                        <span className="text-xs text-apex-muted shrink-0">×{tag.count}</span>
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            </>
          )}

          {error && (
            <p className="mt-3 text-xs text-terrain-burgundy border border-red-200 bg-red-50 px-3 py-2">{error}</p>
          )}
        </div>

        <div className="flex flex-wrap justify-end gap-2 border-t border-apex-border px-5 py-4">
          <Button variant="outline" className="whitespace-nowrap" disabled={busy} onClick={onClose}>Anuluj</Button>
          <Button
            variant={onAssignNext ? 'outline' : undefined}
            className="whitespace-nowrap"
            disabled={!selected || busy || match === 'same'}
            onClick={() => handleAssign(selected)}
          >
            Przypisz „{selected?.slice(0, 10)}{selected?.length > 10 ? '…' : ''}"
          </Button>
          {onAssignNext && (
            <Button className="whitespace-nowrap" disabled={busy} onClick={() => handleAssignNext(selected)}>
              {busy ? 'Zapisywanie…' : !selected ? 'Pomiń' : match === 'same' ? 'Dalej' : 'Zapisz i dalej'}{!busy && nextLabel ? ` → ${nextLabel}` : ''}
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}
