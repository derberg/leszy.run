/** A phone or tablet: a touch screen with no hover. A laptop with a touch screen still hovers. */
export function isTouchPhone() {
  try {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
    return window.matchMedia('(pointer: coarse)').matches && window.matchMedia('(hover: none)').matches
  } catch { return false }
}

export function canShareFiles() {
  try {
    return typeof navigator !== 'undefined' && !!navigator.canShare
      && navigator.canShare({ files: [new File([''], 'x.png', { type: 'image/png' })] })
  } catch { return false }
}

/**
 * Whether the Instagram button opens the system share sheet with the story
 * image. Instagram takes no share from a computer, and a Mac's sheet (which
 * can take files) has no Instagram in it, so only a phone gets the sheet;
 * a computer downloads the image instead.
 */
export function imageViaShareSheet() {
  return isTouchPhone() && canShareFiles()
}

export const INSTAGRAM_PHONE_NOTE = 'Obrazek wrzucisz na Instagram z telefonu.'
