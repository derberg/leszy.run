import { useState } from 'react'
import { resultsSections, resultsCsv, resultsFilename, eventCompleted } from '../lib/resultsExport.js'
import { downloadCsv } from '../lib/csvDownload.js'

const BTN = 'inline-flex items-center gap-1.5 px-3 py-1.5 border border-apex-border text-[11px] font-bold tracking-widest uppercase whitespace-nowrap text-apex-muted hover:text-apex-text hover:border-apex-yellow-dim transition-colors disabled:opacity-50'

/**
 * „Pobierz PDF” / „Pobierz CSV” on the public results page: the categories the page shows
 * (one when a category tab is open), from the snapshot already on screen. Shown only once the
 * event is over (eventCompleted).
 * @param {{ snapshot: object, event: object, slug: string, categories: Array<{ id, name }>,
 *   eventCategories: Array<{ id }>, isPastEvent: boolean, single: boolean }} p
 */
export default function ResultsExportButtons({ snapshot, event, slug, categories, eventCategories, isPastEvent, single }) {
  const [busy, setBusy] = useState(null)
  const [error, setError] = useState(null)
  const filename = (ext) => resultsFilename(slug, single ? categories[0]?.name : null, ext)
  // Only once the whole event is over: results exported mid-race would circulate as final.
  // The tables themselves are built only on a click.
  const ready = eventCompleted(snapshot, eventCategories.map(c => c.id), isPastEvent)
  const sections = () => resultsSections(snapshot, categories.map(c => c.id))
  const meta = { name: event?.name, date: event?.date, location: event?.location }

  const csv = () => {
    setError(null)
    downloadCsv(filename('csv'), resultsCsv(meta, sections()))
  }
  const pdf = async () => {
    setError(null)
    setBusy('pdf')
    try {
      const { downloadResultsPdf } = await import('../lib/resultsPdf.js')
      await downloadResultsPdf({ sections: sections(), event: meta, filename: filename('pdf') })
    } catch (err) {
      console.error('[results pdf]', err)
      setError('Nie udało się przygotować PDF.')
    } finally {
      setBusy(null)
    }
  }

  if (!ready) return null
  return (
    <div className="flex flex-wrap items-center justify-start md:justify-center gap-2 mb-6">
      <button type="button" onClick={pdf} disabled={busy === 'pdf'} className={BTN}>
        <span aria-hidden="true">↓</span>{busy === 'pdf' ? 'Przygotowuję…' : 'Pobierz PDF'}
      </button>
      <button type="button" onClick={csv} className={BTN}>
        <span aria-hidden="true">↓</span>Pobierz CSV
      </button>
      {error && <span className="text-xs text-apex-red">{error}</span>}
    </div>
  )
}
