# Baza danych Training App

Backend korzysta z **SQLite** przez moduł `sqlite3` Pythona. WWW i Android wysyłają token do FastAPI. Serwer weryfikuje sesję i otwiera bazę zalogowanego konta. Każde konto ma własny plik bazy na tym samym serwerze.

- `app.accounts.sqlite` jest wspólnym rejestrem loginów i identyfikatorów kont. Zawiera też liczniki prób rejestracji.
- `app.db` pozostaje bazą dotychczasowego właściciela. Przy aktualizacji jego dane i aktywne sesje pozostają w tym pliku. Login właściciela jest dopisywany do rejestru.
- Nowe konta dostają własny identyfikator, pustą historię i plan czterech ćwiczeń. Ich pliki są w `app-accounts/<identyfikator>/app.db`, a kopie w sąsiednim podkatalogu `backups`.
- W trybie lokalnym pliki znajdują się pod `data/local/`. W Dockerze cały katalog danych `/app/data` znajduje się w wolumenie Compose.

## Model danych pojedynczego konta

| Tabela | Klucz główny | Dane i ograniczenia |
| --- | --- | --- |
| `user_account` | `id` | Konto, profil, skrót hasła i blokada logowania. `CHECK(id=1)` oznacza jeden profil w pliku danego konta. |
| `auth_sessions` | `token_hash` | Skrót tokenu sesji i termin jej wygaśnięcia. |
| `exercise_state` | `exercise` | Jeden stan na ćwiczenie. Cykl, krok, najbliższa dostępna data i oczekujący test MAX. |
| `workout_sessions` | `id` | Stan sesji, bieżący krok, rewizja, zaplanowany skład i zapisane serie. |
| `training_events` | `id` | Zdarzenia w historii. Wiersz zawiera datę, rodzaj zdarzenia, kod ćwiczenia i serie albo wynik testu MAX. |
| `body_measurements` | `id` | Waga, wzrost i obwód pasa. `UNIQUE(measured_on)` ogranicza zapis do jednego wpisu pomiarowego na datę. |
| `measurement_requests` | `request_id` | Skrót żądania i identyfikator pomiaru, wykorzystywane przy ponawianiu zapisu. |
| `history_corrections` | `id` | Stan przed i po korekcie, jej powód i identyfikatory wpisu oraz kopii. `request_id` jest unikatowy. |
| `app_backups` | `id` | Metadane plików kopii, w tym skrót SHA-256, rozmiar i wynik weryfikacji. |
| `backup_schedule` | `id` | Ostatnia próba i ostatnie udane wykonanie kopii. Jeden wiersz z `id=1`. |

### Powiązania między tabelami

Backend kontroluje poniższe powiązania w logice zapisu. Schemat SQLite nie deklaruje dla nich kluczy obcych.

| Pole | Logiczny odpowiednik |
| --- | --- |
| `training_events.exercise` | `exercise_state.exercise` |
| `measurement_requests.measurement_id` | `body_measurements.id` |
| `history_corrections.event_id` | `training_events.id` |
| `history_corrections.backup_id` | `app_backups.id` |

Wpisy historii nie mają kolumny `session_id`. Sesję i utworzone wpisy wiąże operacja ukończenia w backendzie. Identyfikatory sesji i wpisów historii są lokalne dla bazy konta.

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

Schemat powstaje w [`training_app/main.py`](../training_app/main.py), [`training_app/account.py`](../training_app/account.py) i [`training_app/history_edits.py`](../training_app/history_edits.py). Po uruchomieniu aplikacji można obejrzeć schemat rejestru poleceniem `sqlite3 -readonly data/local/app.accounts.sqlite .schema`. Tabele treningowe można obejrzeć w `data/local/app.db` lub w pliku wybranego konta.
