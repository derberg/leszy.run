import { X } from 'lucide-react'
import { cn } from '../../lib/utils.js'

/**
 * Actions that failed, above the bottom menu (phone and tablet layout): on a long list a
 * message at its top is off the screen. An open dialog covers this bar: its failures go into a
 * DialogError inside it.
 * @param {Array<[string, { error: Error|null, reset: () => void }]>} failures label and mutation
 */
export function ErrorBar({ failures }) {
  const failed = failures.filter(([, m]) => m.error)
  if (!failed.length) return null
  return (
    <div role="alert" className="fixed inset-x-0 bottom-[calc(3.5rem+env(safe-area-inset-bottom))] z-40 flex items-start border-t border-apex-red bg-apex-surface-2 pl-4 text-apex-red">
      <div className="min-w-0 flex-1 space-y-1 break-words py-3 text-sm">
        {failed.map(([label, m]) => <p key={label}>{label}: {m.error.message}</p>)}
      </div>
      <button type="button" aria-label="Zamknij" className="flex h-11 w-11 shrink-0 items-center justify-center" onClick={() => failed.forEach(([, m]) => m.reset())}>
        <X size={18} />
      </button>
    </div>
  )
}

/** The same inside a dialog, between its body and its buttons. `failures` as above, without `reset`. */
export function DialogError({ failures, className }) {
  const failed = failures.filter(([, m]) => m.error)
  if (!failed.length) return null
  return (
    <div role="alert" className={cn('shrink-0 space-y-1 break-words border-t border-apex-red bg-apex-surface-2 px-4 py-3 text-sm text-apex-red', className)}>
      {failed.map(([label, m]) => <p key={label}>{label}: {m.error.message}</p>)}
    </div>
  )
}
