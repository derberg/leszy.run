import { useLayoutEffect, useRef } from 'react'
import { withColons } from '../../lib/timeInput.js'
import { cn } from '../../lib/utils.js'

/** HH:MM:SS on the digit keypad (phone and tablet layout); the colons come by themselves. */
export function TimeField({ value, onChange, className, ...props }) {
  const ref = useRef(null)
  const caret = useRef(null)
  // Correcting a digit in the middle must not throw the cursor to the end.
  useLayoutEffect(() => {
    if (caret.current == null || document.activeElement !== ref.current) return
    let at = 0
    for (let digits = 0; at < value.length && digits < caret.current; at++) if (value[at] !== ':') digits++
    ref.current.setSelectionRange(at, at)
    caret.current = null
  }, [value])
  return (
    <input
      ref={ref}
      type="text"
      inputMode="numeric"
      autoComplete="off"
      placeholder="GG:MM:SS"
      value={value}
      onChange={e => {
        caret.current = e.target.value.slice(0, e.target.selectionStart).replace(/\D/g, '').length
        onChange(withColons(e.target.value))
      }}
      className={cn('h-14 w-full border border-apex-border-bright bg-apex-surface-2 px-3 text-center font-mono !text-2xl text-apex-text-bright focus:border-apex-yellow focus:outline-none', className)}
      {...props}
    />
  )
}
