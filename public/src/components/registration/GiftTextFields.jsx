import { GIFT_DEDICATION_MAX, GIFT_FROM_MAX, GIFT_OCCASIONS, GIFT_OCCASION_LABELS } from '@registration/giftVouchers.js'
import { inputCls, labelCls } from './ui.js'

// A gift voucher's occasion tiles, dedication and „Od kogo”, with code-point counters: the purchase
// page (Voucher.jsx, ids gv-…) and the order page's edit form (GiftVoucherView, ids gve-…).

// The occasion's colour on its tile, after the approved PDF designs (theme tokens, so both modes work).
export const OCCASION_ACCENT = {
  prezent: 'border-apex-yellow text-apex-yellow',
  swieta: 'border-apex-red text-apex-red-text',
  urodziny: 'border-apex-cyan text-apex-cyan-text',
  walentynki: 'border-apex-rose text-apex-rose',
}

const codePoints = (s) => [...(s ?? '')].length
const oneLine = (s) => s.replace(/[\r\n]+/g, ' ')

function Counter({ id, n, max }) {
  return <span id={id} className={`font-mono text-xs ${n > max ? 'text-apex-red-text' : 'text-apex-muted'}`} data-testid={id}>{n}/{max}</span>
}

export function Field({ id, label, error, children, right }) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex justify-between items-baseline gap-3">
        <label htmlFor={id} className={labelCls}>{label}</label>
        {right}
      </div>
      {children}
      {error && <p id={`${id}-error`} className="text-apex-red-text text-sm" data-testid={`${id}-error`}>{error}</p>}
    </div>
  )
}

/**
 * @param {{ prefix: string, value: { occasion: string, dedication: string, from: string },
 *   onChange: (patch: object) => void, errors?: Record<string, string> }} props
 */
export default function GiftTextFields({ prefix, value, onChange, errors = {} }) {
  return (
    <>
      <fieldset className="flex flex-col gap-2" data-testid={`${prefix}-occasions`}>
        <legend className={`${labelCls} mb-2`}>Okazja</legend>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {GIFT_OCCASIONS.map((o) => {
            const on = value.occasion === o
            return (
              <label key={o} className={`min-h-12 flex items-center justify-center px-3 border-2 cursor-pointer font-display font-extrabold text-lg uppercase whitespace-nowrap transition-colors focus-within:outline focus-within:outline-2 focus-within:outline-apex-yellow ${on
                ? `${OCCASION_ACCENT[o]} bg-apex-surface-2`
                : 'border-apex-border-mid text-apex-text hover:border-apex-border-bright'}`}>
                <input type="radio" name={`${prefix}-occasion`} value={o} checked={on} onChange={() => onChange({ occasion: o })} className="sr-only" />
                {GIFT_OCCASION_LABELS[o]}
              </label>
            )
          })}
        </div>
        {errors.occasion && <p className="text-apex-red-text text-sm">{errors.occasion}</p>}
      </fieldset>

      <Field id={`${prefix}-dedication`} label="Dedykacja (opcjonalnie)" error={errors.dedication}
        right={<Counter id={`${prefix}-dedication-count`} n={codePoints(value.dedication)} max={GIFT_DEDICATION_MAX} />}>
        <input id={`${prefix}-dedication`} className={inputCls} value={value.dedication} maxLength={GIFT_DEDICATION_MAX * 2}
          placeholder="np. Żeby w nowym sezonie biegła po swoje!" aria-describedby={`${prefix}-dedication-count`}
          onChange={(e) => onChange({ dedication: oneLine(e.target.value) })} />
      </Field>

      <Field id={`${prefix}-from`} label="Od kogo (opcjonalnie)" error={errors.from}
        right={<Counter id={`${prefix}-from-count`} n={codePoints(value.from)} max={GIFT_FROM_MAX} />}>
        <input id={`${prefix}-from`} className={inputCls} value={value.from} maxLength={GIFT_FROM_MAX * 2} aria-describedby={`${prefix}-from-count`}
          onChange={(e) => onChange({ from: oneLine(e.target.value) })} />
      </Field>
    </>
  )
}
