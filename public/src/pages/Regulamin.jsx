import { useEffect } from 'react'
import { POLICY_VERSION } from '../lib/policyVersion'

export default function Regulamin() {
  // The page renders after load, so the browser cannot jump to /regulamin#<section> by itself.
  useEffect(() => {
    const id = window.location.hash.slice(1)
    if (id) document.getElementById(id)?.scrollIntoView()
  }, [])

  return (
    <article className="mx-auto max-w-3xl px-4 py-12 text-apex-text">
      <header className="mb-8">
        <h1 className="font-display text-4xl font-extrabold uppercase text-apex-text-bright">Regulamin serwisu LESZY.RUN</h1>
        <p className="mt-2 text-sm text-apex-muted">Wersja {POLICY_VERSION}</p>
      </header>

      <section id="definicje">
        <h2 className="font-display text-2xl uppercase">§1. Definicje</h2>
        <ul className="mt-3 list-disc space-y-2 pl-6">
          <li><strong>Usługodawca:</strong> Wookiee Łukasz Górnicki, ul. Wierzbowa 2, 44-144 Nieborowice, NIP 6292248418, REGON 385416140, prowadzący serwis LESZY.RUN pod adresem www.leszy.run, kontakt: lukasz@leszy.run.</li>
          <li><strong>Serwis:</strong> witryna internetowa LESZY.RUN wraz z funkcjonalnościami dostępnymi po rejestracji konta.</li>
          <li><strong>Użytkownik:</strong> osoba fizyczna posiadająca konto w Serwisie.</li>
          <li><strong>Konto:</strong> indywidualny profil Użytkownika, identyfikowany adresem email.</li>
          <li><strong>Organizator:</strong> podmiot organizujący zawody biegowe, który zawarł z Usługodawcą umowę organizatora lub korzysta z jego usług pomiaru czasu.</li>
          <li><strong>Uczestnik:</strong> osoba startująca w zawodach obsługiwanych przez LESZY.RUN.</li>
          <li><strong>Operator płatności:</strong> Payments Lab sp. z o.o. z siedzibą w Warszawie (KRS 0000845085), operator serwisu dpay.pl, za którego pośrednictwem przyjmowane są płatności w Serwisie.</li>
        </ul>
      </section>

      <section id="warunki" className="mt-8">
        <h2 className="font-display text-2xl uppercase">§2. Warunki świadczenia usług elektronicznych</h2>
        <p className="mt-3">Usługodawca świadczy drogą elektroniczną nieodpłatnie następujące usługi:</p>
        <ul className="mt-3 list-disc space-y-2 pl-6">
          <li>rejestrację i prowadzenie Konta,</li>
          <li>prezentację kalendarza biegów i wyników zawodów,</li>
          <li>tworzenie klubów i zarządzanie nimi,</li>
          <li>przyjmowanie zapisów na zawody oraz opłat startowych w imieniu i na rzecz Organizatora,</li>
          <li>sprzedaż voucherów prezentowych na start w zawodach w imieniu i na rzecz Organizatora (§5 ust. 6–12),</li>
          <li>składanie zgłoszeń wydarzeń i innych wkładów społecznościowych.</li>
        </ul>
        <p className="mt-3">Usługodawca może świadczyć Organizatorowi usługi dodatkowe, w tym odpłatne. Ich zakres, cenę i warunki Usługodawca przekazuje Organizatorowi przed włączeniem usługi, a usługa jest świadczona dopiero po zaakceptowaniu tych warunków.</p>
        <p className="mt-3">Dla Użytkowników i Uczestników korzystanie z Serwisu jest nieodpłatne. Wysokość opłaty startowej za udział w zawodach ustala Organizator.</p>
        <p className="mt-3">Wymagania techniczne: przeglądarka internetowa z obsługą JavaScript i ciasteczek, aktywne połączenie internetowe.</p>
      </section>

      <section id="rejestracja" className="mt-8">
        <h2 className="font-display text-2xl uppercase">§3. Rejestracja i konto</h2>
        <p className="mt-3">Rejestracja wymaga podania adresu email i akceptacji niniejszego Regulaminu oraz <a href="/polityka-prywatnosci" className="text-apex-yellow underline">Polityki prywatności</a>.</p>
        <p className="mt-3">Konto może założyć osoba, która ukończyła 16 lat.</p>
      </section>

      <section id="zasady" className="mt-8">
        <h2 className="font-display text-2xl uppercase">§4. Zasady korzystania</h2>
        <p className="mt-3">Użytkownik zobowiązuje się do:</p>
        <ul className="mt-3 list-disc space-y-2 pl-6">
          <li>nieumieszczania treści bezprawnych, obraźliwych lub naruszających dobra osobiste innych osób,</li>
          <li>niepodejmowania działań mogących zakłócić działanie Serwisu (np. ataki, scraping z nadmierną częstotliwością),</li>
          <li>podawania prawdziwych danych przy rejestracji,</li>
          <li>nieudostępniania konta osobom trzecim.</li>
        </ul>
      </section>

      <section id="zapisy" className="mt-8">
        <h2 className="font-display text-2xl uppercase">§5. Zapisy na zawody</h2>
        <ol className="mt-3 list-decimal space-y-2 pl-6">
          <li>Zapisując się na zawody, Uczestnik zawiera umowę o udział w zawodach z Organizatorem. Usługodawca przyjmuje zapisy w imieniu Organizatora i nie jest stroną tej umowy.</li>
          <li>Opłatę startową Usługodawca przyjmuje za pośrednictwem Operatora płatności, wyłącznie w imieniu i na rzecz Organizatora. Zapłata na rzecz Usługodawcy jest zapłatą na rzecz Organizatora.</li>
          <li>Zgłoszenie jest ważne po potwierdzeniu adresu email i opłaceniu w terminie podanym przy zapisie.</li>
          <li>Za przebieg zawodów, ich odwołanie lub zmianę oraz zwrot opłat odpowiada Organizator, na zasadach określonych w regulaminie zawodów.</li>
          <li>Uczestnikowi nie przysługuje ustawowe prawo odstąpienia od umowy o udział w zawodach (art. 38 ust. 1 pkt 12 ustawy o prawach konsumenta). Zasady rezygnacji i ewentualnego zwrotu opłaty określa Organizator w regulaminie zawodów.</li>
          <li>Jeżeli Organizator na to pozwala, w Serwisie można kupić voucher prezentowy na start w zawodach („voucher”). Voucher uprawnia do jednego zapisu jednej osoby na jedną, wskazaną przy zakupie konkurencję jednych zawodów, bez opłaty startowej. Voucher sprzedaje Usługodawca w imieniu i na rzecz Organizatora; osoba, która go kupuje („Kupujący”), zawiera umowę z Organizatorem, a zapłata na rzecz Usługodawcy jest zapłatą na rzecz Organizatora. Cena vouchera jest równa opłacie startowej w tej konkurencji w chwili zamówienia; późniejsza zmiana opłaty startowej nie wymaga dopłaty. Produkty dodatkowe i darowiznę wybrane przy zapisie z voucherem opłaca się osobno.</li>
          <li>Voucher jest ważny do końca dnia (czasu polskiego), w którym upływa liczba dni ustalona przez Organizatora (od 7 do 90), licząc od złożenia zamówienia, nie dłużej jednak niż do zamknięcia zapisów na zawody. Datę ważności Serwis pokazuje przed zapłatą, a Kupujący ją potwierdza, zaznaczając oświadczenie „Voucher ważny do [data]. Niewykorzystany wygasa bez zwrotu.”; po zakupie data się nie zmienia. Voucher można kupić najpóźniej 7 dni przed zamknięciem zapisów, a zamówienie trzeba opłacić w ciągu 24 godzin od jego złożenia, nie później jednak niż 7 dni przed zamknięciem zapisów. Płatność, która dotrze później, Serwis przyjmuje tylko wtedy, gdy voucher można jeszcze wystawić: nie później niż 7 dni przed zamknięciem zapisów, przed upływem daty ważności vouchera i gdy w konkurencji jest wolne miejsce. W przeciwnym razie voucher nie zostaje wystawiony, a Serwis zwraca Kupującemu całą wpłatę.</li>
          <li>Voucher jest jednorazowy. Może go wykorzystać każda osoba, która poda jego kod przy zapisie na wskazaną konkurencję i spełnia warunki udziału w niej, także sam Kupujący; Kupujący decyduje, komu przekaże kod. Zapisu osoby niepełnoletniej z voucherem dokonuje jej opiekun prawny, na zasadach obowiązujących przy każdym zapisie osoby niepełnoletniej. Voucher jest wykorzystany z chwilą potwierdzenia zapisu, w którym go użyto, i nie odżywa, jeżeli ten zapis zostanie później anulowany. Dopóki zapis z kodem czeka na płatność (np. za produkty dodatkowe), voucher nie wygasa i nie można zwrócić całej jego ceny; jeżeli zapis wygaśnie bez płatności, kodu można użyć ponownie w terminie ważności vouchera.</li>
          <li>Sprzedany voucher rezerwuje jedno miejsce w limicie wskazanej konkurencji do chwili jego wykorzystania, wygaśnięcia albo pełnego zwrotu jego ceny. Voucher niewykorzystany w terminie ważności wygasa, a jego cena nie podlega zwrotowi. Serwis przypomina Kupującemu e-mailem o upływie ważności 7 dni i 2 dni przed nim; przypomnienie, którego termin przypadałby przed zakupem vouchera, nie jest wysyłane.</li>
          <li>Kupującemu nie przysługuje ustawowe prawo odstąpienia od umowy zakupu vouchera, ponieważ dotyczy ona usługi związanej z zawodami sportowymi w oznaczonym dniu (art. 38 ust. 1 pkt 12 ustawy o prawach konsumenta).</li>
          <li>Jeżeli w chwili wpływu płatności nie można wydać vouchera (w konkurencji nie ma wolnego miejsca, konkurencja jest niedostępna, upłynęła data ważności vouchera, sprzedaż się zakończyła, Organizator przesunął zamknięcie zapisów przed datę ważności vouchera zaakceptowaną przy zamówieniu albo zamówienie zostało anulowane), Usługodawca zwraca Kupującemu całą zapłaconą kwotę. O innych zwrotach ceny vouchera decyduje Organizator, do końca dnia poprzedzającego dzień zawodów. Każdy zwrot ceny vouchera, także po jego wykorzystaniu, otrzymuje Kupujący, na rachunek lub instrument, z którego zapłacił, a nie osoba, która z vouchera skorzystała. Pełny zwrot ceny niewykorzystanego vouchera unieważnia go. Zapis dokonany z voucherem zostaje anulowany, gdy Organizator zwróci w całości cenę vouchera i dopłaty do tego zapisu; Uczestnik (przy zapisie osoby niepełnoletniej — jej opiekun prawny) otrzymuje wtedy e-mail o anulowaniu zapisu. Uczestnik, który zapisał się z voucherem, nie otrzymuje zwrotu ceny vouchera, także gdy zrezygnuje ze startu.</li>
          <li>Konkurencję zapisu dokonanego z voucherem można zmienić na zasadach obowiązujących na zawodach. Dopłaca się wtedy kwotę, o jaką opłata startowa nowej konkurencji przewyższa sumę opłaty startowej konkurencji, na którą sprzedano voucher, i dopłat wpłaconych wcześniej za ten zapis, a niezwróconych (obie opłaty startowe według cen z chwili zapisu); jeżeli nie przewyższa, nic się nie dopłaca. Dopłatę wnosi: przy zmianie dokonanej przez Organizatora — osoba, która dokonała zapisu z voucherem (po przekazaniu pakietu — jego obecny posiadacz), a przy zmianie dokonanej przez uczestnika — ten uczestnik (przy zapisie osoby niepełnoletniej — jej opiekun prawny). Przy zmianie na konkurencję tańszą lub bezpłatną różnica nie jest zwracana.</li>
        </ol>
        <p className="mt-3">Ust. 6–12 dotyczą wyłącznie zakupu i wykorzystania voucherów i wiążą osobę, która kupuje voucher, z chwilą ich akceptacji przy zakupie, a osobę, która zapisuje się z voucherem, z chwilą zapisu; nie zmieniają praw ani obowiązków pozostałych Użytkowników.</p>
      </section>

      <section id="tresci" className="mt-8">
        <h2 className="font-display text-2xl uppercase">§6. Treści Użytkowników</h2>
        <ol className="mt-3 list-decimal space-y-2 pl-6">
          <li>Treści bezprawne lub naruszające Regulamin można zgłosić na adres <a href="mailto:lukasz@leszy.run" className="text-apex-yellow underline">lukasz@leszy.run</a>. Zgłoszenie powinno wskazywać treść, jej lokalizację i powód zgłoszenia. Ten adres jest też punktem kontaktowym dla organów i Użytkowników, a korespondencja odbywa się w języku polskim lub angielskim.</li>
          <li>Usługodawca może usunąć treść lub zablokować Konto, jeśli narusza ono prawo lub Regulamin. O takiej decyzji informuje Użytkownika, podając jej uzasadnienie, a Użytkownik może się od niej odwołać w trybie reklamacji.</li>
        </ol>
      </section>

      <section id="bezpieczenstwo-produktow" className="mt-8">
        <h2 className="font-display text-2xl uppercase">§6a. Bezpieczeństwo produktów</h2>
        <ol className="mt-3 list-decimal space-y-2 pl-6">
          <li>Produkty oferowane w Serwisie (np. koszulki) sprzedaje Organizator. Usługodawca nie jest ich sprzedawcą ani producentem.</li>
          <li>Problem z bezpieczeństwem produktu można zgłosić na adres <a href="mailto:lukasz@leszy.run" className="text-apex-yellow underline">lukasz@leszy.run</a>. Jest to punkt kontaktowy w sprawach bezpieczeństwa produktów dla konsumentów i organów nadzoru rynku (art. 22 rozporządzenia (UE) 2023/988).</li>
          <li>Usługodawca rozpatruje zgłoszenie w ciągu 3 dni roboczych od jego otrzymania. Może wstrzymać w Serwisie sprzedaż produktu, który może być niebezpieczny, lub usunąć jego ofertę.</li>
        </ol>
      </section>

      <section id="reklamacje" className="mt-8">
        <h2 className="font-display text-2xl uppercase">§7. Reklamacje</h2>
        <p className="mt-3">Zasady składania i rozpatrywania reklamacji określa <a href="/reklamacje" className="text-apex-yellow underline">Procedura reklamacyjna</a>.</p>
      </section>

      <section id="rozwiazanie" className="mt-8">
        <h2 className="font-display text-2xl uppercase">§8. Rozwiązanie umowy</h2>
        <p className="mt-3">Użytkownik może w każdej chwili usunąć konto przez funkcjonalność „Usuń konto" w sekcji <a href="/profil" className="text-apex-yellow underline">/profil</a>. Usunięcie konta jest nieodwracalne — tego samego adresu email nie da się ponownie wykorzystać do rejestracji.</p>
        <p className="mt-3">Usługodawca może rozwiązać umowę z Użytkownikiem w przypadku rażącego naruszenia Regulaminu, po uprzednim wezwaniu do zaprzestania naruszeń.</p>
      </section>

      <section id="prawo" className="mt-8">
        <h2 className="font-display text-2xl uppercase">§9. Prawo właściwe i sąd właściwy</h2>
        <p className="mt-3">Prawem właściwym dla niniejszego Regulaminu jest prawo polskie. Sądem właściwym jest sąd właściwy miejscowo dla siedziby Usługodawcy, z wyjątkiem Użytkowników będących konsumentami, wobec których sąd właściwy ustala się według przepisów ogólnych.</p>
      </section>

      <section id="postanowienia" className="mt-8">
        <h2 className="font-display text-2xl uppercase">§10. Postanowienia końcowe</h2>
        <p className="mt-3">Regulamin wchodzi w życie z dniem {POLICY_VERSION}. O zmianie Regulaminu Usługodawca informuje Użytkowników komunikatem w Serwisie. Zmiana, która ogranicza prawa Użytkowników albo nakłada na nich nowe obowiązki, wchodzi w życie nie wcześniej niż 14 dni po tym, jak Usługodawca poinformuje o niej Użytkowników także e-mailem; Użytkownik, który jej nie akceptuje, może przed tym terminem usunąć Konto. Inna zmiana, w szczególności dodanie nowej usługi, wchodzi w życie z dniem wejścia w życie wersji Regulaminu, która ją wprowadza.</p>
      </section>
    </article>
  )
}
