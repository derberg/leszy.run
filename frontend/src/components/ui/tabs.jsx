import * as RadixTabs from '@radix-ui/react-tabs'
import { useEffect, useRef } from 'react'
import { cn } from '../../lib/utils.js'
import { useIsDesktop } from '../../lib/useIsDesktop.js'

export const Tabs = RadixTabs.Root

// Below 1024 px a list that does not fit scrolls sideways, with the active tab in view.
export function TabsList({ className, ...props }) {
  const isDesktop = useIsDesktop()
  const ref = useRef(null)
  useEffect(() => {
    if (isDesktop) return
    const list = ref.current
    const active = list?.querySelector('[data-state=active]')
    if (active) list.scrollLeft = active.offsetLeft - (list.clientWidth - active.offsetWidth) / 2
  }, [isDesktop])
  return (
    <RadixTabs.List
      ref={ref}
      className={cn('flex border-b border-apex-border bg-transparent', !isDesktop && 'relative overflow-x-auto overflow-y-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden', className)}
      {...props}
    />
  )
}

export function TabsTrigger({ className, ...props }) {
  const isDesktop = useIsDesktop()
  return (
    <RadixTabs.Trigger
      className={cn(
        'px-4 py-2.5 text-sm font-bold text-apex-muted uppercase tracking-widest border-b-2 border-transparent',
        'hover:text-apex-text transition-colors',
        'data-[state=active]:border-apex-yellow data-[state=active]:text-apex-yellow',
        'focus:outline-none',
        !isDesktop && 'min-h-11 shrink-0 flex items-center justify-center whitespace-nowrap px-3 tracking-wider',
        className,
      )}
      {...props}
    />
  )
}

export function TabsContent({ className, ...props }) {
  return <RadixTabs.Content className={cn('pt-4', className)} {...props} />
}
