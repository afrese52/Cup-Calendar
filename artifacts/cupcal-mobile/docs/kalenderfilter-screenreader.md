# Kalenderfilter mit Screenreadern

## Automatisiert geprüft

Der Bildschirmtest prüft die Kalenderfilter getrennt für Android und iOS. Er kontrolliert die Filterbezeichnung, die Bereiche Terminart, Spielmerkmal und Region, die ausgewählten Zustände sowie die zugänglichen Ansagen nach Auswahl und Zurücksetzen.

Ausgeführt mit:

```sh
pnpm --filter @workspace/cupcal-mobile exec jest --config jest.config.cjs --runInBand --runTestsByPath tests/bookmark-sign-in-prompt.screen.test.tsx -t "Kalenderfilter haben auf"
```

Ergebnis: Beide gezielten Plattformtests bestanden. Jest kann die tatsächliche Sprachausgabe und Fokusbewegung von TalkBack und VoiceOver auf Geräten nicht bestätigen.

## Nach Go Live manuell prüfen

- **Android mit TalkBack:** Filter öffnen, Terminart, Spielmerkmal und Region erreichen, Auswahlzustände und Statusansagen prüfen, Änderungen zurücksetzen und den Fokusweg beobachten.
- **iOS mit VoiceOver:** Dieselben Filterbereiche, Auswahlzustände, Ansagen und den Fokusweg beim Wechsel und Zurücksetzen prüfen.
- Gerät, Betriebssystemversion und Ergebnis für beide Prüfungen dokumentieren.

Echte Geräteprüfungen wurden vor dem Go Live nicht durchgeführt und bleiben bis zur manuellen Nachprüfung unbestätigt.
