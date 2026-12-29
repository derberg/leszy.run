import { useEffect, useRef } from 'react'

/**
 * A dialog at the bottom of the screen. It follows the visual viewport, so the
 * on-screen keyboard pushes it up instead of covering its buttons.
 * @param {{ title: string, onClose: () => void, dismissable?: boolean, children: React.ReactNode, footer?: React.ReactNode }} props
 *   dismissable: false keeps a tap outside or Esc from closing it (unsaved text)
 */
export default function Sheet({ title, onClose, dismissable = true, children, footer }) {
  const ref = useRef(null)

  useEffect(() => {
    const dialog = ref.current
    // showModal() focuses the first control by itself; a field asks for the
    // focus with data-autofocus, so that the keyboard opens for it alone.
    dialog.showModal()
    const field = dialog.querySelector('[data-autofocus]')
    ;(field || dialog).focus()
    if (field?.setSelectionRange && field.type !== 'date') field.setSelectionRange(field.value.length, field.value.length)

    const overflow = document.documentElement.style.overflow
    document.documentElement.style.overflow = 'hidden'

    const viewport = window.visualViewport
    const follow = () => {
      dialog.style.top = `${viewport.offsetTop}px`
      dialog.style.height = `${viewport.height}px`
    }
    follow()
    viewport.addEventListener('resize', follow)
    viewport.addEventListener('scroll', follow)
    return () => {
      viewport.removeEventListener('resize', follow)
      viewport.removeEventListener('scroll', follow)
      document.documentElement.style.overflow = overflow
    }
  }, [])

  return (
    <dialog
      ref={ref}
      tabIndex={-1}
      aria-label={title}
      onClose={onClose}
      onCancel={e => { e.preventDefault(); if (dismissable) onClose() }}
      onClick={e => { if (e.target === e.currentTarget && dismissable) onClose() }}
      className="fixed inset-x-0 top-0 bottom-auto m-0 p-0 w-full max-w-none max-h-none h-dvh bg-black/70 backdrop:bg-transparent outline-none text-apex-text open:flex flex-col justify-end sm:items-center"
    >
      <div className="flex flex-col w-full sm:max-w-lg max-h-[calc(100%-1rem)] bg-apex-surface-2 border-t sm:border-x border-apex-border-bright pb-[env(safe-area-inset-bottom)]">
        <h2 className="shrink-0 mx-4 mt-4 mb-2 text-base leading-tight text-apex-text-bright break-words line-clamp-2">{title}</h2>
        <div className="min-h-0 overflow-y-auto overscroll-contain px-4 pb-4">{children}</div>
        {footer && <div className="shrink-0 flex gap-2 px-4 py-3 border-t border-apex-border-mid">{footer}</div>}
      </div>
    </dialog>
  )
}
