# Training App

Aplikacja do planowania treningów z masą własnego ciała. Prowadzi przez serie i przerwy, zapisuje wyniki oraz wyznacza kolejne sesje na podstawie programu, ukończonych ćwiczeń i testów MAX. Projekt zawiera panel WWW i klienta Android korzystające ze wspólnego API. Serwer przechowuje dane każdego konta we własnej bazie SQLite.

**Pompki, podciąganie, przysiady i brzuszki** · prowadzenie serii · timer przerw · testy MAX · wykresy postępów

## Zrzuty ekranu

**WWW · plan na dziś i prowadzenie treningu**

![Widok Dzisiaj w wersji WWW z tygodniowym kalendarzem, planem treningu i pomiarem wagi](docs/screenshots/www-dzisiaj.png)

[Zobacz ekran treningu w ciemnym motywie](docs/screenshots/www-trening.png)

**Android · plan na dziś i logowanie**

<p>
  <img src="docs/screenshots/android-dzisiaj.png" alt="Android – plan na dziś z grafitową kartą treningu i pomarańczowym przyciskiem" width="240">
  <img src="docs/screenshots/android-logowanie.png" alt="Android – ekran logowania" width="240">
</p>

Zrzuty Androida wykonano na emulatorze z przykładowym kontem i lokalnym serwerem.

<details>
<summary>Ekran serii i analityki w poprzednim motywie</summary>

<p>
  <img src="docs/screenshots/android-trening.png" alt="Android – ekran zapisu serii w poprzednim motywie" width="220">
  <img src="docs/screenshots/android-analityka.png" alt="Android – statystyki treningowe w poprzednim motywie" width="220">
</p>

</details>

Zrzuty WWW pochodzą z testów interfejsu na danych demonstracyjnych.

## Uruchomienie WWW

Do demonstracji wystarczy Docker z Compose. Poniższe polecenie uruchamia serwer z katalogu projektu.

```bash
docker compose up --build
```

Otwórz [http://localhost:8090](http://localhost:8090) i wybierz **Zarejestruj się**. Ustaw login o długości od 2 do 40 znaków, używając liter bez polskich znaków, cyfr, kropek, podkreślników lub myślników. Hasło musi mieć od 12 do 128 znaków. Po rejestracji aplikacja zaloguje Cię i utworzy początkowy plan z pustą historią.

`docker compose stop` zatrzymuje aplikację. Po kolejnym uruchomieniu dane nadal są dostępne w wolumenie `training-data`. Compose nasłuchuje na `127.0.0.1:8090`. Jeśli uruchamiasz aplikację na własnym serwerze dla urządzeń spoza hosta, udostępnij ten adres przez swój reverse proxy HTTPS.

### Ubuntu bez Dockera

Wymagany jest Python 3.10 lub nowszy. Skrypt instalacyjny może pobrać Node.js 22, jeśli brakuje go w systemie. Pierwsze uruchomienie wymaga dostępu do internetu.

```bash
./scripts/setup.sh
./scripts/start.sh
```

Otwórz [http://127.0.0.1:8000](http://127.0.0.1:8000). Rejestr i bazy kont powstaną w `data/local/`. Opcjonalne konto właściciela można utworzyć przy pierwszym uruchomieniu, ustawiając `TRAINING_LOGIN_USER` i `TRAINING_LOGIN_PASSWORD` w środowisku serwera. Konto zapisane w istniejącej bazie zachowuje swój login, hasło i historię.

## Scenariusz demonstracyjny

1. Załóż konto `demo-a` w Androidzie lub w WWW. Otwórz **Dzisiaj** i sprawdź ćwiczenia przewidziane do wykonania.
2. Rozpocznij sesję na Androidzie. Zapisz serię, sprawdź odliczanie przerwy i ukończ trening.
3. Zaloguj się do WWW jako `demo-a`. W **Historii** zobaczysz zapis treningu, a w **Planie** termin następnej sesji.
4. W osobnym profilu przeglądarki lub po wylogowaniu załóż konto `demo-b`. Jego historia zaczyna się od zera. Wróć do `demo-a` i sprawdź zapis ponownie.
5. Zapisz przykładową wagę na `demo-a`. W **Wyniki → Analityka** sprawdź kalendarz i pobierz raport PDF dla wybranego okresu.

Zestawy powtórzeń w katalogu `trening/` zawierają dane demonstracyjne. Wyniki, waga i kopie są tworzone podczas korzystania z aplikacji.

## Android

1. Uruchom serwer przez Docker Compose i sprawdź, czy [mobilne API](http://localhost:8090/api/mobile/health) zwraca `ok: true`.
2. W Android Studio otwórz katalog `android-native/`. Ustaw **Gradle JDK 21** i zainstaluj **Android SDK Platform 36** oraz **Build-Tools 36.0.0**. Minimalna wersja aplikacji to Android 8 (API 26).
3. Wybierz emulator i uruchom moduł **app** w wariancie **debug**. Adres `http://10.0.2.2:8090` wskazuje w emulatorze na serwer Compose uruchomiony na komputerze. Użyj tego samego konta co w WWW albo załóż nowe w aplikacji.

Na fizycznym telefonie użyj instancji dostępnej przez HTTPS. W `trainingServerUrl` podaj adres serwera bez ścieżki `/api`.

```bash
cd android-native
./gradlew -PtrainingServerUrl=https://twoj-serwer.example :app:assembleDebug
```

Plik demonstracyjny powstanie w `app/build/outputs/apk/debug/app-debug.apk`.

## Dokumentacja i testy

- Zakres, architektura, endpointy API, synchronizacja i scenariusze testowe. [Dokumentacja projektu](docs/DOKUMENTACJA.md)
- Pliki SQLite, tabele, klucze, diagram powiązań i polecenia do odczytu schematu. [Baza danych](docs/BAZA-DANYCH.md)
- `./scripts/check.sh` uruchamia testy backendu, sprawdzenie TypeScriptu i testy przeglądarkowe. Testy przeglądarkowe wymagają Chrome albo Chromium Playwright.
- Testy Androida można uruchomić w Android Studio lub poleceniem `./gradlew :app:testDebugUnitTest` w katalogu `android-native/`.
- WWW i Android używają fontów Manrope oraz Barlow Condensed. Ich licencje SIL Open Font License są w [katalogu fontów](frontend/src/assets/fonts/).
