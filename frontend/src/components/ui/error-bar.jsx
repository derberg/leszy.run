import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { cn } from '../../lib/utils.js'

// Several parts of a page can fail at once: their bars stand one above another in one place.
let region = null
function barRegion() {
  if (!region) {
    region = document.createElement('div')
    region.className = 'pointer-events-none fixed inset-x-0 bottom-[calc(3.5rem+env(safe-area-inset-bottom))] z-40 flex max-h-[60dvh] flex-col justify-end lg:bottom-4 lg:left-auto lg:right-4 lg:max-w-lg lg:items-end lg:gap-2'
    document.body.append(region)
  }
  return region
}

/**
 * Actions that failed, above the bottom menu (from 1024 px in the corner): on a long list a
 * message at its top is off the screen. An open dialog covers this bar: its failures go into a
 * DialogError inside it.
 * @param {Array<[string, { error: Error|null, reset: () => void }]>} failures label and mutation
 */
export function ErrorBar({ failures }) {
  const failed = failures.filter(([, m]) => m.error)
  if (!failed.length) return null
  return createPortal(
    <div role="alert" className="pointer-events-auto flex shrink-0 items-start border-t border-apex-red bg-apex-surface-2 pl-4 text-apex-red lg:border">
      <div className="max-h-32 min-w-0 flex-1 space-y-1 overflow-y-auto break-words py-3 text-sm">
        {failed.map(([label, m]) => <p key={label ?? ''}>{label && `${label}: `}{m.error.message}</p>)}
      </div>
      <button type="button" aria-label="Zamknij" className="flex h-11 w-11 shrink-0 items-center justify-center" onClick={() => failed.forEach(([, m]) => m.reset())}>
        <X size={18} />
      </button>
    </div>,
    barRegion(),
  )
}

/**
 * The same inside a dialog, between its body and its buttons. `failures` as above, without `reset`.
 * `over`: laid over the dialog's title instead, so the rows of a list do not move under a finger.
 */
export function DialogError({ failures, over = false }) {
  const failed = failures.filter(([, m]) => m.error)
  if (!failed.length) return null
  return (
    <div role="alert" className={cn('shrink-0 space-y-1 break-words border-apex-red bg-apex-surface-2 px-4 text-apex-red',
      over ? 'absolute inset-x-0 top-0 max-h-16 overflow-y-auto border-b py-2 pr-12 text-xs' : 'border-t py-3 text-sm')}>
      {failed.map(([label, m]) => <p key={label ?? ''}>{label && `${label}: `}{m.error.message}</p>)}
    </div>
  )
}
