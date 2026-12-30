import { POLICY_VERSION } from '../lib/policyVersion'

export default function PolitykaPrywatnosci() {
  return (
    <article className="mx-auto max-w-3xl px-4 py-12 text-apex-text">
      <header className="mb-8">
        <h1 className="font-display text-4xl font-extrabold uppercase text-apex-text-bright">Polityka prywatności</h1>
        <p className="mt-2 text-sm text-apex-muted">Wersja {POLICY_VERSION}</p>
      </header>

      <section id="administrator">
        <h2 className="font-display text-2xl uppercase">1. Administrator danych osobowych</h2>
        <p className="mt-3">Wookiee Łukasz Górnicki, ul. Wierzbowa 2, 44-144 Nieborowice, NIP 6292248418, REGON 385416140, prowadzący serwis LESZY.RUN. Kontakt: <a href="mailto:lukasz@leszy.run" className="text-apex-yellow underline">lukasz@leszy.run</a>.</p>
        <p className="mt-3"><strong>LESZY.RUN jest administratorem danych osobowych przetwarzanych w serwisie — niezależnie od tego, czy zostały podane bezpośrednio przy rejestracji konta, czy pozyskane od organizatora biegu przy imporcie listy startowej.</strong> Organizator biegu pozostaje administratorem danych w swoim własnym systemie zapisów, lecz po przekazaniu danych do LESZY.RUN administratorem tych danych w naszej bazie jest wyłącznie LESZY.RUN. Wszelkie wnioski (dostęp, usunięcie, sprostowanie, sprzeciw) należy kierować do <a href="mailto:lukasz@leszy.run" className="text-apex-yellow underline">lukasz@leszy.run</a>.</p>
        <p className="mt-3"><strong>Wyjątek: voucher w prezencie.</strong> Voucher prezentowy na start w zawodach LESZY.RUN sprzedaje w imieniu i na rzecz Organizatora tych zawodów. Administratorem danych zamówienia vouchera (dane Kupującego, okazja, dedykacja, podpis „Od kogo”, akceptacje) jest Organizator, a LESZY.RUN przetwarza je w jego imieniu jako podmiot przetwarzający, na podstawie umowy powierzenia (art. 28 RODO). Administratorem danych konta Kupującego oraz danych o płatnościach i zwrotach jest LESZY.RUN. Organizatora i kontakt do niego podaje strona zawodów.</p>
      </section>

      <section id="zakres" className="mt-8">
        <h2 className="font-display text-2xl uppercase">2. Zakres przetwarzanych danych</h2>
        <ul className="mt-3 list-disc space-y-2 pl-6">
          <li><strong>Konto użytkownika:</strong> email, nazwa użytkownika, nazwa wyświetlana, telefon (opcjonalnie), data urodzenia, płeć, miasto, województwo, klub.</li>
          <li><strong>Uczestnik biegu (zaimportowany przez organizatora):</strong> imię, nazwisko, numer startowy, kategoria, tag RFID, telefon (opcjonalnie), email (opcjonalnie).</li>
          <li><strong>Pomiary czasu:</strong> surowe odczyty bramek, potwierdzenia przejść, obserwacje na punktach kontrolnych, wyniki końcowe.</li>
          <li><strong>Check-in:</strong> potwierdzenie akceptacji regulaminu biegu, znaczniki czasowe, dokumenty wymagane.</li>
          <li><strong>Analityka:</strong> pliki cookie Google Analytics 4 — wyłącznie po wyrażeniu zgody.</li>
          <li><strong>Voucher w prezencie (Kupujący):</strong> imię i nazwisko, adres e-mail i konto Kupującego (zakup wymaga zalogowania albo kodu z e-maila, który loguje do konta lub je zakłada), zawody i konkurencja, kwota, data ważności, okazja, dedykacja (do 120 znaków) i podpis „Od kogo” (do 40 znaków) — tekst wpisany przez Kupującego, który może zawierać dane jego i osoby obdarowanej; akceptacje regulaminu serwisu i oświadczenia „Niewykorzystany wygasa bez zwrotu” (rodzaj, wersja tekstu, data, adres IP, identyfikator przeglądarki); kod vouchera, jego status oraz daty wykorzystania, wygaśnięcia i przypomnień; dane o płatności i zwrotach (kwoty, status, identyfikator transakcji operatora płatności dpay.pl). Danych karty płatniczej ani danych logowania do banku nie otrzymujemy — podajesz je wyłącznie operatorowi płatności.</li>
          <li><strong>Obserwowane biegi (ulubione):</strong> lista biegów oznaczonych gwiazdką, powiązana z kontem użytkownika.</li>
          <li><strong>Akceptacja Regulaminu i polityki prywatności oraz wybór w banerze cookie (użytkownicy zalogowani):</strong> identyfikator konta, decyzja, rodzaj (akceptacja przy pierwszym logowaniu albo wybór w banerze cookie), wersja polityki, data i godzina, adres IP i identyfikator przeglądarki. Wybór w banerze osoby niezalogowanej zapisujemy tylko w jej przeglądarce.</li>
          <li><strong>Zgoda na e-maile marketingowe:</strong> Twoje odpowiedzi na pytanie o zgodę: identyfikator konta, decyzja (zgoda, odmowa albo wycofanie zgody), pełna treść zgody i jej wersja, miejsce, w którym odpowiedź padła (np. ustawienia profilu), oraz data i godzina. Nie zapisujemy przy tym adresu IP ani identyfikatora przeglądarki.</li>
        </ul>
      </section>

      <section id="cele" className="mt-8">
        <h2 className="font-display text-2xl uppercase">3. Cele i podstawy prawne przetwarzania</h2>
        <ul className="mt-3 list-disc space-y-2 pl-6">
          <li><strong>Konto użytkownika:</strong> Art. 6(1)(b) RODO — wykonanie umowy o świadczenie usług elektronicznych.</li>
          <li><strong>Uczestnictwo w biegu (dane od organizatora):</strong> Art. 6(1)(f) RODO — uzasadniony interes LESZY.RUN (świadczenie usługi pomiaru czasu i prowadzenie archiwum sportowego). Uczestnik może w każdej chwili wnieść sprzeciw — wówczas dane zostaną zanonimizowane.</li>
          <li><strong>Pomiary czasu:</strong> Art. 6(1)(f) RODO — uzasadniony interes (integralność i weryfikowalność wyników).</li>
          <li><strong>Wyniki publiczne i archiwum:</strong> Art. 6(1)(f) RODO — uzasadniony interes (archiwum sportowe, transparentność).</li>
          <li><strong>SMS check-in:</strong> Art. 6(1)(b) RODO — wykonanie umowy.</li>
          <li><strong>Analityka:</strong> Art. 6(1)(a) RODO — zgoda wyrażana w banerze cookie.</li>
          <li><strong>Dziennik akceptacji i wyborów w banerze cookie:</strong> Art. 6(1)(f) RODO — uzasadniony interes (wykazanie, że Regulamin został zaakceptowany, a zgoda udzielona, odmówiona lub wycofana).</li>
          <li><strong>Voucher w prezencie:</strong> sprzedaż vouchera w imieniu Organizatora, przyjęcie płatności, wydanie kodu i zarezerwowanie miejsca w konkurencji, wydruk vouchera (PDF tworzony w Twojej przeglądarce), przypomnienia o upływie ważności, zwroty i rozliczenie z Organizatorem — Art. 6(1)(b) RODO (umowa sprzedaży vouchera); przechowywanie dowodów płatności — Art. 6(1)(c) RODO (przepisy podatkowe); dowód akceptacji warunków, w tym warunku „Niewykorzystany wygasa bez zwrotu” — Art. 6(1)(f) RODO (ustalenie, dochodzenie i obrona roszczeń). O niewykorzystanym voucherze przypominamy Ci e-mailem 7 dni i 2 dni przed końcem jego ważności; przypomnienia, którego termin przypadałby przed zakupem, nie wysyłamy. Organizator może dodatkowo wysłać Ci przypomnienie przyciskiem w panelu zawodów, najwyżej raz na 24 godziny dla jednego vouchera; wysyła je serwis na Twój adres e-mail, którego Organizator nie widzi.</li>
          <li><strong>Obserwowane biegi i powiadomienia:</strong> Art. 6(1)(b) RODO — wykonanie umowy (funkcja obserwowania biegów). Lista obserwowanych biegów jest przechowywana na koncie. Bieg, na który zapisujesz przez LESZY.RUN siebie, inną osobę albo swoje dziecko, trafia na nią automatycznie, gdy zgłoszenie zostanie potwierdzone; gwiazdkę możesz zdjąć w każdej chwili. Lista służy do powiadomień w aplikacji oraz do cotygodniowego podsumowania e-mailem o dwóch rodzajach zdarzeń w obserwowanych biegach: ruszyły zapisy (pojawił się link do zapisów) i do końca zapisów zostało 7 dni lub mniej (tego drugiego nie wysyłamy, gdy masz już potwierdzone zgłoszenie na ten bieg w LESZY.RUN albo bieg odwołano). Podsumowanie wysyłamy w poniedziałek i tylko wtedy, gdy od ostatniej wiadomości pojawiło się takie zdarzenie. Jest częścią funkcji obserwowania biegów i od 20 grudnia 2026 r. jest włączone dla każdego konta, także takiego, w którym wcześniej było wyłączone — podstawa: Art. 6(1)(b) RODO. Wyłączysz je linkiem „Wypisz się” w każdej wiadomości, przyciskiem wypisania w programie pocztowym albo w ustawieniach profilu. Jeśli masz ustawiony klub, pozostali członkowie Twojego klubu widzą, które biegi obserwujesz — możesz to wyłączyć w ustawieniach prywatności w swoim profilu. Dane obserwowanych biegów są uwzględniane w eksporcie danych (Art. 15/20) i usuwane przy likwidacji konta (Art. 17).</li>
          <li><strong>E-maile marketingowe:</strong> informacje handlowe i marketingowe o nowościach i usługach LESZY.RUN, o biegach i o ofertach partnerów serwisu — Art. 6(1)(a) RODO w związku z art. 398 ustawy — Prawo komunikacji elektronicznej (zgoda). Wysyłamy je na adres e-mail konta i tylko do osób, których zgoda obowiązuje. Nadawcą jest wyłącznie LESZY.RUN; organizatorzy i partnerzy nie dostają Twojego adresu. Zgoda jest dobrowolna, a jej brak nie wpływa na konto, klub ani zapisy na biegi. Odpowiedzi przechowujemy, aby wykazać, że zgoda została udzielona lub wycofana, i bronić się przed roszczeniami, a odmowę także po to, żeby nie pytać ponownie — Art. 6(1)(f) RODO (uzasadniony interes). Zgoda ta nie dotyczy cotygodniowego podsumowania obserwowanych biegów, które wyłącza się osobno.</li>
        </ul>
      </section>

      <section id="retencja" className="mt-8">
        <h2 className="font-display text-2xl uppercase">4. Okres przechowywania danych</h2>
        <ul className="mt-3 list-disc space-y-2 pl-6">
          <li><strong>Dane konta użytkownika:</strong> bezterminowo, do żądania usunięcia konta.</li>
          <li><strong>Surowe odczyty bramek (gate_events, gate_crossings):</strong> 90 dni po zakończeniu biegu (purge automatyczny).</li>
          <li><strong>Wyniki biegu:</strong> bezterminowo (archiwum). Po usunięciu konta — anonimizowane w wynikach (oznaczone jako „Uczestnik anonimowy").</li>
          <li><strong>Voucher w prezencie:</strong> dedykacja i podpis „Od kogo” — 30 dni po dniu zawodów (czasu polskiego), a w zamówieniu, które wygasło bez płatności lub zostało anulowane — 30 dni po wygaśnięciu lub anulowaniu (usuwane automatycznie). Zamówienie opłacone lub zwrócone, z imieniem i nazwiskiem, adresem e-mail i akceptacjami Kupującego — jak dowody płatności: 5 lat od końca roku kalendarzowego, w którym dokonano płatności. W zamówieniu, które wygasło bez płatności lub zostało anulowane, po 30 dniach usuwamy adres IP i identyfikator przeglądarki akceptacji, a jeżeli nie było żadnej wpłaty — także imię i nazwisko oraz adres e-mail Kupującego. Okazja (wybór z listy) zostaje w zamówieniu.</li>
          <li><strong>Logi zgody (consent_log):</strong> bezterminowo (dowód zgody). Przy usunięciu konta usuwamy z nich adres IP i identyfikator przeglądarki, a zapis pozostaje powiązany tylko z identyfikatorem zanonimizowanego konta.</li>
          <li><strong>Zgoda na e-maile marketingowe:</strong> zapis udzielonej zgody i jej wycofania — do wycofania zgody lub usunięcia konta, a potem jako dowód przez okres przedawnienia roszczeń; zapis odmowy — do usunięcia konta, a potem przez ten sam okres. Po usunięciu konta zapisy są powiązane tylko z identyfikatorem zanonimizowanego konta, bez adresu e-mail.</li>
          <li><strong>Dane analityczne GA4:</strong> 14 miesięcy (konfiguracja Google).</li>
        </ul>
        <p className="mt-3"><strong>Po usunięciu konta na LESZY.RUN, ten sam adres email nie może już zostać użyty do ponownej rejestracji.</strong> Jest to celowa polityka — usunięcie konta jest ostateczne i nieodwracalne.</p>
      </section>

      <section id="odbiorcy" className="mt-8">
        <h2 className="font-display text-2xl uppercase">5. Odbiorcy danych</h2>
        <p className="mt-3">Pełna lista podmiotów przetwarzających dane wraz z linkami do ich umów DPA dostępna jest pod adresem: <a href="/podmioty-przetwarzajace" className="text-apex-yellow underline">/podmioty-przetwarzajace</a>.</p>
        <p className="mt-3">Korzystamy z następujących podmiotów przetwarzających: Supabase, Inc. (baza danych i autentykacja), Vercel, Inc. (hosting), SMSAPI sp. z o.o. (SMS), Twilio Inc. / SendGrid (email transakcyjny, a za zgodą odbiorcy także marketingowy), Google Ireland Ltd. (analityka GA4).</p>
        <p className="mt-3"><strong>Voucher w prezencie.</strong> Organizator zawodów widzi w panelu i w eksporcie CSV sprzedanych voucherów imię i nazwisko Kupującego, zamaskowany kod (tylko jego początek i dwa ostatnie znaki), konkurencję, kwotę, datę zakupu, ważność i status vouchera — nigdy adresu e-mail Kupującego, dedykacji ani podpisu „Od kogo”. Okazja, dedykacja i podpis trafiają wyłącznie na stronę zamówienia Kupującego, do jego e-maili i do PDF vouchera, który Kupujący sam pobiera i przekazuje; osoba obdarowana dostaje to, co Kupujący jej przekaże (PDF zawiera kod, zawody, konkurencję, datę ważności, dedykację i podpis „Od kogo”). Voucher ani Kupujący nie trafiają na listę startową, stronę zawodów ani do wyników. Płatność obsługuje Payments Lab sp. z o.o. (dpay.pl), operator płatności, który dane płatnika przetwarza także jako odrębny administrator.</p>
      </section>

      <section id="prawa" className="mt-8">
        <h2 className="font-display text-2xl uppercase">6. Prawa osoby, której dane dotyczą</h2>
        <ul className="mt-3 list-disc space-y-2 pl-6">
          <li><strong>Prawo dostępu (Art. 15):</strong> przycisk „Pobierz moje dane" w sekcji <a href="/profil" className="text-apex-yellow underline">/profil</a>.</li>
          <li><strong>Prawo sprostowania (Art. 16):</strong> edycja profilu w <a href="/profil" className="text-apex-yellow underline">/profil</a>.</li>
          <li><strong>Prawo usunięcia (Art. 17):</strong> przycisk „Usuń konto" w sekcji <a href="/profil" className="text-apex-yellow underline">/profil</a>.</li>
          <li><strong>Prawo ograniczenia przetwarzania (Art. 18):</strong> kontakt <a href="mailto:lukasz@leszy.run" className="text-apex-yellow underline">lukasz@leszy.run</a>.</li>
          <li><strong>Prawo do przenoszenia danych (Art. 20):</strong> eksport JSON dostępny w <a href="/profil" className="text-apex-yellow underline">/profil</a>.</li>
          <li><strong>Prawo sprzeciwu (Art. 21):</strong> kontakt <a href="mailto:lukasz@leszy.run" className="text-apex-yellow underline">lukasz@leszy.run</a>.</li>
          <li><strong>Cofnięcie zgody:</strong> w każdej chwili. Pliki cookie: link „Zarządzaj cookies" w stopce. E-maile marketingowe: link w każdej takiej wiadomości albo ustawienia profilu w <a href="/profil" className="text-apex-yellow underline">/profil</a>. Cofnięcie zgody nie wpływa na zgodność z prawem przetwarzania, którego dokonano przed jej cofnięciem.</li>
        </ul>
        <p className="mt-3"><strong>Voucher w prezencie.</strong> Eksport danych obejmuje Twoje zamówienia voucherów: konkurencję, kod, ważność, status, okazję, dedykację i podpis „Od kogo” oraz akceptacje (rodzaj, wersja tekstu, data, adres IP, identyfikator przeglądarki). Opłacone vouchery widzisz też na koncie, w „Moich zapisach”, w sekcji „Kupione vouchery” (bez okazji, dedykacji i podpisu). Usunięcie konta anuluje zamówienie vouchera czekające na płatność i usuwa z Twoich zamówień imię i nazwisko, adres e-mail, dedykację i podpis „Od kogo”, a z akceptacji adres IP i identyfikator przeglądarki; kwoty, statusy, identyfikatory transakcji i same akceptacje zostają jako dowody płatności. Opłacony, niewykorzystany voucher pozostaje ważny i nadal zajmuje miejsce w konkurencji — kod jest uprawnieniem na okaziciela, więc osoba, która go ma, nadal może się nim zapisać — ale na usunięty adres nie wysyłamy już potwierdzeń ani przypomnień, także tych od Organizatora. Wnioski dotyczące danych zamówienia vouchera możesz kierować do Organizatora (administratora tych danych) albo na adres <a href="mailto:lukasz@leszy.run" className="text-apex-yellow underline">lukasz@leszy.run</a> — przekażemy je Organizatorowi.</p>
      </section>

      <section id="skarga" className="mt-8">
        <h2 className="font-display text-2xl uppercase">7. Prawo wniesienia skargi do organu nadzorczego</h2>
        <p className="mt-3">Mają Państwo prawo wniesienia skargi do Prezesa Urzędu Ochrony Danych Osobowych (UODO): <a href="https://uodo.gov.pl/pl/p/skargi" className="text-apex-yellow underline" target="_blank" rel="noopener">https://uodo.gov.pl/pl/p/skargi</a>.</p>
      </section>

      <section id="cookies" className="mt-8">
        <h2 className="font-display text-2xl uppercase">8. Pliki cookie</h2>
        <p className="mt-3">Serwis korzysta z dwóch kategorii plików cookie:</p>
        <ul className="mt-3 list-disc space-y-2 pl-6">
          <li><strong>Niezbędne</strong> (np. ustawienia motywu, sesja logowania) — używane bez konieczności wyrażenia zgody, na podstawie Art. 6(1)(f) RODO (działanie serwisu).</li>
          <li><strong>Analityczne</strong> (Google Analytics 4) — używane wyłącznie po wyrażeniu zgody w banerze cookie. Zgoda może być cofnięta w każdej chwili przez link „Zarządzaj cookies" w stopce.</li>
        </ul>
      </section>

      <section id="scrapers" className="mt-8">
        <h2 className="font-display text-2xl uppercase">9. Dane o wydarzeniach biegowych</h2>
        <p className="mt-3">Z publicznie dostępnych stron internetowych organizatorów biegów agregujemy wyłącznie informacje o wydarzeniach (nazwa, data, miejsce, dystanse, link do zapisów). <strong>Nie przetwarzamy danych osobowych organizatorów ani uczestników z tych źródeł.</strong></p>
      </section>

      <section id="zmiany" className="mt-8">
        <h2 className="font-display text-2xl uppercase">10. Zmiany polityki</h2>
        <p className="mt-3">Aktualna wersja polityki: <strong>{POLICY_VERSION}</strong>. Historia zmian dostępna jest w repozytorium publicznym: <a href="https://github.com/derberg/BeepBeep/commits/main/public/src/pages/PolitykaPrywatnosci.jsx" className="text-apex-yellow underline" target="_blank" rel="noopener">GitHub</a>.</p>
        <p className="mt-3">Przy istotnych zmianach polityki użytkownicy zostaną poproszeni o ponowne wyrażenie zgody w banerze cookie.</p>
      </section>

      <section id="kontakt" className="mt-8">
        <h2 className="font-display text-2xl uppercase">11. Kontakt</h2>
        <p className="mt-3">Wszystkie pytania dotyczące przetwarzania danych osobowych: <a href="mailto:lukasz@leszy.run" className="text-apex-yellow underline">lukasz@leszy.run</a>.</p>
      </section>
    </article>
  )
}
