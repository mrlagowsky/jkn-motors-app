# JKN Motors — specyfikacja biznesowa i produktowa aplikacji serwisowej dla klientów

**Wersja:** 1.0 · **Data:** 14.10.2026 · **Język dokumentu i aplikacji:** polski (pl-PL)
**Przeznaczenie:** dokument dla agenta AI (lub zespołu), który zaprojektuje i napisze aplikację serwisową dla klientów firmy JKN Motors.

## 0. Jak czytać ten dokument

Każda informacja ma jeden z trzech znaczników. Agent **nie powinien wymyślać** danych oznaczonych jako brakujące.

| Znacznik | Znaczenie |
|---|---|
| **[FAKT]** | Ustalone z właścicielem lub wynika z istniejących materiałów firmy. Można polegać. |
| **[PROPOZYCJA]** | Rekomendacja autora specyfikacji. Wymaga zatwierdzenia przez właściciela. Agent może przyjąć jako domyślną. |
| **[BRAK]** | Informacji nie ma. Użyj konfigurowalnego pola / zmiennej środowiskowej / placeholdera i dodaj do listy pytań (rozdz. 16). |

Dane maszynowe są w folderze `data/` (JSON), marka w `brand/`. Gdy tekst i JSON się różnią, **obowiązuje ten dokument**.

---

## 1. Podsumowanie dla agenta (TL;DR)

- **Firma:** JKN Motors — „Advanced Automotive Center", warsztat/centrum motoryzacyjne w Dybowie-Kolonii (gmina Radzymin, k. Warszawy), tuż przy trasie S8. Dawniej Kasoku Renovation. **[FAKT]**
- **Dla kogo pracujemy:** właściciele aut premium, sportowych, projektowych i sprowadzanych z USA. Klient wymagający, ceniący przejrzystość i kontrolę. **[FAKT]**
- **Co wyróżnia firmę i musi być widoczne w aplikacji:** raport wideo z diagnozy, wycena przed pracą, zgoda klienta na każdą dodatkową pracę, kontrola jakości przez drugą osobę, dokumentacja foto/wideo etapów. **[FAKT — obietnice marki]**
- **Cel aplikacji:** sprawić, że klient w każdej chwili wie, co dzieje się z jego autem, ile to kosztuje i kiedy je odbierze — bez dzwonienia. Jednocześnie odciążyć zespół (rezerwacje, akceptacje wyceny, powiadomienia). **[PROPOZYCJA]**
- **Forma:** mobile-first PWA dla klienta + panel pracowników (telefon/tablet w hali + komputer w biurze). **[PROPOZYCJA]**
- **MVP (faza 1):** rezerwacja wizyty, garaż klienta (pojazdy), śledzenie zlecenia ze statusami, raport wideo/zdjęcia, akceptacja wyceny online, powiadomienia, historia serwisowa, kontakt. Po stronie firmy: panel przyjęć, zlecenia, elektroniczna karta pracy, wgrywanie wideo/zdjęć, wycena. **[PROPOZYCJA]**
- **Marka:** czerń + czerwień, font Archivo (pochylony, rozszerzony, wersaliki w nagłówkach), trzy czerwone linie „prędkości". Szczegóły w rozdz. 3 i `brand/`. **[FAKT]**
- **Czego nie ma i trzeba zapytać właściciela:** telefon, godziny otwarcia, NIP/dane rejestrowe, cennik, system księgowy, zasady płatności (rozdz. 16). **[BRAK]**

---

## 2. Firma

### 2.1 Dane podstawowe

| Pole | Wartość |
|---|---|
| Nazwa handlowa | **JKN Motors** (zapis: „JKN Motors"; w tekście ciągłym podczas okresu przejściowego: „JKN Motors, dawniej Kasoku Renovation") **[FAKT]** |
| Hasło | **Advanced Automotive Center** **[FAKT]** |
| Adres | Kasztanowa 34, Dybów-Kolonia, gmina Radzymin; „tuż przy trasie S8" **[FAKT]** |
| E-mail | biuro@jknmotors.pl **[FAKT]** |
| Telefon | **[BRAK]** |
| Godziny otwarcia | **[BRAK]** |
| Nazwa prawna, NIP, REGON | **[BRAK]** |
| Strona www | jknmotors.pl (domena z adresu e-mail; potwierdzić, czy wskazuje na stronę) **[BRAK — potwierdzić]** |
| Media | Instagram @jknmotors (dostępność nieweryfikowana); YouTube @KasokuCars (historyczny kanał); Facebook (profil Kasoku Renovation) **[FAKT / częściowo nieweryfikowane]** |

### 2.2 Obiekt

400 m² hali: **4 podnośniki** w hali głównej + **1** w pomieszczeniu blacharskim (wydzielone stanowisko blacharskie), recepcja z kawą i napojami, biuro, pokój socjalny, przebieralnia, magazyn. Posadzka ma czerwone linie wyznaczające stanowiska. **[FAKT]**
→ Konsekwencja dla aplikacji: pojemność terminarza to **5 stanowisk** (4 mechaniczne + 1 blacharskie). **[PROPOZYCJA: model „stanowisko" w danych, patrz rozdz. 9]**

### 2.3 Zespół

Właściciel Kuba, kierownik warsztatu Bartek, mechanik Krzysztof (ok. 20 lat doświadczenia), dwóch asystentów, operator wideo na pełnym etacie. Planowane: **doradca serwisowy** jako pierwszy nowy etat (główny użytkownik panelu przyjęć). **[FAKT]** Nazwiska i telefony: **[BRAK]**. Plik: `data/team.json`.

### 2.4 Historia (do użycia w komunikacji)

Firma wyrosła z garażu i pasji do motoryzacji — wcześniej Kasoku Renovation (renowacje i blacharka aut japońskich, kanał YouTube @KasokuCars; kultura dokumentowania pracy na wideo jest już w firmie). W 2026 r. rebranding na JKN Motors: centrum mechaniczne dla aut premium i z USA, w nowej hali. Własne projekty (m.in. trzy Mazdy MX-5 w oklejeniach: fioletowa, zielona, niebieska) to wizytówka kompetencji. **[FAKT]**

### 2.5 Ceny

Dotychczasowa stawka robocizny: **150 zł netto za godzinę** (cennik z czasów Kasoku Renovation). Plan transformacji rozważa 200 lub 250 zł netto/godz. — **niezatwierdzone**. **[FAKT / BRAK decyzji]**
→ Aplikacja **nie zawiera zaszytych cen**. Stawki, pakiety i ceny usług są konfigurowalne w panelu (rozdz. 7, US-S08).

---

## 3. Marka

### 3.1 Misja, wartości, motto — `data/values.json`

> **Misja:** Misją JKN Motors jest zapewnianie właścicielom samochodów premium i aut z USA opieki mechanicznej na najwyższym poziomie — z precyzją godną ich aut, pełną przejrzystością na każdym etapie i osobistym podejściem, dzięki któremu powierzają nam swoje auta bez obaw.
>
> **Motto zespołu:** Każde auto opuszcza JKN Motors w lepszym stanie, niż do nas przyjechało — a jego właściciel wie dokładnie, dlaczego.

Wartości (propozycja wewnętrzna, używana w komunikacji): **Precyzja** („Robimy dobrze za pierwszym razem. I sprawdzamy dwa razy."), **Przejrzystość** („Widzisz to, co my."), **Pasja**, **Szacunek** („Twoje auto traktujemy jak najcenniejsze w warsztacie."), **Zespół** („Dwie pary oczu widzą więcej."). **[FAKT w komunikacji; formalnie do zatwierdzenia]**

### 3.2 Ton komunikacji

Konkretny, spokojny, pewny siebie; bez przechwałek, bez żargonu bez wyjaśnienia, bez krytykowania innych warsztatów, bez „promocji na wszystko". Zwracamy się do klienta **na „Ty"** w aplikacji (spójnie ze stroną www), uprzejmie i krótko. **[PROPOZYCJA]**

| Używaj | Unikaj |
|---|---|
| „centrum motoryzacyjne", „centrum", „warsztat" | „serwis" jako nazwa firmy (firma jest „centrum"; „aplikacja serwisowa" jako nazwa funkcji jest OK) |
| „renowacje" (usługa antykorozyjna/odtworzeniowa) | „auta projektowe" w znaczeniu renowacji — to osobny temat (modyfikacje) |
| „raport wideo", „wycena przed pracą" | „okazja", „najtaniej", „super promocja" |
| „JKN Motors, dawniej Kasoku Renovation" (okres przejściowy) | mieszanie starej i nowej marki jako dwóch tożsamości |

**Rozróżnienie usług (ważne):** *Renowacje* ≠ *Modyfikacje*. Modyfikacje to często auta projektowe (tuning, budowa projektów), renowacje to odtwarzanie i zabezpieczanie (podwozia, antykorozja, blacharka). **[FAKT — wyraźne życzenie właściciela]**

### 3.3 Logo — `brand/logo/`

Wordmark **JKN** w pochylonym, rozszerzonym kroju Archivo (Black Italic), przecięty trzema poziomymi „liniami prędkości"; z lewej czerwone ogonki linii; pod spodem **MOTORS** (czerwone, rozstrzelone, pochylone) i opcjonalnie hasło **ADVANCED AUTOMOTIVE CENTER** z czerwoną kreską. **[FAKT]**

| Plik (SVG, ten sam nazwany PNG 1600 px) | Kiedy użyć |
|---|---|
| `jkn-logo-pelne-biale` | Główne logo na ciemnym tle (nagłówek aplikacji, ekran ładowania) |
| `jkn-logo-pelne-czarne` | Na jasnym tle (PDF-y, wydruki, faktury) |
| `jkn-logo-pelne-na-czerwonym` | Na czerwonym tle (czerń + biel) |
| `jkn-logo-bez-hasla-*` | Małe rozmiary, gdy hasło byłoby nieczytelne (nagłówki mobilne, stopki e-mail) |
| `jkn-sygnet-*` | Tylko „JKN" + linie, bez MOTORS — ikony, favicon, awatary |

**Zasady:** nie zmieniaj proporcji ani kolorów; nie dodawaj cieni ani obrysów. **[FAKT]** Wersje wektorowe mają litery zamienione na krzywe — nie wymagają fontu. **[FAKT]**
Pole ochronne i minimalne rozmiary: wokół logo zostaw wolne pole min. równe wysokości litery „J"; minimalna szerokość: pełne logo 120 px, bez hasła 96 px, sygnet 48 px; poniżej 120 px zamień pełne logo na wariant „bez hasła". **[PROPOZYCJA]**

**Ikony aplikacji** (`brand/icons/`): `icon-192.png`, `icon-512.png`, `icon-maskable-192.png`, `icon-maskable-512.png` (bezpieczna strefa dla Androida), `icon-512-rounded.png`, `apple-touch-icon-180.png`, `favicon.ico`, `og-image-1200x630.png`, `splash-1242x2688.png`.

### 3.4 Kolory — `brand/brand-tokens.json`, `brand/brand.css`

| Rola | Wartość |
|---|---|
| Czerń marki | `#111111` |
| Czerwień marki | `#C8102E` |
| Czerwień jasna (hover, tekst na ciemnym) | `#E3173A` |
| Tło aplikacji (ciemne) | `#0A0A0B` / `#111113` / `#18181B` |
| Tekst / wyciszony / linie | `#F3F3F1` / `#A6A6AB` / `#2A2A2E` |
| Semantyczne | sukces `#2E9E5B`, ostrzeżenie `#E0A100`, błąd `#E3173A`, info `#3A86FF` |

Czerwień jest **akcentem** (przyciski główne, linie, wyróżnienia), nie tłem całych ekranów. Tekst na czerwonym: biały lub `#111111`. Kontrast min. WCAG AA. Motyw domyślny: **ciemny**; jasny jako opcja (np. dokumenty, wydruki). **[FAKT dla kolorów; PROPOZYCJA dla motywu jasnego]**

### 3.5 Typografia

**Archivo** (licencja SIL OFL — wolno komercyjnie; plik licencji w `brand/fonts/`). Nagłówki ekranów i liczby w statusach: **waga 900, italic, szerokość 125, WERSALIKI, odstęp liter −0,02 em, interlinia 0,92**. Treść: 17 px / 1,6, waga 400. Etykiety pól: 12 px, waga 700, wersaliki, odstęp 0,08 em. Font jest obsługiwany jako zmienny (osie `wght` 100–900, `wdth` 62–125); zawiera polskie znaki. Zawsze podawaj zapasowe fonty systemowe. **[FAKT]**

### 3.6 Motywy graficzne i ruch

- **Trzy czerwone linie prędkości** (szerokości 26/18/10 px, wysokość 3 px, wyrównane do prawej) jako znak rozpoznawczy: przed nagłówkiem sekcji, jako separator, w stanach „ładowanie".
- **Skosy** −12°…−16° (pasy, przejścia).
- **Ruch:** szybkie wejścia, przejście między ekranami = czerwono-czarna „kurtyna" ok. 0,9 s; animacje liczb. **Zawsze** respektuj `prefers-reduced-motion`. Ruch nigdy nie blokuje zadania (np. akceptacji wyceny). **[PROPOZYCJA dla aplikacji; FAKT dla strony www]**
- **Zdjęcia:** rzeczywiste zdjęcia z hali i zespołu (ciemna, filmowa obróbka), bez zdjęć stockowych. Zasłaniaj tablice rejestracyjne klientów. **[FAKT]**

### 3.7 Strona www jako wzorzec wizualny

Istnieje gotowa strona (jeden plik HTML / paczka ZIP) w tym samym stylu: intro, hero ze zdjęciem budynku o zmierzchu, podstrony: Start, Mechanika, Renowacje, Modyfikacje, Auta z USA, Kariera, Kontakt. Aplikacja ma być z nią **spójna wizualnie**, nie identyczna — to narzędzie, więc priorytetem jest czytelność i szybkość, nie efekt „wow". **[PROPOZYCJA]**

---

## 4. Usługi — `data/services.json`

1. **Mechanika:** remonty silników, rozrządy, sprzęgła, zawieszenie, hamulce, układy wydechowe, skrzynie biegów, przeglądy i oleje, diagnostyka komputerowa, naprawy powypadkowe.
2. **Renowacje i antykorozja:** zabezpieczenie podwozia, konserwacja profili zamkniętych, renowacja podwozia z naprawami blacharskimi, pełna renowacja. Proces w 6 krokach: oględziny i wycena → mycie i demontaż → oczyszczanie i regeneracja → naprawy blacharskie → zabezpieczenie → montaż i dokumentacja (foto/wideo z każdego etapu).
3. **Modyfikacje i auta projektowe:** zawieszenia, silnik i osiągi, przygotowanie na tor, budowa projektów.
4. **Auta z USA:** przegląd po imporcie, naprawy, przygotowanie do rejestracji, antykorozja.
5. **Blacharnia** — osobne stanowisko.

**[FAKT]** w zakresie nazw i opisów (zatwierdzone na stronie). Opisy usług dla aut z USA (zwłaszcza „przygotowanie do rejestracji") do potwierdzenia przez właściciela. **[BRAK]**

---

## 5. Proces obsługi klienta i reguły biznesowe — `data/process.json`

### 5.1 Ścieżka klienta (5 kroków) **[FAKT]**

1. **Kontakt i termin** — szybka odpowiedź, konkretna godzina przyjęcia.
2. **Przyjęcie i obchód auta** — wspólne oględziny, zapis stanu, zabezpieczenie wnętrza.
3. **Diagnoza i raport wideo** — pokazujemy, co znaleźliśmy; wycena przed pracą.
4. **Naprawa i kontrola jakości** — druga osoba sprawdza wg listy kontrolnej.
5. **Wydanie auta** — omówienie prac, pokazanie wymienionych części, auto czyste.

### 5.2 Reguły biznesowe, które aplikacja musi egzekwować

| ID | Reguła | Wpływ na aplikację |
|---|---|---|
| R1 | Wycena przed rozpoczęciem prac | Zlecenie nie przechodzi do „Naprawa w toku" bez zaakceptowanej wyceny (wyjątek: pracownik z uprawnieniem zapisuje zgodę ustną z datą i osobą) |
| R2 | Brak dodatkowych prac bez zgody | Dodanie pozycji po akceptacji = nowa „wycena dodatkowa" wymagająca zgody; audit log |
| R3 | Raport wideo z diagnozy | Status „Diagnoza" może zostać zamknięty z raportem wideo (lub z uzasadnieniem braku) |
| R4 | Kontrola drugiej osoby | Przejście do „Gotowe do odbioru" wymaga lista kontrolna wypełniona przez inną osobę niż wykonująca |
| R5 | Klucz dynamometryczny (koła, zawieszenie, hamulce) | Pole potwierdzenia w karcie pracy |
| R6 | Wymienione części pokazywane klientowi | Checkbox przy wydaniu; opcjonalnie zdjęcie części |
| R7 | Zabezpieczenie auta klienta | Checklista przyjęcia (pokrowce / folia na kierownicę / rękawiczki) |
| R8 | Zdjęcia i wideo auta klienta nie są publikowane bez zgody; tablice zasłaniane | Zgoda marketingowa osobno od zgody operacyjnej, domyślnie **NIE** |

---

## 6. Przepływ pracy w firmie i role

### 6.1 Role w systemie **[PROPOZYCJA]**

| Rola | Kto | Uprawnienia (skrót) |
|---|---|---|
| `customer` | klient | Własne pojazdy i zlecenia, akceptacja wyceny, rezerwacje, wiadomości |
| `advisor` | doradca serwisowy | Przyjęcia, zlecenia, wyceny, komunikacja, terminarz |
| `mechanic` | mechanik / asystent | Przypisane zlecenia, karta pracy, wgrywanie zdjęć/wideo, bez cen (konfigurowalne) |
| `media` | operator wideo | Wgrywanie i opisywanie raportów wideo, bez dostępu do cen |
| `manager` | kierownik warsztatu | Wszystko operacyjne + raporty obciążenia |
| `admin` | właściciel | Wszystko, w tym cennik, użytkownicy, eksporty |

### 6.2 Karta pracy mechanika — `data/work-card-template.json`

Obecnie papierowa karta A4, **jedna karta = jedno auto**: nagłówek (marka i model, nr rejestracyjny, nr zlecenia), tabela zadań (min. 12 wierszy: zadanie, „zrobione", „nie zrobione — dlaczego?"), pole uwag, na dole data, imię mechanika, podpis. **[FAKT]** Aplikacja ma ją zastąpić: lista zadań przypisana do zlecenia; zadanie jest **wykonane albo niewykonane z powodem** (brak stanu „puste" przy zamknięciu karty); uwagi; podpis/PIN; możliwość dodania zdjęcia do zadania. **[PROPOZYCJA]**

---

## 7. Aplikacja — zakres funkcjonalny

### 7.1 Cele i miary sukcesu **[PROPOZYCJA — wartości docelowe do zatwierdzenia]**

| Cel | Miara |
|---|---|
| Klient nie musi dzwonić, żeby poznać status | spadek połączeń „co z moim autem?" o ≥ 50% w 3 miesiące |
| Szybka decyzja o wycenie | mediana czasu od wysłania wyceny do decyzji < 4 godz. roboczych |
| Przejrzystość | ≥ 90% zleceń z raportem wideo z diagnozy |
| Rezerwacje online | ≥ 40% nowych wizyt umawianych przez aplikację/stronę |
| Satysfakcja | ocena po wydaniu auta ≥ 4,7/5; prośba o opinię w Google po ocenie 5 |

### 7.2 Persony

- **Marcin, 38 lat, właściciel BMW M / auta z USA** — mało czasu, chce wiedzieć, ile i kiedy; ufa temu, co widzi. Używa telefonu.
- **Ola, 29 lat, entuzjastka (MX-5 / projekt)** — chce śledzić postępy budowy, zdjęcia etapów, lubi szczegóły techniczne.
- **Firma sprowadzająca auta z USA** — kilka aut naraz, potrzebuje listy zleceń, hurtowych akceptacji, faktur zbiorczych (faza 2).
- **Doradca serwisowy** — przyjmuje auta, wycenia, dzwoni; potrzebuje jednego ekranu „co się dzieje dziś".
- **Mechanik w hali** — ręce w rękawiczkach; duże przyciski, jedna ręka, szybkie dodanie zdjęcia/wideo.

### 7.3 Historyjki użytkownika (priorytet: **M** = MVP, **S** = faza 2, **C** = później)

**Klient**

| ID | Historyjka | Kryteria akceptacji | Prio |
|---|---|---|---|
| US-C01 | Jako klient zakładam konto i loguję się | Rejestracja przez e-mail (link/OTP) lub telefon (SMS OTP); brak wymogu hasła; zgody RODO zapisane z datą | M |
| US-C02 | Jako klient dodaję swoje auta do „garażu" | Marka, model, rocznik, nr rej., VIN (opcjonalnie), przebieg, zdjęcie; wiele aut; edycja | M |
| US-C03 | Jako klient umawiam wizytę | Wybór auta, kategorii usługi (z `services.json`), opisu, preferowanych terminów; wolne sloty wg pojemności 5 stanowisk; potwierdzenie e-mail/SMS; możliwość zmiany/anulowania do X godz. przed | M |
| US-C04 | Jako klient widzę status zlecenia | Oś czasu ze statusami (`order-statuses.json`), aktualny status wyróżniony, szacowany termin odbioru, ostatnia aktualizacja | M |
| US-C05 | Jako klient oglądam raport wideo i zdjęcia | Odtwarzacz wideo (mobile, adaptacyjny), galeria zdjęć z podpisami; dostępne tylko dla właściciela zlecenia | M |
| US-C06 | Jako klient akceptuję lub odrzucam wycenę | Pozycje wyceny (robocizna, części, czas), suma netto/brutto, termin ważności; „Akceptuję" / „Odrzucam" / „Mam pytanie"; zapis: kto, kiedy, IP/urządzenie; po akceptacji status → „W naprawie" | M |
| US-C07 | Jako klient akceptuję wycenę dodatkową | Wyraźne odróżnienie od pierwotnej, powód dodatkowych prac, powiązane zdjęcie/wideo | M |
| US-C08 | Jako klient dostaję powiadomienia | Push (PWA), e-mail, opcjonalnie SMS; wybór kanałów; ciche godziny; szablony w rozdz. 8 | M |
| US-C09 | Jako klient piszę do doradcy | Wątek wiadomości przy zleceniu, załączniki (zdjęcia), odpowiedź w godzinach pracy z informacją o czasie odpowiedzi | M |
| US-C10 | Jako klient widzę historię serwisową auta | Lista zrealizowanych zleceń z datami, przebiegiem, zakresem prac, wymienionymi częściami, dokumentami | M |
| US-C11 | Jako klient pobieram dokumenty | Faktura, protokół przyjęcia/wydania, gwarancja na naprawę (PDF) | S |
| US-C12 | Jako klient widzę, kiedy zbliża się przegląd/olej | Przypomnienia wg przebiegu/daty, jednym kliknięciem „Umów" | S |
| US-C13 | Jako klient płacę online | Płatność za zlecenie/zaliczkę | S |
| US-C14 | Jako klient śledzę projekt (renowacja/budowa) | Oś czasu etapów ze zdjęciami (jak „Projekt od środka" na stronie) | S |
| US-C15 | Jako klient oceniam wizytę | Ocena 1–5 + komentarz po wydaniu; przy 5 — prośba o opinię w Google | S |
| US-C16 | Jako klient zamawiam odbiór/dowóz auta | Formularz adresu; (usługa planowana w firmie) | C |

**Panel firmy**

| ID | Historyjka | Kryteria akceptacji | Prio |
|---|---|---|---|
| US-S01 | Doradca widzi „Dzisiaj" | Terminarz po stanowiskach, auta w warsztacie, zlecenia czekające na decyzję klienta, zaległe | M |
| US-S02 | Doradca przyjmuje auto | Wybór/utworzenie klienta i pojazdu, zdjęcia stanu (obchód), checklista zabezpieczeń (R7), przebieg, uwagi klienta, podpis klienta na ekranie | M |
| US-S03 | Doradca tworzy zlecenie | Numer zlecenia generowany, usługi z katalogu, przypisanie stanowiska i mechanika, szacowany termin | M |
| US-S04 | Doradca przygotowuje wycenę | Pozycje: robocizna (godziny × stawka), części (nazwa, ilość, cena), rabat; wersje; wysyłka do klienta; termin ważności | M |
| US-S05 | Mechanik prowadzi kartę pracy | Zadania z listy; „wykonane" / „niewykonane + powód"; zdjęcia; potwierdzenie momentów dokręcenia (R5); działa na telefonie w rękawiczkach | M |
| US-S06 | Operator wideo wgrywa raport | Nagranie z telefonu/kamery → upload (wznawiany) → kompresja → powiązanie ze zleceniem i etapem; opis; publikacja klientowi jednym przyciskiem | M |
| US-S07 | Kontrola jakości | Lista kontrolna wypełniana przez drugą osobę (R4); bez niej blokada statusu „Gotowe" | M |
| US-S08 | Admin konfiguruje katalog i cennik | Usługi, stawki, szablony wiadomości, godziny otwarcia, pojemność stanowisk | M |
| US-S09 | Wydanie auta | Podsumowanie prac, wymienione części (R6), protokół wydania z podpisem, zamknięcie zlecenia, wysłanie prośby o ocenę | M |
| US-S10 | Zespół widzi komunikaty od klientów | Skrzynka wiadomości z przypisaniem do zlecenia, szablony odpowiedzi | M |
| US-S11 | Kierownik widzi obciążenie | Wykres zajętości stanowisk, czas realizacji zleceń, zlecenia z opóźnieniem | S |
| US-S12 | Zarządzanie częściami | Zamówienia, status dostaw, powiązanie z wyceną; integracja z hurtownią | C |
| US-S13 | Integracja księgowa | Eksport/synchronizacja faktur do systemu księgowego | S |
| US-S14 | Kampanie | Przypomnienia sezonowe (np. przed zimą: antykorozja) — tylko za zgodą marketingową | S |

---

## 8. Statusy i powiadomienia

### 8.1 Statusy zlecenia — `data/order-statuses.json` **[PROPOZYCJA]**

`requested` → `scheduled` → `checked_in` → `diagnosing` → `quote_pending` → `in_progress` (⇄ `waiting_parts`, `on_hold`) → `quality_check` → `ready` → `delivered`; poza tym `cancelled`.

Reguły przejść: patrz R1–R4 (rozdz. 5.2). Każda zmiana statusu zapisuje: kto, kiedy, opcjonalny komentarz (audit log) i może wywołać powiadomienie.

### 8.2 Szablony powiadomień (polski, ton jak w rozdz. 3.2) **[PROPOZYCJA]**

| Zdarzenie | Tytuł | Treść |
|---|---|---|
| Termin potwierdzony | „Termin potwierdzony" | „Czekamy na Ciebie {data}, godz. {godzina}, Kasztanowa 34, Dybów-Kolonia (tuż przy S8). Auto: {pojazd}." |
| Przypomnienie (dzień przed) | „Jutro Twoja wizyta" | „Jutro o {godzina} przyjmujemy {pojazd}. Chcesz zmienić termin? Zrobisz to w aplikacji." |
| Auto przyjęte | „Przyjęliśmy Twoje auto" | „{pojazd} jest u nas. Zaczynamy od diagnozy — dostaniesz raport wideo i wycenę przed jakąkolwiek pracą." |
| Raport gotowy | „Raport wideo gotowy" | „Zobacz, co znaleźliśmy w {pojazd}. Wycena czeka na Twoją decyzję." |
| Wycena do akceptacji | „Wycena czeka na Twoją decyzję" | „Koszt: {kwota} zł brutto. Ważna do {data}. Nic nie zrobimy bez Twojej zgody." |
| Wycena dodatkowa | „Potrzebna Twoja zgoda na dodatkową pracę" | „W trakcie naprawy znaleźliśmy: {opis}. Zobacz zdjęcie i zdecyduj. Dopóki nie odpowiesz, tej pracy nie wykonamy." |
| Czekamy na części | „Czekamy na części" | „Do {pojazd} czekamy na: {części}. Przewidywana dostawa: {data}. Damy znać, gdy ruszymy dalej." |
| Gotowe do odbioru | „Twoje auto jest gotowe" | „{pojazd} czeka na Ciebie. Pokażemy Ci wykonane prace i wymienione części. Godziny: {godziny}." |
| Prośba o ocenę | „Jak nam poszło?" | „Zajmie to 10 sekund. Twoja ocena pomaga nam być lepszymi." |

Zasady: nie wysyłaj powiadomień w „ciche godziny"; maks. 1 przypomnienie dziennie na zlecenie; każda wiadomość linkuje bezpośrednio do właściwego ekranu.

---

## 9. Model danych (propozycja)

Typy w skrócie; `id` = UUID; wszystkie tabele mają `created_at`, `updated_at`, `created_by`. Dane osobowe oznaczono **[PII]**.

- **User** — `id`, `role`, `name` [PII], `email` [PII], `phone` [PII], `locale`, `notification_prefs`, `consents[]`.
- **Consent** — `user_id`, `type` (`terms`, `privacy`, `marketing`, `media_use`), `granted`, `timestamp`, `version`, `channel`.
- **Customer** — `user_id`, `type` (`private` / `company`), `company_name`, `nip` [PII/firmowe], `billing_address` [PII].
- **Vehicle** — `customer_id`, `make`, `model`, `year`, `plate` [PII w kontekście], `vin`, `mileage_km`, `origin` (np. `usa`), `notes`, `photos[]`.
- **Bay (stanowisko)** — `id`, `name`, `type` (`mechanical` / `bodywork`), `active` (5 rekordów początkowo).
- **Appointment** — `customer_id`, `vehicle_id`, `service_ids[]`, `requested_slots[]`, `confirmed_slot`, `bay_id`, `status`, `customer_notes`.
- **WorkOrder** — `number`, `customer_id`, `vehicle_id`, `status`, `advisor_id`, `bay_id`, `assigned_mechanic_ids[]`, `intake` (stan, przebieg, zabezpieczenia, podpis), `eta`, `delivered_at`, `delivery` (protokół, części pokazane, podpis).
- **Task (karta pracy)** — `work_order_id`, `no`, `description`, `state` (`open`/`done`/`not_done`), `not_done_reason`, `done_by`, `done_at`, `torque_confirmed`, `media[]`.
- **Quote** — `work_order_id`, `version`, `type` (`initial`/`additional`), `lines[]` (`kind` labor/part/other, `name`, `qty`, `unit_net`, `vat`), `valid_until`, `status` (`draft`/`sent`/`accepted`/`rejected`/`expired`), `decision` (`by`, `at`, `method` app/phone/in_person, `device_info`).
- **MediaAsset** — `work_order_id`, `task_id?`, `type` (`photo`/`video`), `stage`, `caption`, `visible_to_customer`, `marketing_ok`, `uploaded_by`, `storage_key`, `duration`.
- **Message** — `work_order_id`, `sender_id`, `body`, `attachments[]`, `read_at`.
- **QualityCheck** — `work_order_id`, `items[]` (z listy kontrolnej), `checked_by` (≠ wykonawca), `passed`.
- **Document** — `work_order_id`, `type` (`quote_pdf`, `intake_protocol`, `delivery_protocol`, `invoice`, `warranty`), `storage_key`.
- **Review** — `work_order_id`, `rating`, `comment`, `google_prompted`.
- **AuditLog** — `actor_id`, `entity`, `entity_id`, `action`, `before`, `after`, `at`.
- **Settings/Catalog** — usługi, stawki, szablony, godziny otwarcia, ciche godziny.

---

## 10. Ekrany i nawigacja (propozycja)

### 10.1 Aplikacja klienta (mobile-first)

Dolna nawigacja (5): **Start · Moje auta · Zlecenia · Wiadomości · Konto**; główny przycisk: **Umów wizytę**.

1. **Logowanie/rejestracja** — logo pełne białe, jedno pole (e-mail lub telefon), kod OTP.
2. **Start** — karta „Aktywne zlecenie" (status + szacowany termin + wymagana akcja), skrót „Umów wizytę", ostatnie wiadomości, kontakt i dojazd.
3. **Garaż** — lista aut, karta auta (dane, historia serwisowa, zdjęcia, przypomnienia).
4. **Rezerwacja** — kroki: auto → usługa → opis/zdjęcia → termin → potwierdzenie.
5. **Zlecenie** — oś czasu statusów, raport wideo i zdjęcia (galeria), wycena (akceptacja), wiadomości, dokumenty.
6. **Wycena** — pozycje, sumy, przyciski „Akceptuję / Odrzucam / Mam pytanie"; potwierdzenie z podsumowaniem zgody.
7. **Wiadomości** — wątki per zlecenie.
8. **Konto** — dane, zgody, powiadomienia, faktury, wyloguj, usunięcie konta.
9. **Kontakt/dojazd** — adres, telefon, mapa, „Wyznacz trasę" (Google Maps), godziny.

### 10.2 Panel firmy (responsywny: telefon w hali + biurko)

**Dzisiaj** (dashboard) · **Terminarz** (po stanowiskach) · **Zlecenia** (lista/kanban po statusach) · **Zlecenie** (karta: przyjęcie, karta pracy, media, wycena, kontrola jakości, wydanie) · **Klienci i auta** · **Wiadomości** · **Katalog i cennik** · **Ustawienia i użytkownicy** · **Raporty**.
Widok mechanika: tylko „Moje zadania dziś" → karta pracy → dodaj zdjęcie/wideo. Minimalna liczba kroków, duże cele dotykowe (min. 48 px).

### 10.3 UX — zasady

Ekran główny odpowiada na pytanie „co z moim autem?" w 3 sekundy. Jedna główna akcja na ekran. Stany puste i błędy w tonie marki. Bez modalnych pułapek. Odtwarzacz wideo: brak autoplay z dźwiękiem; podgląd na słabym LTE (adaptacyjny strumień). Tryb offline: odczyt ostatnio wyświetlonych zleceń; kolejka uploadu zdjęć w panelu mechanika po powrocie zasięgu.

---

## 11. Wymagania niefunkcjonalne

- **Język:** pl-PL, formaty: data `DD.MM.RRRR`, kwoty `1 234,56 zł`, strefa `Europe/Warsaw`. Architektura gotowa na i18n (EN w przyszłości).
- **Platformy:** aktualne Chrome, Safari (iOS 16+), Edge, Firefox; panel firmy także na tabletach. PWA z instalacją na ekranie głównym; web push na iOS tylko po instalacji PWA — zaplanuj e-mail i SMS jako kanały zapasowe.
- **Wydajność:** pierwszy ekran < 2,5 s na LTE; obrazy responsywne (WebP/AVIF), wideo adaptacyjne (HLS) z miniaturą.
- **Dostępność:** WCAG 2.2 AA; etykiety pól; kontrast; obsługa klawiatury; `prefers-reduced-motion`; teksty alternatywne zdjęć.
- **Bezpieczeństwo:** HTTPS; logowanie bez haseł (OTP/magic link) lub z hasłem + 2FA dla pracowników; role i uprawnienia (RBAC); każdy klient widzi wyłącznie swoje dane; wideo i zdjęcia tylko przez podpisane, wygasające adresy; limit prób; audit log zmian wyceny i statusów; kopie zapasowe i test odtworzenia.
- **RODO i prawo (do potwierdzenia z prawnikiem/IOD):** podstawa przetwarzania dla realizacji zlecenia ≠ zgoda marketingowa (osobne, domyślnie wyłączone); polityka prywatności i regulamin z wersjonowaniem; prawo do wglądu, eksportu i usunięcia danych (z zachowaniem danych wymaganych podatkowo); okres przechowywania wideo/zdjęć — **[BRAK; propozycja: 24 miesiące po zamknięciu zlecenia, potem usunięcie lub archiwum zgodnie z zasadami gwarancji]**; tablice rejestracyjne i VIN traktuj ostrożnie jako dane osobowe; w nagraniach mogą występować głosy/wizerunek pracowników — uwzględnić w informacji dla zespołu; dostawca hostingu/SMS/e-mail w UE lub z odpowiednimi umowami powierzenia.
- **Przechowywanie mediów:** pliki wideo mogą być duże (nagrania z telefonu 1080p/4K): upload wznawialny, transkodowanie po stronie serwera, limity rozmiaru, czyszczenie plików tymczasowych.
- **Monitoring:** logi błędów, alerty o niepowodzeniu wysyłki powiadomień i uploadu wideo.

---

## 12. Integracje

| Integracja | Cel | Prio | Uwagi |
|---|---|---|---|
| E-mail transakcyjny | potwierdzenia, powiadomienia | M | nadawca z domeny jknmotors.pl (SPF/DKIM/DMARC) |
| SMS | kody OTP, przypomnienia | M | dostawca z umową powierzenia |
| Web Push (PWA) | powiadomienia | M | iOS tylko po instalacji PWA |
| Mapy (Google Maps) | dojazd | M | link „Wyznacz trasę" |
| Kalendarz (ICS / Google) | dodanie wizyty do kalendarza | S | |
| Płatności online | zaliczki/płatności | S | [BRAK — dostawca do wyboru] |
| System księgowy / fakturowanie | faktury | S | [BRAK — jaki system; ustalić z księgową, w tym wymagania e-faktur] |
| Hurtownie części | zamówienia | C | |
| Google Business Profile | prośba o opinię | S | |
| Analityka (bez śledzenia ponad potrzeby) | miary sukcesu | S | zgody zgodnie z prawem |

---

## 13. Fazowanie

1. **Faza 0 — Fundament (2–3 tyg.):** konfiguracja projektu, system projektowy z `brand/`, logowanie, role, katalog usług, szkielet panelu.
2. **Faza 1 — MVP (ok. 8–10 tyg.):** US-C01…C10, US-S01…S10 (rozdz. 7). Pilotaż z 5–10 klientami i zespołem w hali.
3. **Faza 2 — Rozszerzenia:** dokumenty i faktury, przypomnienia, projekty z osią etapów, płatności, oceny/opinie, raporty obciążenia, integracja księgowa.
4. **Faza 3 — Optymalizacja:** kampanie sezonowe, części/hurtownie, dowóz/odbiór auta, VIP.

*(Czasy orientacyjne dla jednego zespołu; agent powinien je zweryfikować po doprecyzowaniu stosu technologicznego.)* **[PROPOZYCJA]**

---

## 14. Rekomendacje techniczne (nie narzucone) **[PROPOZYCJA]**

- Jedna baza kodu: **PWA** (np. React/Next.js lub równoważny stos) dla klienta i panelu; osobne role i trasy.
- Baza relacyjna (PostgreSQL), kolejka zadań (transkodowanie wideo, wysyłka powiadomień), magazyn plików kompatybilny z S3 + CDN, HLS dla wideo.
- Generowanie PDF (wycena, protokoły) szablonami w stylu marki (logo czarne na białym tle).
- Wszystkie napisy w plikach tłumaczeń; tokeny marki z `brand/brand-tokens.json`.
- Testy: scenariusze end-to-end dla ścieżki „rezerwacja → przyjęcie → wycena → akceptacja → naprawa → wydanie".
- Kod otwarty na wymianę dostawców (e-mail/SMS/płatności) przez interfejsy.

---

## 15. Ryzyka

| Ryzyko | Ograniczenie |
|---|---|
| Zespół nie zdąży/nie będzie chciał wgrywać wideo | Maksymalnie prosty upload z telefonu; rola `media`; wideo opcjonalne z uzasadnieniem |
| Duże pliki wideo = koszty i wolne ładowanie | Transkodowanie, HLS, limity, retencja |
| Klient nie instaluje PWA / brak push na iOS | E-mail + SMS jako kanały zapasowe |
| Spór o zgodę na dodatkowe prace | Dokładny zapis zgody (kto/kiedy/jak) + audit log |
| RODO (tablice, głosy, wizerunek) | Zgody osobno, zasłanianie, retencja, ocena prawna |
| Zakres rośnie | Trzymać się MVP; reszta jako fazy 2–3 |
| Brak danych firmowych (telefon, godziny, cennik) | Konfigurowalne ustawienia, lista pytań (rozdz. 16) |

---

## 16. Otwarte pytania do właściciela (wypełnić przed startem prac)

1. Telefon kontaktowy i godziny otwarcia (osobno: przyjęcia, odbiory, kontakt telefoniczny).
2. Dane rejestrowe: pełna nazwa prawna, NIP, REGON, adres do faktur, numer konta.
3. Nowy cennik: stawka godzinowa, pakiety (przegląd, olej, rozrząd), czy pokazywać ceny orientacyjne w rezerwacji.
4. Jak liczymy wycenę: wg godzin i części, ryczałt, widełki? Czy część klientów jest bez VAT?
5. Płatności: gotówka/karta/przelew, czy wymagamy zaliczki, czy chcemy płatności online.
6. System księgowy/fakturowy, z którym ma się łączyć aplikacja (lub eksport CSV).
7. Zasady zmiany/anulowania wizyty (do ilu godzin przed, opłaty).
8. Okres przechowywania wideo/zdjęć i zasady gwarancji na naprawy.
9. Czy aplikacja ma być pod nazwą „JKN Motors" w sklepach (App Store/Google Play), czy tylko PWA pod `app.jknmotors.pl` (propozycja subdomeny).
10. Kto w zespole robi nagrania raportów i na jakim sprzęcie; ile zleceń dziennie realnie obsługujemy.
11. Czy doradca serwisowy zostanie zatrudniony przed startem aplikacji (kto prowadzi komunikację).
12. Auta zastępcze / dowóz i odbiór auta — czy oferujemy (planowane) i na jakich zasadach.
13. Konta w social mediach i profil Google Business: aktualne adresy do linków i prośby o opinię.
14. Zgoda na wykorzystanie zdjęć/wideo aut klientów w marketingu: wzór oświadczenia.
15. Wymagana wersja regulaminu i polityki prywatności (kto przygotowuje).

---

## 17. Zawartość paczki

```
SPEC.md                       ← ten dokument
AGENT-PROMPT.md               ← gotowy prompt startowy dla agenta AI
README.md                     ← instrukcja użycia paczki
data/
  business.json               ← dane firmy, obiekt, cennik
  team.json                   ← zespół i proponowane role
  services.json               ← katalog usług
  process.json                ← ścieżka klienta i reguły R1–R8
  order-statuses.json         ← statusy zlecenia (propozycja)
  work-card-template.json     ← szablon karty pracy
  values.json                 ← misja, motto, wartości
brand/
  brand-tokens.json  brand.css
  logo/svg/  logo/png/        ← 8 wariantów logo
  icons/                      ← ikony PWA, favicon, OG, splash
  fonts/                      ← Archivo (woff2) + licencja OFL
```

---

## 18. Słownik

**Zlecenie** — jednostka pracy przy jednym aucie (odpowiada papierowej karcie pracy). **Wycena** — kosztorys prac i części do akceptacji klienta. **Raport wideo** — krótkie nagranie z diagnozy z komentarzem mechanika. **Stanowisko** — miejsce pracy z podnośnikiem (4 mechaniczne + 1 blacharskie). **Sygnet** — „JKN" z liniami prędkości, bez MOTORS. **Renowacja** — odtwarzanie i zabezpieczanie (podwozie, antykorozja, blacharka). **Modyfikacje** — tuning i budowa projektów.
