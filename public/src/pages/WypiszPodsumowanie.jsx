import UnsubscribePage from '../components/UnsubscribePage.jsx'

// The page the weekly digest's „Wypisz się” opens: one button switches the
// digest off, no login (supabase/functions/digest-unsubscribe, token in _shared/digestUnsubscribe.js).
export default function WypiszPodsumowanie() {
  return (
    <UnsubscribePage
      fn="digest-unsubscribe"
      title="Wypisanie z podsumowania — LESZY.RUN"
      question="Wypisać Cię z podsumowania?"
      consequence="Przestaniesz dostawać cotygodniowy e-mail o obserwowanych biegach."
      done="Nie będziesz już dostawać cotygodniowego podsumowania obserwowanych biegów. Możesz je włączyć z powrotem w ustawieniach profilu."
      invalid="Ten link do wypisania nie działa. Podsumowanie wyłączysz też w ustawieniach profilu."
    />
  )
}
