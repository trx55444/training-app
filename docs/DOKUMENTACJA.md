# Dokumentacja projektu Training App

## 1. Cel i zakres

Training App łączy plan treningowy, prowadzenie sesji i historię wyników. Użytkownik może przejść od wyboru ćwiczeń do zapisu serii bez ręcznego liczenia przerw, a po sesji sprawdzić wynik i następny termin. Kilka osób może założyć konta w jednej instalacji. Każda ma osobny plan, historię, pomiary i kopie.

| Obszar | Funkcje |
| --- | --- |
| Plan | Pompki, podciąganie, przysiady i brzuszki. Cykle, przerwy i terminy kolejnych sesji. |
| Trening | Wpis wyniku każdej serii, odliczanie przerwy, test MAX i wznowienie sesji. |
| Wyniki | Historia treningów, rekordy MAX, wykresy, prognoza do celu programu oraz pomiar wagi. |
| WWW | Edycja profilu i pomiarów, korekta historii, weryfikacja kopii i eksport raportu PDF. |
| Android | Natywny interfejs, przypomnienia oraz sygnał końca przerwy z dźwiękiem i wibracją. |

## 2. Architektura

```mermaid
flowchart TD
    W["Panel WWW · React"] -->|JSON /api| A["Serwer · FastAPI"]
    M["Android · Jetpack Compose"] -->|JSON /api/mobile| A
    A --> P["Reguły treningowe"]
    P --> J["Programy · pliki JSON"]
    A --> D["Dane użytkownika · SQLite"]
```

React i TypeScript odpowiadają za logikę interfejsu przeglądarkowego. Vite buduje zasoby, które FastAPI serwuje pod tym samym adresem co API. Klient Android jest napisany w Kotlinie i korzysta z osobnych tras mobilnych. Oba interfejsy odczytują plan i zapisują do bazy zalogowanego konta. Większość obsługi tras mobilnych używa tych samych funkcji backendu co WWW.

| Katalog lub plik | Odpowiedzialność |
| --- | --- |
| `frontend/src/` | Widoki, nawigacja, formularze, wygląd i zapis stanu sesji w przeglądarce. |
| `training_app/main.py` | Trasy FastAPI, sesje, dobór treningu i obliczanie kolejnego terminu. |
| `training_app/mobile_api.py` | Lista tras dostępnych dla Androida i sprawdzanie sesji konta. |
| `training_app/account.py` | Profil, haszowanie hasła, sesje i pomiary w bazie konta. |
| `training_app/accounts.py` | Rejestr loginów, wybór bazy konta i limit prób rejestracji. |
| `training_app/analytics_report.py` | Agregacja wpisów na potrzeby analityki. |
| `training_app/backups.py` | Kopie SQLite i odtworzenie kontrolne. |
| `trening/` | Wersjonowane pliki JSON z demonstracyjnymi programami. |
| `android-native/` | Ekrany Compose, komunikacja z API, sejf lokalny i powiadomienia. |
| `tests/` | Testy backendu i scenariusze przeglądarkowe z danymi testowymi. |

## 3. Dane i reguły planowania

[Pełny schemat bazy SQLite](BAZA-DANYCH.md) obejmuje wszystkie tabele bieżącej aplikacji oraz ich klucze i powiązania.

| Tabela | Przykładowe informacje |
| --- | --- |
| `exercise_state` | Ćwiczenie, cykl, indeks dnia, termin następnej sesji i stan testu MAX. |
| `workout_sessions` | Skład sesji, bieżąca seria, wersja zapisu, postęp i status sesji. |
| `training_events` | Zapisane serie treningowe i wynik testu MAX. |
| `user_account`, `auth_sessions` | Ustawienia konta i sesje logowania. |
| `body_measurements` | Pomiary z datą i wersją zapisu. |

Definicja dnia w JSON zawiera liczby powtórzeń, czas przerwy między seriami i wymaganą regenerację. Serwer wybiera ćwiczenia dostępne w danym dniu. Po zakończeniu treningu zapisuje wynik i oblicza kolejny termin na podstawie daty ukończenia. Test MAX to pojedyncza próba, której wynik służy do wyboru zakresu kolejnego cyklu.

## 4. API i uwierzytelnianie

FastAPI udostępnia dokumentację OpenAPI pod [`/docs`](http://localhost:8090/docs) przy uruchomieniu w Dockerze. Poniżej są podstawowe trasy potrzebne do demonstracji aplikacji.

| Metoda | WWW | Android | Działanie |
| --- | --- | --- | --- |
| `GET` | `/api/health` | `/api/mobile/health` | Sprawdza działanie serwera. |
| `POST` | `/api/auth/register` | `/api/mobile/auth/register` | Tworzy konto i zwraca `201` wraz z tokenem sesji. |
| `POST` | `/api/auth/login` | `/api/mobile/auth/login` | Sprawdza login i hasło, po czym wydaje token sesji. |
| `POST` | `/api/auth/logout` | `/api/mobile/auth/logout` | Unieważnia bieżącą sesję. |
| `GET` | `/api/plan` | `/api/mobile/plan` | Zwraca plan zalogowanego konta. |
| `POST` | `/api/workout-session/start` | `/api/mobile/workout-session/start` | Tworzy albo zwraca aktywną sesję. |
| `POST` | `/api/workout-session/progress` | `/api/mobile/workout-session/progress` | Zapisuje postęp wraz z oczekiwaną rewizją sesji. |
| `POST` | `/api/workout-session/complete` | `/api/mobile/workout-session/complete` | Zapisuje wynik i zamyka sesję. |
| `GET` | `/api/history` | `/api/mobile/history` | Zwraca historię treningów i testów MAX. |
| `POST` | `/api/profile/measurements` | `/api/mobile/profile/measurements` | Zapisuje pomiar na koncie. |

Sprawdzenie serwera, rejestracja i logowanie są dostępne bez tokenu. Pozostałe wywołania z tabeli wymagają nagłówka `Authorization: Bearer <access_token>`. Brak ważnej sesji zwraca `401`. Kod `409` oznacza konflikt, np. zajęty login albo próbę zapisu starszej rewizji sesji. Kod `429` sygnalizuje przekroczenie limitu prób rejestracji.

Poniższy przykład zakłada konto na lokalnej instalacji Docker. Przy kolejnym uruchomieniu użyj nowego loginu albo zmień trasę na `/api/auth/login`. Polecenie zarejestruje syntetyczne konto i sprawdzi, czy jego historia jest pusta.

```bash
token=$(curl --fail --silent --show-error \
  -H 'Content-Type: application/json' \
  --data '{"username":"demo-api","password":"przykladowe-haslo-1"}' \
  http://localhost:8090/api/auth/register \
  | python3 -c 'import json, sys; print(json.load(sys.stdin)["access_token"])')

curl --fail --silent --show-error \
  -H "Authorization: Bearer $token" \
  http://localhost:8090/api/history
```

Oczekiwany wynik dla nowego konta to `{"items":[]}`. W bazie konta serwer przechowuje skrót hasła i skróty tokenów. Mobilne API obejmuje wybrane funkcje treningowe i pomiarowe. Zarządzanie kopiami oraz zmiana danych logowania są dostępne przez API WWW.

## 5. Przepływ sesji i synchronizacja

1. Start pobiera ćwiczenia przewidziane na dziś i tworzy sesję. Jeśli jest już aktywna sesja, można ją wznowić.
2. Każdy zapis zawiera identyfikator operacji i oczekiwaną wersję sesji. Zapisane serie mają kontrolę zgodności z planem i dotychczasowym postępem.
3. Po chwilowej utracie połączenia klient przechowuje oczekujący zapis. Następny krok staje się dostępny po potwierdzeniu przez serwer. Ponowienie używa identyfikatora tej samej operacji.
4. Gdy na drugim urządzeniu zapisano nowszy postęp albo zakończono tę samą sesję, serwer zwraca `409` przy próbie zapisu starszej rewizji. Użytkownik może wczytać stan serwera. Odrzucony zapis można zachować w lokalnym archiwum klienta.
5. Ukończenie zapisuje rezultaty do historii, aktualizuje plan i zamyka sesję. Ponowienie ukończenia nie tworzy drugiego wpisu.

Rozpoczęcie i potwierdzenie ukończenia sesji wymagają połączenia z serwerem. Bufor lokalny obejmuje rozpoczętą sesję i pozwala zachować oczekujący zapis przy chwilowej przerwie w połączeniu. Czas przerwy jest zapisywany jako termin jej zakończenia, dzięki czemu odświeżenie ekranu nie przedłuża odliczania.

## 6. Uruchomienie i weryfikacja

Instrukcja uruchomienia WWW i Androida znajduje się w [README](../README.md).

| Scenariusz | Oczekiwany wynik |
| --- | --- |
| Pierwsze uruchomienie z pustą bazą | Można założyć konto. Aplikacja tworzy plan i pustą historię. |
| Zapis treningu na Androidzie, potem otwarcie WWW na tym samym koncie | Trening pojawia się w Historii WWW. |
| Otwarcie Historii, Planu i pomiarów na drugim koncie | Widoczne są dane drugiego konta. Po ponownym zalogowaniu na pierwsze konto jego trening nadal jest w Historii. |
| Zapis treningu | Wynik trafia do Historii, a w Planie pojawia się termin kolejnego kroku. |
| Odświeżenie w trakcie sesji | Można wrócić do zapisanej serii i pozostałego czasu przerwy. |
| Ponowienie po przerwaniu połączenia | Identyczna operacja nie dubluje serii ani treningu. |
| Ukończenie w WWW i spóźniona seria z Androida | Serwer odrzuca spóźniony zapis serii, a w historii zostaje jeden wynik. |
| Zapis wagi i eksport | Zmiana pojawia się w Analityce. Eksport tworzy PDF za zakres widoczny na ekranie. |
| Koniec przerwy na Androidzie | Po przyznaniu zgód słychać sygnał i czuć wibrację. Zachowanie przy wygaszonym ekranie zależy także od ustawień systemu. |

Dane testowe są tworzone w tymczasowych bazach albo przez atrapy API. Testy wielokontowości obejmują rejestrację, logowanie dotychczasowego właściciela, rozdzielenie zapisów treningów, pomiarów i kopii oraz zmianę loginu. Testy synchronizacji obejmują ponowienia i konflikt rewizji. Android pozwala zapisać dzisiejszą wagę, a edycja profilu, historii i pomiarów jest dostępna w WWW. [Testy kont](../tests/test_multiple_accounts.py) · [Testy sesji](../tests/test_workout_session.py)
