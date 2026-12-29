import { cn } from '../../lib/utils.js'

/** A row of choices that scrolls sideways when it does not fit (phone and tablet layout). */
export function ChipRow({ options, value, onChange, className, label }) {
  return (
    <div role="group" aria-label={label} className={cn('flex gap-2 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden', className)}>
      {options.map(([key, text]) => (
        <button
          key={key}
          type="button"
          aria-pressed={value === key}
          onClick={() => onChange(key)}
          className={cn(
            'min-h-11 shrink-0 whitespace-nowrap border px-3 text-[13px] font-bold uppercase tracking-wider',
            value === key ? 'border-apex-yellow text-apex-yellow' : 'border-apex-border-mid text-apex-text',
          )}
        >
          {text}
        </button>
      ))}
    </div>
  )
}
