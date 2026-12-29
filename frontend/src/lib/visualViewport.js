// The part of the page the on-screen keyboard leaves visible, as CSS variables:
// --vvh (its height) and --vvt (its offset from the top of the layout viewport).
// A phone keyboard covers `position: fixed` boxes instead of resizing them, so the
// dialogs (components/ui/dialog.jsx) are placed with these and their buttons stay
// above the keyboard. Nothing is set on the desktop layout.
export function trackVisualViewport() {
  const vv = window.visualViewport
  if (!vv) return
  const desktop = window.matchMedia('(min-width: 1024px)')
  const root = document.documentElement
  const update = () => {
    if (desktop.matches) {
      if (root.style.length) { root.style.removeProperty('--vvh'); root.style.removeProperty('--vvt') }
      return
    }
    root.style.setProperty('--vvh', `${vv.height}px`)
    root.style.setProperty('--vvt', `${vv.offsetTop}px`)
  }
  vv.addEventListener('resize', update)
  vv.addEventListener('scroll', update)
  desktop.addEventListener('change', update)
  update()
}
