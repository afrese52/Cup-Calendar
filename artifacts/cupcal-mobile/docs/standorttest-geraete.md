# Standortablauf: Geräteprüfung

**Stand:** 29. November 2026
**Ergebnis:** Die native Geräteprüfung ist noch offen. Es wurden keine Ergebnisse für iOS- oder Android-Systemdialoge vorgetäuscht.

## Bereits geprüft

- Der mobile Vorschau-Workflow startet nach einem Neustart mit dem verwalteten Replit-Expo-Login. Im aktuellen Startprotokoll ist keine abweichende Anmeldesitzung zu sehen.
- Die Expo-JavaScript-Bundles lassen sich für iOS und Android erstellen.
- Alle zwölf Tests in `services/deviceRegion.test.mjs` bestehen.
- Die Bildschirmtests simulieren iOS und Android: Bei deaktivierten Standortdiensten wird der Grund angezeigt, eine manuelle Region gespeichert und nach erneutem Öffnen wiederhergestellt, ohne die Standortauflösung erneut aufzurufen.
- `resolveDeviceRegion` prüft die systemweiten Standortdienste vor einer Berechtigungsanfrage. Der Dienstetest bestätigt, dass bei ausgeschalteten Diensten weder eine Berechtigungsanfrage noch eine Positionsabfrage erfolgt.
- Die Bildschirm- und Dienstetests ersetzen keine Prüfung mit systemweit ausgeschalteten Standortdiensten auf echten Geräten.
- Die gemeldete iOS-Laufzeitmeldung `ExpoAsset` konnte hier nicht reproduziert werden. `expo-asset` liegt im installierten Abhängigkeitsbaum; ein fehlendes Modul in der nativen Laufzeit ist damit nicht bestätigt.

## Noch nicht geprüft

Es ist derzeit keine Cloud-Simulator-Sitzung verfügbar. Die Expo-Geräteautomatisierung meldet außerdem keinen verbundenen Gerätetarget für den lokalen Tunnel. Daher fehlen weiterhin:

- iOS und Android: CupCal mit systemweit ausgeschalteten Standortdiensten öffnen und prüfen, dass keine unnötige Berechtigungsabfrage erscheint.
- Beide Plattformen: Den erklärenden Hinweis prüfen, eine Region manuell wählen und nach erzwungenem App-Neustart dieselbe Auswahl wiederfinden.
- Optionaler Kontrolllauf: Mit eingeschalteten Standortdiensten die Einwilligung und automatische Auswahl prüfen.

## Umgebungsbefunde

- `expo-doctor` meldet derzeit nicht angeglichene Expo-SDK-Paketversionen sowie eine Schemaabweichung bei `expo.splash`. Beide nativen JavaScript-Bundles werden dennoch erstellt. Es gibt keinen Nachweis, dass diese Befunde den früheren `ExpoAsset`-Fehler verursachen; deshalb wurden keine Paketversionen oder App-Konfiguration geändert.
- Der erfolgreiche CLI-Login nach dem Workflow-Neustart klärt den aktuellen Preview-Start, beweist aber nicht, dass der frühere Gerätelaufzeitfehler behoben ist.

## Erforderlicher nächster Schritt

Die Vorschau muss auf erreichbaren iOS- und Android-Geräten mit systemweit ausgeschalteten Standortdiensten geöffnet und der obige Ablauf wiederholt werden. Für jeden Lauf sind Plattform/OS-Version, sichtbare Erklärung, ausbleibende Berechtigungsabfrage, manuelle Auswahl nach Neustart und etwaige Laufzeitfehler zu notieren. Erst danach lässt sich der Geräteprüfpunkt abschließen.
