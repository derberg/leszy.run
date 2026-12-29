import { cn } from '../../lib/utils.js'
import { useIsDesktop } from '../../lib/useIsDesktop.js'
import { MOBILE_SHEET } from './dialog.jsx'

/**
 * The frame of the two hand-made dialogs (add a runner, assign a chip): header, body, footer as
 * its three children. Below 1024 px it is the same sheet as `Dialog`, with the body scrolling.
 */
export function Overlay({ label, children }) {
  const isDesktop = useIsDesktop()
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
      <div
        className={isDesktop
          ? 'bg-apex-surface border border-apex-border-mid w-full max-w-md shadow-xl'
          : cn(MOBILE_SHEET, '[&>*]:shrink-0 [&>:nth-child(2)]:min-h-0 [&>:nth-child(2)]:flex-1 [&>:nth-child(2)]:overflow-y-auto [&>*]:px-4 [&>:last-child]:flex-wrap-reverse [&>:last-child>button]:flex-auto')}
        {...(isDesktop ? {} : { role: 'dialog', 'aria-modal': true, 'aria-label': label })}
      >
        {children}
      </div>
    </div>
  )
}
