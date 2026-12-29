import { cn } from '../../lib/utils.js'
import { useIsDesktop } from '../../lib/useIsDesktop.js'

// The phone keypad for a number field. The iOS digit pads have no minus, so a field that may be
// negative (a signal threshold) keeps the type=number keyboard, which has one.
function numericMode({ type, step, min }) {
  if (type !== 'number' || Number(min) < 0) return undefined
  return String(step ?? '').includes('.') ? 'decimal' : 'numeric'
}

export function Input({ className, ...props }) {
  const isDesktop = useIsDesktop()
  return (
    <input
      inputMode={isDesktop ? undefined : numericMode(props)}
      className={cn(
        'h-9 w-full border border-apex-border-mid bg-apex-surface-2 px-3 py-1',
        'text-sm text-apex-text placeholder:text-apex-muted font-sans',
        'focus:outline-none focus:ring-1 focus:ring-apex-yellow focus:border-apex-yellow',
        'disabled:cursor-not-allowed disabled:opacity-40',
        className,
        // Last, over a caller's compact size: under 16 px iOS zooms the page into the field.
        !isDesktop && 'h-11 text-base',
      )}
      {...props}
    />
  )
}
