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
  <img src="docs/screenshots/android-logowanie.png" alt="Android – aktualny ekran logowania" width="240">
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

Wymagany jest Docker z Compose. W katalogu projektu uruchom:

```bash
docker compose up --build
```

Otwórz [http://localhost:8090](http://localhost:8090), wybierz **Zarejestruj się** i ustaw login oraz hasło od 12 do 128 znaków. Każde konto dostaje osobny plan, pustą historię i osobne pomiary. Dane SQLite pozostają w wolumenie Compose po ponownym uruchomieniu.

Na Ubuntu można również uruchomić projekt bez Dockera. Wymagane są Python 3.10+ i Node.js 22+:

```bash
./scripts/setup.sh
./scripts/start.sh
```

Otwórz [http://127.0.0.1:8000](http://127.0.0.1:8000) i zarejestruj konto. Rejestr i bazy kont powstaną w `data/local/`. Pierwsza instalacja zależności wymaga internetu. Jeśli chcesz mieć konto już przy pierwszym uruchomieniu, ustaw własne dane w zmiennych `TRAINING_LOGIN_USER` i `TRAINING_LOGIN_PASSWORD`. Istniejące konto zachowuje dotychczasowe dane logowania i historię.

## Scenariusz demonstracyjny

1. Załóż konto lub zaloguj się i otwórz **Dzisiaj**. Sprawdź ćwiczenia i sugerowane liczby powtórzeń.
2. Rozpocznij sesję. Wpisz liczbę wykonanych powtórzeń, zapisz serię i sprawdź odliczanie. Dokończ pozostałe serie i zapisz trening.
3. Otwórz **Historię**, żeby zobaczyć zapis, a następnie **Plan**, żeby sprawdzić kolejny możliwy termin.
4. Zapisz przykładową wagę. W **Wyniki → Analityka** sprawdź kalendarz i pobierz raport PDF. Prognoza celu wymaga historii kilku testów MAX.

Zestawy powtórzeń w katalogu `trening/` zawierają dane demonstracyjne. Wyniki, waga i kopie są tworzone podczas korzystania z aplikacji.

## Android

W Android Studio otwórz katalog `android-native/`. Projekt wymaga Gradle JDK 21, SDK Platform 36 i Build-Tools 36.0.0. Uruchom serwer przez Docker Compose i wybierz emulator Androida. Wariant debug domyślnie łączy się z `http://10.0.2.2:8090`, czyli adresem komputera hosta widzianym z emulatora. Minimum to Android 8 (API 26). Konto możesz założyć w Androidzie albo zalogować się kontem utworzonym w WWW.

Dla instancji dostępnej przez HTTPS ustaw właściwość Gradle `trainingServerUrl`. Na fizycznym telefonie zainstaluj build debug wskazujący adres HTTPS dostępny z tego urządzenia. Polecenie odpowiadające takiemu buildowi:

```bash
cd android-native
./gradlew -PtrainingServerUrl=https://twoj-serwer.example :app:assembleDebug
```

## Dokumentacja i testy

- [Dokumentacja projektu](docs/DOKUMENTACJA.md) opisuje zakres, architekturę, przepływ sesji i scenariusze testowe.
- [Schemat bazy SQLite](docs/BAZA-DANYCH.md) opisuje tabele, klucze i powiązania oraz pokazuje, gdzie aplikacja zapisuje dane.
- `./scripts/check.sh` uruchamia testy backendu, sprawdzenie TypeScriptu i testy przeglądarkowe. Testy przeglądarkowe wymagają Chrome albo Chromium Playwright.
- Testy Androida można uruchomić w Android Studio lub poleceniem `./gradlew :app:testDebugUnitTest` w katalogu `android-native/`.
- WWW i Android używają fontów Manrope oraz Barlow Condensed. Ich licencje SIL Open Font License są w [katalogu fontów](frontend/src/assets/fonts/).
