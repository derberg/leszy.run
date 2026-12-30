// The product's producer, EU responsible person and warnings, folded: Regulation (EU) 2023/988
// Art. 19 asks for them in every offer. `producer` is /api/event's extras[].producer; nothing without it.
const ROWS = [['name', 'Producent'], ['address', 'Adres'], ['email', 'E-mail'],
  ['euResponsible', 'Osoba odpowiedzialna w UE'], ['safetyInfo', 'Ostrzeżenia']]

export default function ProducerInfo({ producer }) {
  if (!producer) return null
  return (
    <details className="text-sm font-medium text-apex-muted" data-testid="producer-info">
      <summary className="cursor-pointer w-fit py-1 hover:text-apex-text">Producent i bezpieczeństwo</summary>
      <dl className="mt-1 flex flex-col gap-1">
        {ROWS.filter(([key]) => producer[key]).map(([key, label]) => (
          <div key={key}>
            <dt className="inline text-apex-text">{label}: </dt>
            <dd className="inline whitespace-pre-line [overflow-wrap:anywhere]">{producer[key]}</dd>
          </div>
        ))}
      </dl>
    </details>
  )
}
