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
| `training_app/account.py` | Profil, haszowanie hasła, sesje i pomiary w bazie konta. |\n| `training_app/accounts.py` | Rejestr loginów, wybór bazy konta i limit prób rejestracji. |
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

## 4. Przepływ sesji i synchronizacja

1. Start pobiera ćwiczenia przewidziane na dziś i tworzy sesję. Jeśli jest już aktywna sesja, można ją wznowić.
2. Każdy zapis zawiera identyfikator operacji i oczekiwaną wersję sesji. Zapisane serie mają kontrolę zgodności z planem i dotychczasowym postępem.
3. Po chwilowej utracie połączenia klient przechowuje oczekujący zapis. Następny krok staje się dostępny po potwierdzeniu przez serwer. Ponowienie używa identyfikatora tej samej operacji.
4. Gdy drugi klient zdążył zapisać nowszy postęp albo zakończyć sesję, spóźniona seria wywołuje konflikt. Użytkownik może wczytać stan serwera. Telefon zachowuje lokalną kopię wcześniejszego zapisu.
5. Ukończenie zapisuje rezultaty do historii, aktualizuje plan i zamyka sesję. Ponowienie ukończenia nie tworzy drugiego wpisu.

Pełna sesja wymaga dostępu do serwera. Czas przerwy jest zapisywany jako termin jej zakończenia, dzięki czemu odświeżenie ekranu nie przedłuża odliczania.

## 5. Uruchomienie i weryfikacja

Instrukcja uruchomienia WWW i Androida znajduje się w [README](../README.md).

| Scenariusz | Oczekiwany wynik |
| --- | --- |
| Pierwsze uruchomienie z pustą bazą | Można założyć konto. Aplikacja tworzy plan i pustą historię. |
| Dwa konta na jednym serwerze | Treningi, status sesji, pomiary i kopie pozostają dostępne dla konta, na którym powstały. |
| Zapis treningu | Wynik trafia do Historii, a w Planie pojawia się termin kolejnego kroku. |
| Odświeżenie w trakcie sesji | Można wrócić do zapisanej serii i pozostałego czasu przerwy. |
| Ponowienie po przerwaniu połączenia | Identyczna operacja nie dubluje serii ani treningu. |
| Ukończenie w WWW i spóźniona seria z Androida | Serwer odrzuca spóźniony zapis serii, a w historii zostaje jeden wynik. |
| Zapis wagi i eksport | Zmiana pojawia się w Analityce. Eksport tworzy PDF za zakres widoczny na ekranie. |
| Koniec przerwy na Androidzie | Po przyznaniu zgód słychać sygnał i czuć wibrację. Zachowanie przy wygaszonym ekranie zależy także od ustawień systemu. |

Dane testowe są tworzone w tymczasowych bazach albo przez atrapy API. Próba alarmu na fizycznym telefonie pozostaje częścią sprawdzenia urządzenia. Android pozwala zapisać dzisiejszą wagę, a pełna edycja profilu, historii i pomiarów jest dostępna w WWW.
