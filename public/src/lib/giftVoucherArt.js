// Gift voucher PDF artwork per occasion („Voucher w prezencie”). The colours come from the
// owner-approved mockups (2026-12-20); `bg` and `stubLogo` are public paths of the PNGs that
// scripts/render-voucher-art.js draws (background with the stub panel and the Leszy watermark).
// The keys are GIFT_OCCASIONS (@registration/giftVouchers.js); a unit test keeps them equal.

const light = '/voucher/stub-logo-light.png'
const dark = '/voucher/stub-logo-dark.png'

export const OCCASION_STYLES = {
  prezent: {
    bg: '/voucher/bg-prezent.png', fg: '#E4E6D6', title: '#C2DB55', stubFg: '#E4E6D6',
    codeBg: '#A8C23A', codeFg: '#0D110C', stubLogo: light, kicker: 'Voucher na start',
  },
  swieta: {
    bg: '/voucher/bg-swieta.png', fg: '#fff7e6', title: '#ffd76a', stubFg: '#ffffff',
    codeBg: '#ffffff', codeFg: '#b8102b', stubLogo: light, kicker: 'Wesołych Świąt!',
  },
  urodziny: {
    bg: '/voucher/bg-urodziny.png', fg: '#2b1d3a', title: '#c8283f', stubFg: '#2b1d3a',
    codeBg: '#2b1d3a', codeFg: '#fff4e0', stubLogo: dark, kicker: 'Wszystkiego najlepszego!',
  },
  walentynki: {
    bg: '/voucher/bg-walentynki.png', fg: '#5a1028', title: '#b0154f', stubFg: '#5a1028',
    codeBg: '#b0154f', codeFg: '#ffffff', stubLogo: dark, kicker: 'Dla Ciebie, z miłością',
  },
}
