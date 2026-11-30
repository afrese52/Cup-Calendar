# Große Schrift auf den Turnierdetails

## Automatisiert geprüft

Der Screen-Test `tests/bookmark-sign-in-prompt.screen.test.tsx` prüft die Turnierdetails getrennt für Android und iOS mit einem kleinen Ansichtsfenster (320 × 480) und `fontScale: 2`.

Für beide Plattformvarianten wird geprüft, dass:

- Titel, Beschreibung und Turnierinformationen dynamische Schriftvergrößerung unterstützen und nicht auf eine feste Zeilenzahl gekürzt werden;
- der Inhalt in einer scrollbar erreichbaren Ansicht bleibt;
- die Speicheraktion einen zugänglichen Namen hat, aktiviert ist und ausgelöst werden kann;
- die Beschriftung der Speicheraktion bei großer Schrift umbrechen kann.

Die gezielten Turnierdetails-Prüfungen wurden auf Android- und iOS-Plattformvarianten ausgeführt mit:

```sh
pnpm --filter @workspace/cupcal-mobile exec jest --config jest.config.cjs --runInBand --runTestsByPath tests/bookmark-sign-in-prompt.screen.test.tsx -t "Turnierdetails|lange Turniernamen|Später.*Turnierdetails"
```

## Grenzen der Prüfung

Die Plattformvarianten werden in Jest geprüft. Eine Bedienung auf echten Android- und iOS-Geräten mit aktivem TalkBack beziehungsweise VoiceOver wurde noch nicht durchgeführt. Diese manuelle Nachprüfung ist gemäß Projektregel für die Zeit nach dem Go Live vorgesehen; tatsächliche Sprachausgabe und Fokusbewegung gelten bis dahin als unbestätigt.
