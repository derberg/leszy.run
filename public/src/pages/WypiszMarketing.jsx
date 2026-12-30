import UnsubscribePage from '../components/UnsubscribePage.jsx'

// The page a marketing e-mail's „Wypisz się” opens: one button withdraws the marketing consent, no
// login (supabase/functions/marketing-unsubscribe, token in _shared/marketingUnsubscribe.js).
export default function WypiszMarketing() {
  return (
    <UnsubscribePage
      fn="marketing-unsubscribe"
      title="Wypisanie z e-maili o nowościach i ofertach"
      question="Wypisać Cię z tych e-maili?"
      consequence="Przestaniesz dostawać e-maile o nowościach, biegach i ofertach od LESZY.RUN. Wiadomości o Twoim koncie i zapisach na biegi będą przychodzić dalej."
      done="Nie będziesz już dostawać e-maili o nowościach, biegach i ofertach od LESZY.RUN. Możesz je włączyć z powrotem w ustawieniach profilu."
      invalid="Ten link do wypisania nie działa. Zgodę na te e-maile wycofasz też w ustawieniach profilu."
    />
  )
}
