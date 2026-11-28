# Standortablauf: Geräteprüfung

**Stand:** 28. November 2026  
**Ergebnis:** Die native Geräteprüfung ist noch offen. Es wurden keine Ergebnisse für iOS- oder Android-Systemdialoge vorgetäuscht.

## Bereits geprüft

- Der mobile Vorschau-Workflow startet nach einem Neustart mit dem verwalteten Replit-Expo-Login. Im aktuellen Startprotokoll ist keine abweichende Anmeldesitzung zu sehen.
- Die Expo-JavaScript-Bundles lassen sich für iOS und Android erstellen.
- Alle sieben Tests in `services/deviceRegion.test.mjs` bestehen.
- Der Codepfad öffnet „Automatisch auswählen“ nach der Erklärung mit einer expliziten Berechtigungsabfrage. „Manuell wählen“ ruft die Standortauflösung nicht auf und speichert die manuelle Regionsauswahl. Das Verhalten ist auf Geräten noch nicht verifiziert.
- Die gemeldete iOS-Laufzeitmeldung `ExpoAsset` konnte hier nicht reproduziert werden. `expo-asset` liegt im installierten Abhängigkeitsbaum; ein fehlendes Modul in der nativen Laufzeit ist damit nicht bestätigt.

## Noch nicht geprüft

Es war kein physisches Gerät mit der Vorschau verbunden; auch die Liste der Cloud-Simulatoren war leer. Die Expo-Geräteautomatisierung meldete, dass ein Gerät oder eine Simulator-Sitzung benötigt wird. Daher fehlen weiterhin:

- iOS: Kaltstart mit zurückgesetzter Standortfreigabe, Erklärung vor dem Systemdialog und erfolgreiche automatische Auswahl.
- Android: Kaltstart mit zurückgesetzter Standortfreigabe, Erklärung vor dem Systemdialog und erfolgreiche automatische Auswahl.
- Beide Plattformen: Manuelle Regionswahl ohne Standortabfrage sowie gespeicherte Auswahl nach erzwungenem App-Neustart.

## Umgebungsbefunde

- `expo-doctor` meldet derzeit nicht angeglichene Expo-SDK-Paketversionen sowie eine Schemaabweichung bei `expo.splash`. Beide nativen JavaScript-Bundles werden dennoch erstellt. Es gibt keinen Nachweis, dass diese Befunde den früheren `ExpoAsset`-Fehler verursachen; deshalb wurden keine Paketversionen oder App-Konfiguration geändert.
- Der erfolgreiche CLI-Login nach dem Workflow-Neustart klärt den aktuellen Preview-Start, beweist aber nicht, dass der frühere Gerätelaufzeitfehler behoben ist.

## Erforderlicher nächster Schritt

Die Vorschau muss mit je einem erreichbaren iOS- und Android-Gerät geöffnet und der obige Ablauf wiederholt werden. Für jeden Lauf sind Plattform/OS-Version, Ergebnis der Dialogreihenfolge, manuelle Auswahl nach Neustart und etwaige Laufzeitfehler zu notieren. Erst danach lässt sich der Geräteprüfpunkt abschließen.
