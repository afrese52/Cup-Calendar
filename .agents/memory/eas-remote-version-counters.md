---
name: EAS-Remote-Versionszähler
description: Versionscode-Zähler können auch bei fehlgeschlagenen Android-Store-Builds fortschreiten.
---

Ein EAS-Android-Store-Build kann den Remote-Versionscode erhöhen, bevor
die eigentliche Erstellung des App-Bundles erfolgreich ist. Deshalb kann
ein fehlgeschlagener Build einen Versionscode belegen, ohne dass es ein
Bundle mit diesem Code gibt.

**Why:** Bei CupCal erhöhte EAS den Zähler vor einem Abbruch in der
Expo-Updates-Konfiguration; es entstand dabei kein AAB.

**How to apply:** Vor dem nächsten Store-Build den aktuellen Remote-Zähler
und den aktuellen Play-Trackstand getrennt prüfen. Den nächsten Wert erst
am fertigen AAB bestätigen; fehlgeschlagene Builds nicht als Upload-Artefakt
behandeln.
