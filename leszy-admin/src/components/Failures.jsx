import { useState } from 'react'
import { mobileButton } from './buttons.js'

/**
 * Requests that failed, one entry per row acted on. An entry stays until the
 * operator closes it or repeats the action: requests overlap, and neither a
 * later success nor a later failure may hide an earlier one.
 */
export function useFailures() {
  const [list, setList] = useState([])
  const clear = (key) => setList(l => l.filter(f => f.key !== key))
  const report = (key, name, message) => setList(l => [...l.filter(f => f.key !== key), { key, name, message }])
  return { list, clear, report }
}

export default function Failures({ list, onClose }) {
  if (list.length === 0) return null
  return (
    <div className="flex flex-col gap-2 max-h-[40dvh] overflow-y-auto overscroll-contain">
      {list.map(f => (
        <div key={f.key} role="alert" className="shrink-0 flex items-center gap-3 min-h-14 bg-apex-surface-2 border border-apex-red px-3 py-1.5">
          <span className="flex-1 min-w-0">
            <span className="block text-apex-red leading-tight break-words">{f.message}</span>
            <span className="block text-apex-text-bright truncate">{f.name}</span>
          </span>
          <button type="button" aria-label="Zamknij" onClick={() => onClose(f.key)} className={mobileButton.icon}>×</button>
        </div>
      ))}
    </div>
  )
}
