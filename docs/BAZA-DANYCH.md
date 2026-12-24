# Baza danych Training App

Backend korzysta z **SQLite** przez moduł `sqlite3` Pythona. WWW i Android przekazują token sesji do FastAPI. Serwer ustala na jego podstawie konto, sprawdza sesję i wykonuje operację w bazie tego konta. Dane treningowe są przypisane do pliku bazy. Identyfikatory sesji i wpisów historii są unikatowe w obrębie tego pliku.

## Pliki i rejestr kont

| Ścieżka w katalogu danych | Zawartość |
| --- | --- |
| `app.accounts.sqlite` | Wspólny rejestr loginów, identyfikatorów kont i prób rejestracji. |
| `app.db` | Baza instalacji sprzed obsługi wielu kont. Dotychczasowy właściciel zachowuje w niej profil, sesje i historię, a jego login jest dopisywany do rejestru. |
| `app-accounts/<identyfikator>/app.db` | Baza utworzona przy rejestracji z początkowym planem i pustą historią. |
| `backups/` lub `app-accounts/<identyfikator>/backups/` | Kopie bazy właściciela lub bazy wybranego konta. |

Lokalnie katalog danych to `data/local/`. W Dockerze wolumen `training-data` jest montowany pod `/app/data`.

| Tabela rejestru | Klucz główny | Dane i ograniczenia |
| --- | --- | --- |
| `accounts` | `account_id` | `login_key` to login znormalizowany bez rozróżniania wielkości liter. `UNIQUE(login_key)` zapobiega rejestracji drugiego konta o takim samym loginie. Nowe identyfikatory kont wyznaczają katalogi w `app-accounts/`. |
| `registration_attempts` | `client` | Licznik prób rejestracji i identyfikator okna czasu dla adresu klienta. |

## Model danych pojedynczego konta

| Tabela | Klucz główny | Dane i ograniczenia |
| --- | --- | --- |
| `user_account` | `id` | Konto, profil, skrót hasła i blokada logowania. `CHECK(id=1)` oznacza jeden profil w pliku danego konta. |
| `auth_sessions` | `token_hash` | Skrót tokenu oraz `expires_at`, czyli termin wygaśnięcia sesji zapisany jako czas Unix. Sesja jest ważna przez 30 dni lub do jej unieważnienia. |
| `exercise_state` | `exercise` | Jeden stan na ćwiczenie. Cykl, krok, najbliższa dostępna data i oczekujący test MAX. |
| `workout_sessions` | `id` | `status`, `current_step_index` i `revision` opisują stan sesji. `payload_json` przechowuje skład treningu, a `progress_json` zapisany postęp. |
| `training_events` | `id` | Zdarzenia w historii. Wiersz zawiera datę, rodzaj zdarzenia, kod ćwiczenia i serie albo wynik testu MAX. |
| `body_measurements` | `id` | Waga, wzrost i obwód pasa. `UNIQUE(measured_on)` ogranicza zapis do jednego wpisu pomiarowego na datę. |
| `measurement_requests` | `request_id` | `request_hash` i `measurement_id` pozwalają rozpoznać ponowienie zapisu i zwrócić istniejący wynik. |
| `history_corrections` | `id` | Stan przed i po korekcie, jej powód, `event_id` oraz `backup_id`. `UNIQUE(request_id)` identyfikuje operację korekty. |
| `app_backups` | `id` | Metadane plików kopii, w tym skrót SHA-256, rozmiar i wynik weryfikacji. |
| `backup_schedule` | `id` | Ostatnia próba i ostatnie udane wykonanie kopii. Jeden wiersz z `id=1`. |

### Powiązania między tabelami

Diagram przedstawia powiązania logiczne kontrolowane w kodzie backendu. W schemacie SQLite te kolumny nie mają deklaracji `FOREIGN KEY`.

```mermaid
erDiagram
    EXERCISE_STATE ||--o{ TRAINING_EVENTS : exercise
    TRAINING_EVENTS ||--o{ HISTORY_CORRECTIONS : event_id
    APP_BACKUPS ||--o{ HISTORY_CORRECTIONS : backup_id
    BODY_MEASUREMENTS ||--o{ MEASUREMENT_REQUESTS : measurement_id
```

| Pole | Logiczny odpowiednik |
| --- | --- |
| `training_events.exercise` | `exercise_state.exercise` |
| `measurement_requests.measurement_id` | `body_measurements.id` |
| `history_corrections.event_id` | `training_events.id` |
| `history_corrections.backup_id` | `app_backups.id` |

Zakończenie sesji wiąże historię z treningiem w transakcji backendu. W `training_events` nie ma osobnej kolumny `session_id`.

### Zapis sesji

```mermaid
flowchart LR
    W["Potwierdzenie ukończenia"] --> K["Kontrola stanu i rewizji"]
    K --> T["Transakcja SQLite"]
    T --> H["Zapis historii i następnego terminu"]
    H --> S["Oznaczenie sesji jako ukończonej"]
```

Skład sesji, postęp i serie są zapisane jako tekst JSON w kolumnach SQLite. Rewizja w `workout_sessions` zabezpiecza przed zapisem starszego postępu. Po potwierdzeniu ukończenia zmiany historii, planu i statusu sesji trafiają do bazy w jednej transakcji.

## Co pozostaje poza bazą

- **Definicje programów** w `trening/*.json` zawierają zakresy cykli, serie i przerwy. SQLite przechowuje etap przechodzenia użytkownika przez program.
- **Oczekujące zapisy klienta** są lokalnie zabezpieczane w przeglądarce albo w szyfrowanej pamięci Androida. Po synchronizacji stan utrwala serwer.
- **Kopie bazy** są osobnymi plikami SQLite. Każde konto widzi kopie własnej bazy i odpowiadające im metadane. Do odtworzenia całej instalacji administrator zabezpiecza cały katalog danych, w tym rejestr kont i podkatalogi użytkowników.

## Odczyt schematu na demonstracji

Po pierwszym lokalnym uruchomieniu i rejestracji konta otwórz terminal w katalogu projektu. Poniższe polecenia wymagają programu `sqlite3`. W drugim poleceniu użyj rzeczywistej nazwy katalogu konta z `data/local/app-accounts/`.

```bash
sqlite3 -readonly data/local/app.accounts.sqlite '.schema'
sqlite3 -readonly data/local/app-accounts/IDENTYFIKATOR/app.db '.schema'
```

Rejestr definiuje [accounts.py](../training_app/accounts.py). Tabele konta tworzą [main.py](../training_app/main.py), [account.py](../training_app/account.py) i [history_edits.py](../training_app/history_edits.py).
