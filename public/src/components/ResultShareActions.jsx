import { useState, useEffect, useRef, useMemo } from 'react'
import { resultImageUrl, isResultImage } from '../lib/resultImage.js'
import { shareLinks, resultShareUrl, resultShareText } from '../lib/shareLinks.js'
import { labelCls } from './registration/ui.js'

const shareBtn = 'min-h-11 px-3 flex items-center justify-center border border-apex-border-bright text-apex-text-bright font-sans font-bold text-base whitespace-nowrap no-underline hover:border-apex-yellow-dim disabled:opacity-60'

function canShareFiles() {
  try {
    return typeof navigator !== 'undefined' && !!navigator.canShare
      && navigator.canShare({ files: [new File([''], 'x.png', { type: 'image/png' })] })
  } catch { return false }
}

/**
 * „Pochwal się” under a runner's result: Facebook and WhatsApp take the link
 * (whose preview is the result card), Instagram takes only the story image
 * (a phone's share sheet, else a download), „Więcej…” the sheet with the link
 * or, on a computer, a copy of it.
 *
 * @param {string} slug - the event's slug
 * @param {{ id: string, bibNumber: number }} participant
 * @param {boolean} withImage - there is a result to draw: shows the Instagram button
 */
export default function ResultShareActions({ slug, participant, withImage }) {
  const bib = participant.bibNumber
  const url = resultShareUrl(slug, bib)
  const text = resultShareText()
  const [copied, setCopied] = useState(false)
  const [imageLabel, setImageLabel] = useState(null)
  const copyTimer = useRef(null)
  const imageTimer = useRef(null)
  const busy = useRef(false)
  const fileCache = useRef(null)
  const currentId = useRef(participant.id)
  const files = useMemo(canShareFiles, [])
  const sheet = typeof navigator !== 'undefined' && !!navigator.share
  const idleLabel = files ? 'Instagram' : 'Obrazek na Instagram'
  const igLabel = imageLabel ?? idleLabel

  // The component stays mounted while another runner of the same category is
  // picked, so a transient label must not carry over to them.
  useEffect(() => {
    setCopied(false)
    setImageLabel(null)
    currentId.current = participant.id
    clearTimeout(imageTimer.current)
    return () => { clearTimeout(copyTimer.current); clearTimeout(imageTimer.current) }
  }, [participant.id])

  const more = async () => {
    if (sheet) {
      try { await navigator.share({ url, title: `Wynik #${bib}` }) } catch { /* closed the sheet */ }
      return
    }
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
      clearTimeout(copyTimer.current)
      copyTimer.current = setTimeout(() => setCopied(false), 2000)
    } catch { /* clipboard refused */ }
  }

  const instagram = async () => {
    if (busy.current) return
    const id = participant.id
    const current = () => currentId.current === id
    // null is the idle label.
    const label = (value, ms) => {
      if (!current()) return
      setImageLabel(value)
      clearTimeout(imageTimer.current)
      if (ms) imageTimer.current = setTimeout(() => current() && setImageLabel(null), ms)
    }
    const download = (file) => {
      const href = URL.createObjectURL(file)
      const a = document.createElement('a')
      a.href = href
      a.download = file.name
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(href), 1000)
    }
    busy.current = true
    try {
      let file = fileCache.current?.id === id ? fileCache.current.file : null
      if (!file) {
        label('Przygotowuję…')
        try {
          const res = await fetch(resultImageUrl(slug, bib))
          if (!isResultImage(res)) return label('Brak obrazka', 2000)
          const blob = await res.blob()
          file = new File([blob], `wynik-${bib}.png`, { type: 'image/png' })
          fileCache.current = { id, file }
        } catch {
          return label('Brak obrazka', 2000)
        }
      }
      label(null)
      if (!navigator.canShare?.({ files: [file] })) return download(file)
      try {
        await navigator.share({ files: [file] })
      } catch (err) {
        if (err?.name === 'AbortError') return
        // Safari refuses a share that follows a fetch (the tap's activation
        // is spent): the file is kept, so the next tap shares it at once.
        if (err?.name === 'NotAllowedError') return label('Udostępnij obrazek')
        download(file)
      }
    } finally {
      busy.current = false
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <span className={labelCls}>Pochwal się</span>
      <div className="grid grid-cols-2 gap-2" data-testid="result-share">
        {shareLinks({ url, text }).map((l) => (
          // A button, not a link: the address carries ?nr=<bib>, and GA4's automatic
          // outbound-click event would send an <a href> whole as link_url, leaking the runner.
          <button key={l.id} type="button" onClick={() => window.open(l.href, '_blank', 'noopener,noreferrer')} className={shareBtn}>{l.label}</button>
        ))}
        {withImage && (
          <button type="button" onClick={instagram} className={`${shareBtn} ${igLabel === 'Instagram' ? '' : 'px-1 text-sm'}`} data-testid="result-share-instagram">
            {igLabel}
          </button>
        )}
        <button type="button" onClick={more} className={`${shareBtn} ${withImage ? '' : 'col-span-2'}`} data-testid="result-share-more">
          {sheet ? 'Więcej…' : copied ? 'Skopiowano' : 'Kopiuj link'}
        </button>
      </div>
    </div>
  )
}
