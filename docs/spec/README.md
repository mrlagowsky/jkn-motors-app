# JKN Motors — paczka dla agenta AI (aplikacja serwisowa)

**Co to jest:** komplet informacji o firmie JKN Motors, jej marce, usługach, procesie pracy i wymaganiach dla aplikacji serwisowej dla klientów (wersja 1.0, 14.10.2026).

## Jak użyć
1. Przekaż agentowi AI **cały folder** (albo ZIP) i wklej mu treść z pliku `AGENT-PROMPT.md`.
2. Główny dokument to `SPEC.md`. Każda informacja ma znacznik: **[FAKT]** (pewne), **[PROPOZYCJA]** (do zatwierdzenia), **[BRAK]** (do uzupełnienia).
3. Zanim agent zacznie kodować, **odpowiedz na pytania z rozdziału 16** (telefon, godziny, dane firmy, cennik, płatności). Dopisz odpowiedzi do `data/business.json` i `SPEC.md`.
4. Agent powinien najpierw pokazać plan i stos technologiczny — zatwierdź go lub zmień.

## Co jest w środku
- `SPEC.md` — specyfikacja biznesowa i produktowa (18 rozdziałów).
- `AGENT-PROMPT.md` — gotowy prompt startowy.
- `data/` — dane w JSON (firma, zespół, usługi, proces i reguły, statusy, karta pracy, wartości).
- `brand/` — logo (SVG i PNG), ikony PWA, favicon, tokeny kolorów i typografii, font Archivo (licencja OFL).

## Czego tu nie ma (celowo)
Telefonu, godzin otwarcia, danych rejestrowych, cennika i zasad płatności — nie zostały jeszcze ustalone, więc nie wpisywano ich „na zgadywanie". To pierwsze rzeczy do uzupełnienia.
