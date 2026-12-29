// Buttons of the mobile layout: at least 44 px high, labels on one line.
const base = 'inline-flex items-center justify-center min-h-11 px-3 border font-display font-bold text-sm tracking-wider uppercase whitespace-nowrap disabled:opacity-40'

export const mobileButton = {
  primary: `${base} border-apex-yellow bg-apex-yellow text-black`,
  accent: `${base} border-apex-yellow text-apex-yellow`,
  danger: `${base} border-apex-red text-apex-red`,
  plain: `${base} border-apex-border-bright text-apex-text-bright`,
  icon: `${base} border-apex-border-bright text-apex-text-bright text-lg w-11 px-0`,
}

export const mobileInput = 'w-full min-w-0 min-h-11 [color-scheme:dark] bg-apex-bg border border-apex-border-bright text-apex-text-bright font-sans text-base py-2 px-3 outline-none focus:border-apex-yellow'
