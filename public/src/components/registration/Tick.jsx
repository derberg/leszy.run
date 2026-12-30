/** A required tick of the extras shop, with its error under it (Sklep.jsx, ShopOrder.jsx). */
export default function Tick({ id, checked, onChange, error, children }) {
  return (
    <div className="flex flex-col gap-1">
      <label className="flex gap-3 items-start font-sans text-base leading-snug text-apex-text-bright cursor-pointer">
        <input id={id} type="checkbox" required checked={checked} onChange={(e) => onChange(e.target.checked)}
          aria-invalid={error ? 'true' : undefined} aria-describedby={error ? `${id}-error` : undefined}
          className="mt-0.5 w-5 h-5 shrink-0 accent-apex-yellow rounded-none" />
        <span className="min-w-0 [overflow-wrap:anywhere]">{children}</span>
      </label>
      {error && <p id={`${id}-error`} className="pl-8 text-apex-red-text text-base" role="alert" data-testid={`${id}-error`}>{error}</p>}
    </div>
  )
}
