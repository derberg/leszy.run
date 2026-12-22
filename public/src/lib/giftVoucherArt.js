// Gift voucher PDF artwork per occasion („Voucher w prezencie”). The colours come from the
// owner-approved mockups (2026-12-20); `bg` and `stubLogo` are public paths of the PNGs that
// scripts/render-voucher-art.js draws (background with the stub panel and the Leszy watermark).
// The keys are GIFT_OCCASIONS (@registration/giftVouchers.js); a unit test keeps them equal.

const light = '/voucher/stub-logo-light.png'
const dark = '/voucher/stub-logo-dark.png'

// `bgText` is the same art with the watermark small, between the title and the dedication: the PDF
// uses it when the voucher has a dedication or „Od kogo” (voucherBackground), so no text lies on it.
export const OCCASION_STYLES = {
  prezent: {
    bg: '/voucher/bg-prezent.png', bgText: '/voucher/bg-prezent-tekst.png', fg: '#E4E6D6', title: '#C2DB55', stubFg: '#E4E6D6',
    codeBg: '#A8C23A', codeFg: '#0D110C', stubLogo: light, kicker: 'Voucher na start',
  },
  swieta: {
    bg: '/voucher/bg-swieta.png', bgText: '/voucher/bg-swieta-tekst.png', fg: '#fff7e6', title: '#ffd76a', stubFg: '#ffffff',
    codeBg: '#ffffff', codeFg: '#b8102b', stubLogo: light, kicker: 'Wesołych Świąt!',
  },
  urodziny: {
    bg: '/voucher/bg-urodziny.png', bgText: '/voucher/bg-urodziny-tekst.png', fg: '#2b1d3a', title: '#c8283f', stubFg: '#2b1d3a',
    codeBg: '#2b1d3a', codeFg: '#fff4e0', stubLogo: dark, kicker: 'Wszystkiego najlepszego!',
  },
  walentynki: {
    bg: '/voucher/bg-walentynki.png', bgText: '/voucher/bg-walentynki-tekst.png', fg: '#5a1028', title: '#b0154f', stubFg: '#5a1028',
    codeBg: '#b0154f', codeFg: '#ffffff', stubLogo: dark, kicker: 'Dla Ciebie, z miłością',
  },
}

/** The background PNG's path for a voucher: the small watermark when it carries a dedication or „Od kogo”. */
export function voucherBackground(style, voucher) {
  const texts = [voucher?.dedication, voucher?.from].some((t) => String(t ?? '').trim() !== '')
  return texts ? style.bgText : style.bg
}

/**
 * Where the PDF draws its text, code panel and QR, in mockup px (800 × 563.8, origin top left;
 * layoutGiftVoucher's units). No piece of an occasion's overlay (confetti, balloons, streamers,
 * baubles, hearts, snow) may paint inside them. With a dedication or „Od kogo” the watermark is drawn
 * small between the title and those texts (bgText), so nothing lies under any text.
 * Each zone is the largest box its text can take (any event name, competition and place, a
 * dedication of up to 120 and „Od kogo” of up to 40 characters) plus an 8 px margin:
 * tests/unit/giftVoucherArt.test.js checks both, the layout against the zones and the rendered
 * overlays (scripts/voucherArtLayers.js) against them.
 */
export const ART_KEEP_OUT = [
  // Kicker, the event name (up to 3 lines), competition · date · place (up to 2 lines).
  { name: 'title', x: 26, y: 24, w: 516, h: 196 },
  // The dedication: up to 3 lines at 20 px, 330 px wide, above „Od kogo”.
  { name: 'dedication', x: 26, y: 416, w: 346, h: 98 },
  // „— Od kogo”: one line, as wide as the left column.
  { name: 'from', x: 26, y: 503, w: 516, h: 37 },
  // The stub: logo, QR, code panel, „Ważny do” and the address (and its dashed border).
  { name: 'stub', x: 560, y: 0, w: 240, h: 564 },
]
