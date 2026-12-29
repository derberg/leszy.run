import { useRef, useState } from 'react'
import * as TooltipPrimitive from '@radix-ui/react-tooltip'
import { useIsDesktop } from '../../lib/useIsDesktop.js'

export function Tooltip({ children, content }) {
  const isDesktop = useIsDesktop()
  const [tapped, setTapped] = useState(false)
  const triggerRef = useRef(null)
  // A touch screen has no hover: a tap opens the text, a tap anywhere else closes it. The
  // primitive's own open and close requests (it closes on any click) are ignored there.
  const root = isDesktop ? {} : { open: tapped }
  const trigger = isDesktop ? {} : { ref: triggerRef, onClick: () => setTapped(o => !o) }
  const tap = isDesktop ? {} : {
    collisionPadding: 8,
    onEscapeKeyDown: () => setTapped(false),
    onPointerDownOutside: (e) => { if (!triggerRef.current?.contains(e.target)) setTapped(false) },
  }
  return (
    <TooltipPrimitive.Provider delayDuration={200}>
      <TooltipPrimitive.Root {...root}>
        <TooltipPrimitive.Trigger asChild {...trigger}>{children}</TooltipPrimitive.Trigger>
        <TooltipPrimitive.Portal>
          <TooltipPrimitive.Content
            side="bottom"
            align="start"
            className="z-50 bg-apex-surface border border-apex-border p-3 text-xs shadow-lg"
            {...tap}
          >
            {content}
          </TooltipPrimitive.Content>
        </TooltipPrimitive.Portal>
      </TooltipPrimitive.Root>
    </TooltipPrimitive.Provider>
  )
}
