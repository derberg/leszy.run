import { Image as ImageIcon } from 'lucide-react'
import { api } from '../../lib/api.js'
import { Badge } from '../ui/badge.jsx'
import { Button } from '../ui/button.jsx'

// The camera audit's two tables as cards (phone and tablet layout).

export function SightingResult({ s }) {
  const unreadable = s.bibNumber == null
  const unmatched = !unreadable && s.participantId == null
  return (
    <>
      {unreadable && (
        <Badge className="border-apex-border-mid text-apex-muted">Nieodczytany</Badge>
      )}
      {unmatched && (
        <Badge className="border-apex-red text-apex-red">Spoza rosteru</Badge>
      )}
      {s.suspect?.reason === 'neighbour' && (
        <Badge className="border-amber-500 text-amber-400">Może {s.suspect.bib}?</Badge>
      )}
      {s.suspect?.reason === 'dns' && (
        <Badge className="border-amber-500 text-amber-400">DNS</Badge>
      )}
      {!unreadable && !unmatched && !s.suspect && (
        <Badge className="border-green-700 text-green-400">OK</Badge>
      )}
    </>
  )
}

const LIST = 'divide-y divide-apex-border sm:grid sm:grid-cols-2 sm:gap-px sm:divide-y-0 sm:bg-apex-border'
const ITEM = 'flex min-w-0 items-center gap-3 bg-apex-surface px-3 py-2'
const Bib = ({ children }) => <span className="w-12 shrink-0 font-mono text-xl text-apex-text-bright">{children ?? '—'}</span>

export function SightingCards({ sightings, sessionId, clockTime, onOpenFrame }) {
  return (
    <ul className={LIST}>
      {sightings.map(s => (
        <li key={s.id} className={ITEM}>
          <Bib>{s.bibNumber}</Bib>
          <div className="min-w-0 flex-1 space-y-1">
            <div className="break-words text-base text-apex-text-bright">{s.lastName ? `${s.firstName ?? ''} ${s.lastName}`.trim() : '—'}</div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-sm text-apex-text">
              <span>{clockTime(s.sightedAt)}</span>
              {s.bibNumber != null && <span>pewność {Number(s.confidence).toFixed(2)}</span>}
              <span>{s.frameCount} kl.</span>
              <SightingResult s={s} />
            </div>
            {s.cropName && <img src={api.vision.cropUrl(sessionId, s.cropName)} alt="" className="h-10 max-w-full border border-apex-border bg-apex-bg object-contain" loading="lazy" />}
          </div>
          {s.bestFrameTs != null && (
            <Button variant="outline" size="icon" aria-label="Pokaż pełną klatkę" onClick={() => onOpenFrame(s)}><ImageIcon size={18} /></Button>
          )}
        </li>
      ))}
    </ul>
  )
}

export function ReviewCards({ rows, verdicts, clockTime, onOpen }) {
  return (
    <ul className={LIST}>
      {rows.map((r, i) => (
        <li key={r.participantId} className={ITEM}>
          <Bib>{r.bibNumber}</Bib>
          <div className="min-w-0 flex-1 space-y-1">
            <div className="break-words text-base text-apex-text-bright">{`${r.firstName ?? ''} ${r.lastName ?? ''}`.trim()}</div>
            <div className="truncate text-sm text-apex-text">{r.category}</div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-apex-text">
              <span className="font-mono">{clockTime(r.finishTime)}</span>
              {r.cameraRead
                ? <Badge className="border-green-700 text-green-400">Odczytany</Badge>
                : <Badge className="border-apex-border-mid text-apex-muted">Brak odczytu</Badge>}
              {r.verdict && <Badge className={verdicts[r.verdict].cls}>{verdicts[r.verdict].text}{r.verdict === 'visible' ? ` ${r.reviewBib}` : ''}</Badge>}
            </div>
          </div>
          <Button variant="outline" size="icon" aria-label="Pokaż zdjęcia z mety" onClick={() => onOpen(i)}><ImageIcon size={18} /></Button>
        </li>
      ))}
    </ul>
  )
}
