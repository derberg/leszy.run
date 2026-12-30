# Zmiany Polityki prywatności LESZY.RUN — zapisy online

**Status:** projekt do weryfikacji prawnej, nieobowiązujący
**Dotyczy:** www.leszy.run/polityka-prywatnosci (`public/src/pages/PolitykaPrywatnosci.jsx`), wersja `2026-10-28`; także angielska wersja `/privacy-policy` i lista `/podmioty-przetwarzajace`.
**Wejście w życie:** razem ze zmianą Regulaminu serwisu, z podbiciem `POLICY_VERSION`.

Podstawy: art. 12–14 RODO (obowiązek informacyjny), art. 5 ust. 1 lit. a i e RODO (przejrzystość, ograniczenie przechowywania), art. 28 RODO (podmiot przetwarzający).

Poniżej: zmiany w istniejących sekcjach i nowa sekcja 3a. Sekcje niewymienione pozostają bez zmian.

---

## Sekcja 1. Administrator danych osobowych — zmiana

Obecny akapit pogrubiony („LESZY.RUN jest administratorem danych osobowych przetwarzanych w serwisie — niezależnie od tego, czy zostały podane bezpośrednio (…) czy pozyskane od organizatora biegu przy imporcie listy startowej (…)”) **jest sprzeczny** z modelem zapisów online, w którym Organizator jest administratorem, a LESZY.RUN podmiotem przetwarzającym. Proponowane brzmienie:

> LESZY.RUN występuje w dwóch rolach.
>
> **Jako administrator** przetwarza dane: kont użytkowników (także kont zakładanych przy zapisie na zawody), klubów, obserwowanych biegów, płatności w zakresie rozliczeń i obowiązków podatkowych LESZY.RUN, danych przedstawicieli Organizatorów (umowa organizatora, dane do wypłat, rejestr działań w panelu), archiwum wyników [DO WERYFIKACJI] oraz danych uczestników z list startowych zaimportowanych przez organizatorów [DO WERYFIKACJI: czy utrzymać dotychczasowe stanowisko dla importów].
>
> **Jako podmiot przetwarzający** przetwarza dane osób zapisujących się na zawody przez LESZY.RUN w imieniu Organizatora tych zawodów, który jest ich administratorem. Kto jest Organizatorem i jak się z nim skontaktować, podaje strona zawodów i „Informacja o danych” akceptowana przy zapisie. Wnioski dotyczące tych danych kieruj do Organizatora; jeżeli trafią do nas, przekażemy je Organizatorowi w ciągu 7 dni.

## Sekcja 2. Zakres przetwarzanych danych — dodać

> - **Zapis na zawody (w imieniu Organizatora):** imię, nazwisko, data urodzenia, płeć, e-mail, telefon, miejscowość, klub, konkurencja, kategoria wiekowa, nazwa drużyny i kolejność zmian, osoba do kontaktu w nagłych wypadkach (imię i telefon), dane rodzica lub opiekuna osoby niepełnoletniej (imię, nazwisko, e-mail), wybrane produkty dodatkowe, użyty kod rabatowy, akceptacje regulaminów i oświadczeń (data, wersja dokumentu, adres IP, przeglądarka). Pola wyłączone przez Organizatora nie są zbierane.
> - **Płatności:** kwoty, status, identyfikator transakcji operatora płatności, daty płatności i zwrotów. Nie przetwarzamy danych kart płatniczych ani danych logowania do banku — podajesz je wyłącznie operatorowi płatności.
> - **Organizatorzy:** konto osoby akceptującej umowę organizatora (identyfikator profilu), nazwa klubu, data, adres IP, przeglądarka; nazwa, NIP, KRS, adres i rachunek bankowy do wypłat oraz historia ich zmian; rejestr działań w panelu Organizatora (np. zwroty, wiadomości do uczestników).

## Nowa sekcja 3a. Zapisy na zawody i płatności

> **Kto odpowiada za dane z zapisu.** Dane podane przy zapisie na zawody przetwarzamy w imieniu Organizatora zawodów, na podstawie umowy powierzenia (art. 28 RODO). Cele i podstawy prawne określa Organizator w „Informacji o danych”, którą widzisz przed zapisem.
>
> **Konto zakładane przy zapisie.** Kod z e-maila potwierdza zapis i zakłada konto LESZY.RUN (albo loguje do istniejącego). Dane konta przetwarzamy jako administrator na podstawie art. 6 ust. 1 lit. b RODO — umowy o świadczenie usług drogą elektroniczną. Twoje zgłoszenia są widoczne w profilu i są częścią eksportu danych („Pobierz moje dane”).
>
> **Osoby zapisane przez Ciebie.** Gdy zapisujesz inną osobę dorosłą, wysyłamy jej e-mail z prośbą o potwierdzenie regulaminu i z informacją o przetwarzaniu danych (art. 14 RODO). Osobę niepełnoletnią zapisuje rodzic lub opiekun; dziecko nie dostaje od nas wiadomości i nie ma konta.
>
> **Płatności.** Płatności obsługuje Payments Lab sp. z o.o. (dpay.pl), która przetwarza dane płatnika jako odrębny administrator na podstawie własnych obowiązków prawnych. Dane o płatnościach i zwrotach przechowujemy jako administrator: w celu rozliczenia z Organizatorem i wykonania obowiązków podatkowych (art. 6 ust. 1 lit. c RODO) oraz obrony przed roszczeniami (art. 6 ust. 1 lit. f RODO).
>
> **Organizatorzy.** Dane osoby akceptującej umowę organizatora i dane do wypłat przetwarzamy w celu zawarcia i wykonania umowy z Organizatorem (art. 6 ust. 1 lit. b RODO), a rejestr działań w panelu i historię zmian rachunku — w prawnie uzasadnionym interesie (art. 6 ust. 1 lit. f RODO): ochrona środków Organizatorów przed przejęciem konta i rozliczalność.
>
> **Lista startowa.** Publiczna lista startowa pokazuje imię, nazwisko, klub, konkurencję, kategorię wiekową, nazwę drużyny i oznaczenie, czy zgłoszenie jest opłacone, czy czeka na wpłatę. Zgłoszenie nieopłacone w terminie znika z listy. Miejscowości nie publikujemy. Nigdy nie pokazuje daty urodzenia, numeru startowego, e-maila ani telefonu.

## Sekcja 4. Okres przechowywania danych — dodać

> - **Telefon i osoba do kontaktu w nagłych wypadkach z zapisu:** 30 dni po dniu zawodów (w bazie Serwisu automatycznie); na urządzeniach pomiarowych usuwamy je ręcznie po upływie tego terminu [DO UZUPEŁNIENIA: potwierdzić procedurę i termin, DPIA R10].
> - **Zgłoszenie nieopłacone w terminie:** dane osoby — 30 dni po wygaśnięciu.
> - **Pozostałe dane zapisu:** zgodnie z poleceniem Organizatora, domyślnie 5 lat od końca roku kalendarzowego zawodów, jak dane o płatnościach.
> - **Płatności, zwroty, wypłaty i logi operatora płatności:** 5 lat od końca roku kalendarzowego, w którym dokonano płatności.
> - **Akceptacje regulaminów i oświadczeń:** tak długo jak dane zgłoszenia, a jeżeli toczy się spór — do jego zakończenia.
> - **Umowa organizatora, historia rachunku do wypłat, rejestr działań Organizatora:** przez czas trwania umowy i [DO UZUPEŁNIENIA: proponowane 6 lat] po jej rozwiązaniu (przedawnienie roszczeń, art. 118 KC).
> - **Usunięcie konta:** zgłoszenia są anonimizowane, kwoty płatności zostają (rozliczenia i podatki).

## Sekcja 5. Odbiorcy danych — zmiana

Dodać **Payments Lab sp. z o.o. (dpay.pl), Polska** — operator płatności — oraz zdanie:

> Organizator zawodów, na które się zapisujesz, i osoby przez niego upoważnione widzą dane Twojego zgłoszenia w panelu zawodów i mogą je pobrać.

Lista `/podmioty-przetwarzajace` ma ten wiersz od 2026-10-29 (PR #326):

| Podmiot | Lokalizacja | Cel | DPA |
|---|---|---|---|
| Payments Lab sp. z o.o. (dpay.pl) | Polska | Płatności online za zapisy na zawody i ich zwroty (operator płatności, odrębny administrator danych płatności) | Regulamin dpay.pl |

## Sekcja 6. Prawa osoby — dodać

> W sprawie danych z zapisu na zawody administratorem jest Organizator — do niego kieruj wnioski. Pomagamy mu je zrealizować. Eksport danych w profilu obejmuje także Twoje zgłoszenia, zamówienia, akceptacje i przekazania pakietów.

## Voucher w prezencie — wprowadzone w wersji `2026-12-22`

Obowiązująca Polityka (wersja `2026-12-22`, polska i angielska) opisuje już Kupującego voucher prezentowy, zgodnie z ROPA pkt 14a i umową organizatora §4a i §10:

- sekcja 1: akapit „Wyjątek: voucher w prezencie” — Organizator jest administratorem danych zamówienia vouchera, LESZY.RUN podmiotem przetwarzającym (art. 28 RODO); konto Kupującego oraz płatności i zwroty — LESZY.RUN jako administrator;
- sekcja 2: zakres danych Kupującego (imię i nazwisko, e-mail, konto, okazja, dedykacja, podpis „Od kogo”, akceptacje z adresem IP i identyfikatorem przeglądarki, kod, dane płatności przez dpay.pl);
- sekcja 3: podstawy prawne jak w ROPA (art. 6 ust. 1 lit. b, c, f), przypomnienia e-mailem 7 i 2 dni przed końcem ważności i przypomnienie wysyłane przez Organizatora;
- sekcja 4: retencja (dedykacja i podpis 30 dni po zawodach albo po wygaśnięciu lub anulowaniu nieopłaconego zamówienia; zamówienie opłacone z akceptacjami 5 lat jak dowody płatności);
- sekcja 5: co widzi Organizator (imię i nazwisko, zamaskowany kod, status, ważność — nigdy e-mail, dedykacja ani podpis) i obdarowany (to, co Kupujący przekaże w PDF);
- sekcja 6: eksport, „Kupione vouchery” i skutki usunięcia konta (niewykorzystany voucher pozostaje ważny, przypomnienia nie są wysyłane).

Przy wdrożeniu reszty tego projektu akapit z sekcji 1 trzeba połączyć z nowym brzmieniem sekcji 1 (Organizator jako administrator dla wszystkich zapisów), żeby wyjątek nie dublował zasady.

## Zgoda na e-maile marketingowe i dziennik akceptacji — wersja `2027-01-01`

**Status:** wdrażana decyzją właściciela z 30.12.2026 bez czekania na prawnika; punkty z listy „Do weryfikacji” pozostają otwarte.
**Dotyczy:** `PolitykaPrywatnosci.jsx`, `PrivacyPolicy.jsx` (te same zmiany po angielsku), `POLICY_VERSION` 2026-12-31 → 2027-01-01, ROPA pkt 18. Lista `/podmioty-przetwarzajace` bez zmian: SendGrid ma tam cel „Wysyłka wiadomości email”. Treść Regulaminu bez zmian, ale nowa `POLICY_VERSION` zmienia też wersję i datę wyświetlaną w Regulaminie.
**Data wersji:** `POLICY_VERSION` i `SERVICE_REGULAMIN_VERSION` (`supabase/functions/_shared/registration/giftVouchers.js`) ustawia się przy scaleniu na dzień publikacji, obie na tę samą datę.
**Treść zgody** (wersja tekstu `2026-12-30`, `supabase/functions/_shared/marketingConsentText.js`): „Chcę dostawać e-maile o nowościach, biegach i ofertach od LESZY.RUN” i pod spodem: „LESZY.RUN będzie Ci wysyłać e-maile marketingowe: o nowościach i usługach serwisu, o biegach i o ofertach partnerów. Partnerzy nie dostaną Twojego adresu. Zrezygnujesz w każdej chwili linkiem w mailu albo w ustawieniach profilu.” Dalej jest link „Polityka prywatności”. Treść nie wymienia Administratora z nazwy: robi to sekcja 1 Polityki, do której prowadzi link.
**Stan:** ta wersja tylko zbiera zgody; żadna wiadomość marketingowa nie jest jeszcze wysyłana.
**Dziennik akceptacji (`consent_log`):** do tej wersji zapis nie działał (błędny klucz obcy) i tabela na produkcji jest pusta. Dziennik obejmuje więc tylko akceptacje i wybory od wdrożenia tej wersji.

| Sekcja | Obecnie | Nowe brzmienie |
|---|---|---|
| 2 | (brak) | Akceptacja Regulaminu i polityki prywatności oraz wybór w banerze cookie (użytkownicy zalogowani): identyfikator konta, decyzja, rodzaj (akceptacja przy pierwszym logowaniu albo wybór w banerze cookie), wersja polityki, data i godzina, adres IP i identyfikator przeglądarki. Wybór w banerze osoby niezalogowanej zapisujemy tylko w jej przeglądarce. |
| 2 | (brak) | Zgoda na e-maile marketingowe: Twoje odpowiedzi na pytanie o zgodę: identyfikator konta, decyzja (zgoda, odmowa albo wycofanie zgody), pełna treść zgody i jej wersja, miejsce, w którym odpowiedź padła (np. ustawienia profilu), oraz data i godzina. Nie zapisujemy przy tym adresu IP ani identyfikatora przeglądarki. |
| 3 | (brak) | E-maile marketingowe: informacje handlowe i marketingowe o nowościach i usługach LESZY.RUN, o biegach i o ofertach partnerów serwisu — Art. 6(1)(a) RODO w związku z art. 398 ustawy — Prawo komunikacji elektronicznej (zgoda). Wysyłamy je na adres e-mail konta i tylko do osób, których zgoda obowiązuje. Nadawcą jest wyłącznie LESZY.RUN; organizatorzy i partnerzy nie dostają Twojego adresu. Zgoda jest dobrowolna, a jej brak nie wpływa na konto, klub ani zapisy na biegi. Odpowiedzi przechowujemy, aby wykazać, że zgoda została udzielona lub wycofana, i bronić się przed roszczeniami, a odmowę także po to, żeby nie pytać ponownie — Art. 6(1)(f) RODO (uzasadniony interes). Zgoda ta nie dotyczy cotygodniowego podsumowania obserwowanych biegów, które wyłącza się osobno. |
| 4 | (brak) | Zgoda na e-maile marketingowe: zapis udzielonej zgody i jej wycofania — do wycofania zgody lub usunięcia konta, a potem jako dowód przez okres przedawnienia roszczeń; zapis odmowy — do usunięcia konta, a potem przez ten sam okres. Po usunięciu konta zapisy są powiązane tylko z identyfikatorem zanonimizowanego konta, bez adresu e-mail. |
| 3 | (brak) | Dziennik akceptacji i wyborów w banerze cookie: Art. 6(1)(f) RODO — uzasadniony interes (wykazanie, że Regulamin został zaakceptowany, a zgoda udzielona, odmówiona lub wycofana). |
| 4 | Logi zgody (consent_log): bezterminowo (dowód zgody). | Logi zgody (consent_log): bezterminowo (dowód zgody). Przy usunięciu konta usuwamy z nich adres IP i identyfikator przeglądarki, a zapis pozostaje powiązany tylko z identyfikatorem zanonimizowanego konta. |
| 5 | Twilio Inc. / SendGrid (email transakcyjny) | Twilio Inc. / SendGrid (email transakcyjny, a za zgodą odbiorcy także marketingowy) |
| 6 | Cofnięcie zgody: link „Zarządzaj cookies" w stopce w każdej chwili. | Cofnięcie zgody: w każdej chwili. Pliki cookie: link „Zarządzaj cookies" w stopce. E-maile marketingowe: link w każdej takiej wiadomości albo ustawienia profilu w /profil. Cofnięcie zgody nie wpływa na zgodność z prawem przetwarzania, którego dokonano przed jej cofnięciem. |
| Wersja | 2026-12-31 | 2027-01-01 |

Do potwierdzenia: pkt 8–12 listy „Do weryfikacji”.

## Treść zgody marketingowej — wersja tekstu `2026-12-31`

**Status:** treść zatwierdzona przez właściciela 30.12.2026; punkty 9 i 11 z listy „Do weryfikacji” pozostają otwarte.
**Dotyczy:** `supabase/functions/_shared/marketingConsentText.js`, ROPA pkt 18 (nowe miejsce odpowiedzi: profil). Polityka i `POLICY_VERSION` bez zmian: sekcja 3 opisuje cele, a sekcja 2 podaje miejsce odpowiedzi jako przykład („np. ustawienia profilu”).
**Miejsca:** karta z pytaniem i dwoma przyciskami jest po zapisie na bieg i, od tej wersji, na górze profilu; pole wyboru jest przy pierwszym logowaniu i w ustawieniach. Rejestr zapisuje treść pokazaną w danym miejscu. Zgody udzielone na tekst `2026-12-30` zachowują swoją treść.

| Element | Było (`2026-12-30`) | Jest (`2026-12-31`) |
|---|---|---|
| Karta: nagłówek | Chcę dostawać e-maile o nowościach, biegach i ofertach od LESZY.RUN (nieobowiązkowe) | Chcesz dostawać maile o nowościach, biegach i ofertach od LESZY.RUN? |
| Karta: przyciski | Zgadzam się / Nie, dziękuję | Tak, chcę / Nie, dziękuję |
| Pole wyboru | Chcę dostawać e-maile o nowościach, biegach i ofertach od LESZY.RUN (nieobowiązkowe) | Chcę dostawać maile o nowościach, biegach i ofertach od LESZY.RUN (nieobowiązkowe) |
| Treść pod spodem | LESZY.RUN będzie Ci wysyłać e-maile marketingowe: o nowościach i usługach serwisu, o biegach i o ofertach partnerów. Partnerzy nie dostaną Twojego adresu. Zrezygnujesz w każdej chwili linkiem w mailu albo w ustawieniach profilu. | Partnerzy nie dostaną Twojego adresu. Zrezygnujesz w każdej chwili. |
| Link | Polityka prywatności | Polityka prywatności |

## Treść zgody marketingowej — wersja tekstu `2027-01-01`

**Status:** treść zatwierdzona przez właściciela 30.12.2026.
**Dotyczy:** `supabase/functions/_shared/marketingConsentText.js`, tylko karta (po zapisie na bieg i na górze profilu). Pole wyboru, Polityka i `POLICY_VERSION` bez zmian. Zgody udzielone na wcześniejszy tekst zachowują swoją treść. Zakaz wysyłania ofert partnerów (pkt 9 listy „Do weryfikacji”) dotyczy też tej wersji.

| Element | Było (`2026-12-31`) | Jest (`2027-01-01`) |
|---|---|---|
| Karta: treść pod pytaniem | Partnerzy nie dostaną Twojego adresu. Zrezygnujesz w każdej chwili. | Partnerzy nie dostaną Twojego adresu. Zrezygnujesz w każdej chwili. To coś innego niż cotygodniowe podsumowanie obserwowanych biegów. |

---

## Do weryfikacji

1. **Sprzeczność ról.** Obecna Polityka (sekcja 1) i ROPA („Rola Leszy.run”) mówią, że LESZY.RUN jest jedynym administratorem danych uczestników, także z importów, i nie ma relacji powierzenia z organizatorami. Zapisy online zakładają powierzenie. Trzeba wybrać jeden model dla zapisów i świadomie zdecydować, czy importy zostają przy dotychczasowym (dwa modele w jednym serwisie są dopuszczalne, ale muszą być jasno rozdzielone).
2. **Archiwum wyników** — czy LESZY.RUN może być administratorem wyników z zawodów, przy których działał jako podmiot przetwarzający (art. 28 ust. 10 RODO).
3. **dpay jako odrębny administrator** — potwierdzić na podstawie regulaminu i umowy Payments Lab.
4. **Status płatności na publicznej liście startowej** — minimalizacja danych (art. 5 ust. 1 lit. c RODO); zob. DPIA.
5. **Termin 7 dni na przekazanie wniosku Organizatorowi** — spójny z umową organizatora §10 ust. 12.
6. **Wersja angielska** `/privacy-policy` musi dostać te same zmiany.
7. **Okresy retencji** 30 dni, 5 lat i 6 lat (proponowane dla umowy organizatora) wymagają potwierdzenia.
8. **Dowód zgody marketingowej** — czy „okres przedawnienia roszczeń” po wycofaniu zgody lub usunięciu konta jest właściwym okresem i jak go liczyć (konkretna liczba lat); to samo dla zapisu odmowy. Automatyczne usuwanie nie jest wdrożone.
9. **„Partnerzy serwisu” w treści zgody** — czy ogólne określenie, bez listy nazw i branż, jest wystarczająco konkretne dla zgody z art. 6 ust. 1 lit. a RODO i art. 398 Prawa komunikacji elektronicznej. Od wersji tekstu `2026-12-31` treść zgody mówi tylko o „ofertach od LESZY.RUN” i o tym, że partnerzy nie dostaną adresu; że chodzi także o oferty partnerów, wprost mówi dopiero sekcja 3 Polityki, do której prowadzi link. Czy zgoda obejmuje wtedy oferty partnerów. Decyzja właściciela z 30.12.2026: treść zostaje bez wzmianki o ofertach partnerów; do wyjaśnienia tego punktu nie wysyłamy ofert partnerów na podstawie tej wersji.
10. **Kwalifikacja cotygodniowego podsumowania** — czy podsumowanie obserwowanych biegów jest informacją handlową lub marketingiem bezpośrednim w rozumieniu art. 398 Prawa komunikacji elektronicznej (zob. wyrok TSUE C-654/23) i czy podstawa z art. 6 ust. 1 lit. b RODO wystarcza. Polityka tego nie rozstrzyga: mówi tylko, że zgoda marketingowa go nie dotyczy.
11. **Administrator w treści zgody marketingowej** — treść zgody wymienia tylko nazwę serwisu LESZY.RUN, a Administratora (Wookiee Łukasz Górnicki) wskazuje dopiero sekcja 1 Polityki prywatności, do której prowadzi link przy zgodzie. Czy to wystarcza, żeby zgoda była świadoma (motyw 42 RODO: osoba powinna znać co najmniej tożsamość administratora i cele) i spełniała wymagania art. 398 Prawa komunikacji elektronicznej.
12. **Podstawa prawna dziennika akceptacji (`consent_log`)** — Polityka (sekcja 3) i ROPA (pkt 1) przyjmują Art. 6(1)(f) RODO (wykazanie akceptacji i zgody), także dla adresu IP i identyfikatora przeglądarki. Czy to właściwa podstawa i czy przechowywanie bezterminowe jest uzasadnione.
