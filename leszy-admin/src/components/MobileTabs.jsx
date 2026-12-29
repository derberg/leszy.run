import { useEffect, useRef } from 'react'

/**
 * A row of chips that scrolls sideways under the header, the active one in view.
 * @param {{ tabs: Array<{ key: string, label: string, count?: number }>, active: string, onChange: (key: string) => void, label: string }} props
 */
export default function MobileTabs({ tabs, active, onChange, label }) {
  const row = useRef(null)
  useEffect(() => {
    const chip = row.current.querySelector('[aria-current="true"]')
    if (chip) row.current.scrollTo({ left: chip.offsetLeft - (row.current.clientWidth - chip.offsetWidth) / 2, behavior: 'smooth' })
  }, [active])
  return (
    <div ref={row} role="group" aria-label={label} className="relative flex gap-2 overflow-x-auto scrollbar-none">
      {tabs.map(t => (
        <button
          key={t.key}
          type="button"
          aria-current={t.key === active}
          onClick={() => onChange(t.key)}
          className={`shrink-0 min-h-11 px-4 border text-sm font-semibold tracking-wide uppercase whitespace-nowrap ${
            t.key === active ? 'bg-apex-yellow text-black border-apex-yellow' : 'bg-apex-surface border-apex-border-bright text-apex-text-bright'
          }`}
        >
          {t.label}{t.count === undefined ? '' : ` (${t.count})`}
        </button>
      ))}
    </div>
  )
}
