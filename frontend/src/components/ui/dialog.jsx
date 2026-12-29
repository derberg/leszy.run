import { useRef } from 'react'
import * as RadixDialog from '@radix-ui/react-dialog'
import { X } from 'lucide-react'
import { cn } from '../../lib/utils.js'
import { useIsDesktop } from '../../lib/useIsDesktop.js'

export const Dialog = RadixDialog.Root
export const DialogTrigger = RadixDialog.Trigger

// Phone: a sheet at the bottom of what the keyboard leaves visible (lib/visualViewport.js);
// tablet: centred in it. The body scrolls, the header and the buttons stay.
export const MOBILE_SHEET = cn(
  'fixed z-50 inset-x-0 mx-auto flex flex-col w-full max-w-lg border border-apex-border-mid bg-apex-surface shadow-2xl shadow-black/80 focus:outline-none',
  'top-[calc(var(--vvt,0px)+var(--vvh,100dvh))] -translate-y-full max-h-[calc(var(--vvh,100dvh)-1rem)] pb-[env(safe-area-inset-bottom)]',
  'sm:top-[calc(var(--vvt,0px)+var(--vvh,100dvh)/2)] sm:-translate-y-1/2 sm:pb-0 sm:w-[calc(100%-2rem)]',
)

export function DialogContent({ className, children, ...props }) {
  const isDesktop = useIsDesktop()
  const ref = useRef(null)
  // Focusing the first field would open the keyboard over the sheet; a field that asks for the
  // focus itself (autoFocus) still gets it.
  const mobileProps = isDesktop ? {} : { ref, onOpenAutoFocus: (e) => { e.preventDefault(); ref.current?.focus() } }
  return (
    <RadixDialog.Portal>
      <RadixDialog.Overlay className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0" />
      <RadixDialog.Content
        className={isDesktop ? cn(
          'fixed left-1/2 top-1/2 z-50 -translate-x-1/2 -translate-y-1/2',
          'w-full max-w-lg border border-apex-border-mid bg-apex-surface shadow-2xl shadow-black/80',
          'data-[state=open]:animate-in data-[state=closed]:animate-out',
          'data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0',
          'data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95',
          className,
        ) : cn(MOBILE_SHEET, className)}
        {...mobileProps}
        {...props}
      >
        {children}
        <RadixDialog.Close
          className={cn('absolute right-3 top-3 text-apex-muted hover:text-apex-yellow transition-colors focus:outline-none',
            !isDesktop && 'right-0 top-0 h-12 w-12 flex items-center justify-center')}
          aria-label={isDesktop ? undefined : 'Zamknij'}
        >
          <X size={isDesktop ? 18 : 22} />
        </RadixDialog.Close>
      </RadixDialog.Content>
    </RadixDialog.Portal>
  )
}

export function DialogHeader({ className, ...props }) {
  const isDesktop = useIsDesktop()
  return <div className={cn('border-b border-apex-border px-5 py-4', !isDesktop && 'shrink-0 pl-4 pr-12 py-3', className)} {...props} />
}

export function DialogTitle({ className, ...props }) {
  const isDesktop = useIsDesktop()
  return <RadixDialog.Title className={cn('font-display text-2xl tracking-wider uppercase text-apex-text-bright', !isDesktop && 'text-xl leading-tight break-words', className)} {...props} />
}

export function DialogDescription({ className, ...props }) {
  return <RadixDialog.Description className={cn('mt-1 text-sm text-apex-muted', className)} {...props} />
}

// Buttons share the row and wrap onto the next one, the last (main) button on top.
export const MOBILE_FOOTER = 'shrink-0 flex-wrap-reverse px-4 py-3 [&>button]:flex-auto'

export function DialogFooter({ className, ...props }) {
  const isDesktop = useIsDesktop()
  return <div className={cn('flex justify-end gap-2 border-t border-apex-border px-5 py-4', className, !isDesktop && MOBILE_FOOTER)} {...props} />
}

export function DialogBody({ className, ...props }) {
  const isDesktop = useIsDesktop()
  return <div className={cn('px-5 py-4', !isDesktop && 'min-h-0 flex-1 overflow-y-auto overscroll-contain px-4', className)} {...props} />
}
