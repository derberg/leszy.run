import { mobileButton } from './buttons.js'

/** The Mac asleep or its API stopped: say so, never show an empty list. */
export default function LoadError({ onRetry }) {
  return (
    <div role="alert" className="border border-apex-red p-4 mb-4">
      <p className="mt-0 mb-3 text-apex-red">Nie udało się pobrać danych</p>
      <button type="button" onClick={onRetry} className={mobileButton.plain}>Spróbuj ponownie</button>
    </div>
  )
}
