// Class strings shared by the public registration pages (OVERDRIVE, mockups RA1–RA5).
export const labelCls = 'font-mono text-xs tracking-wider uppercase text-apex-muted'
export const inputCls = 'w-full h-11 bg-apex-surface border border-apex-border-mid text-apex-text-bright font-sans text-base font-medium px-3 outline-none focus:border-apex-yellow-dim disabled:opacity-60'
export const sectionCls = 'font-display font-extrabold text-xl uppercase text-apex-text-bright'
export const primaryBtn = 'w-full h-13 min-h-[52px] bg-apex-yellow text-apex-ink font-display font-extrabold text-xl uppercase tracking-wide whitespace-nowrap disabled:opacity-40 disabled:cursor-not-allowed'
// The main button of the consent page and its prompt: an outline, lighter than primaryBtn (user decision
// 2026-12-28). The text is mixed towards the text colour, so it passes contrast in both themes.
export const outlineBtn = 'w-full min-h-[46px] flex items-center justify-center border-2 border-apex-yellow text-[color-mix(in_srgb,var(--color-apex-yellow)_70%,var(--color-apex-text-bright))] font-display font-extrabold text-[17px] uppercase tracking-wide whitespace-nowrap hover:bg-apex-surface-2 disabled:opacity-40 disabled:cursor-not-allowed'
export const secondaryBtn = 'w-full min-h-12 flex items-center justify-center border border-apex-border-bright text-apex-text-bright font-sans font-bold text-[17px] whitespace-nowrap hover:border-apex-yellow-dim'
export const linkCls = 'text-apex-yellow hover:text-apex-yellow-bright underline-offset-2 hover:underline'
// OVERDRIVE border buttons (border + text, fills on hover), small enough to sit beside a name.
export const smallBtn = 'min-h-11 px-3 border font-sans font-bold text-base whitespace-nowrap disabled:opacity-40 disabled:cursor-not-allowed'
export const editBtn = `${smallBtn} border-apex-yellow-dim text-apex-yellow hover:bg-apex-yellow hover:text-apex-ink`
export const removeBtn = `${smallBtn} border-apex-border-bright text-apex-text hover:border-apex-red hover:bg-apex-red hover:text-apex-ink`
// ↑/↓ of a squad's order, on RB2 and RB4.
export const moveBtn = 'w-11 h-11 flex items-center justify-center border border-apex-border-bright text-apex-text-bright font-mono text-base hover:border-apex-yellow-dim disabled:opacity-30 disabled:cursor-not-allowed'
