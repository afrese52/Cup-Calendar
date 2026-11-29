# Standortablauf: Geräteprüfung

**Stand:** 29. November 2026
**Ergebnis:** Die native Geräteprüfung ist noch offen. Es wurden keine Ergebnisse für iOS- oder Android-Systemdialoge vorgetäuscht.

## Bereits geprüft

- Der mobile Vorschau-Workflow startet nach einem Neustart mit dem verwalteten Replit-Expo-Login. Im aktuellen Startprotokoll ist keine abweichende Anmeldesitzung zu sehen.
- Die Expo-JavaScript-Bundles lassen sich für iOS und Android erstellen.
- Die Dienstetests prüfen, dass eine bereits abgelehnte Standortfreigabe bei automatischer Initialisierung keine neue Berechtigungsanfrage auslöst.
- Die Bildschirmtests simulieren iOS und Android: Nach einer abgelehnten Standortfreigabe bleibt die manuelle Auswahl erreichbar; ihre Auswahl startet keine weitere Standortauflösung.
- Ein Dienstetest lädt eine manuell gespeicherte Region erneut. Weitere Bildschirmtests prüfen den manuellen Weg bei deaktivierten Standortdiensten und die Wiederherstellung nach erneutem Öffnen.
- `resolveDeviceRegion` prüft die systemweiten Standortdienste vor einer Berechtigungsanfrage. Der Dienstetest bestätigt, dass bei ausgeschalteten Diensten weder eine Berechtigungsanfrage noch eine Positionsabfrage erfolgt.
- Die Bildschirm- und Dienstetests ersetzen keine Prüfung mit systemweit ausgeschalteten Standortdiensten auf echten Geräten.
- Die gemeldete iOS-Laufzeitmeldung `ExpoAsset` konnte hier nicht reproduziert werden. `expo-asset` liegt im installierten Abhängigkeitsbaum; ein fehlendes Modul in der nativen Laufzeit ist damit nicht bestätigt.

## Noch nicht geprüft

Die automatisierten Tests stellen iOS und Android nach, öffnen aber keinen nativen Systemdialog. Auf echten Geräten fehlen weiterhin:

- iOS und Android: CupCal mit bereits abgelehnter Standortfreigabe öffnen, die manuelle Auswahl erreichen und prüfen, dass der manuelle Weg keinen weiteren Systemdialog auslöst.
- Beide Plattformen: Eine Region manuell wählen, CupCal vollständig beenden und neu öffnen; dieselbe Region muss ausgewählt bleiben, ohne eine neue Standortabfrage.
- Beide Plattformen: CupCal mit systemweit ausgeschalteten Standortdiensten öffnen und prüfen, dass keine unnötige Berechtigungsabfrage erscheint.
- Optionaler Kontrolllauf: Mit eingeschalteten Standortdiensten die Einwilligung und automatische Auswahl prüfen.

## Umgebungsbefunde

- `expo-doctor` meldet derzeit nicht angeglichene Expo-SDK-Paketversionen sowie eine Schemaabweichung bei `expo.splash`. Beide nativen JavaScript-Bundles werden dennoch erstellt. Es gibt keinen Nachweis, dass diese Befunde den früheren `ExpoAsset`-Fehler verursachen; deshalb wurden keine Paketversionen oder App-Konfiguration geändert.
- Der erfolgreiche CLI-Login nach dem Workflow-Neustart klärt den aktuellen Preview-Start, beweist aber nicht, dass der frühere Gerätelaufzeitfehler behoben ist.

## Erforderlicher nächster Schritt

Die Vorschau muss auf erreichbaren iOS- und Android-Geräten geprüft werden. Für jeden Lauf sind Plattform/OS-Version, Zustand der Standortfreigabe, sichtbare Erklärung, ausbleibende zusätzliche Berechtigungsabfrage, manuelle Auswahl nach Neustart und etwaige Laufzeitfehler zu notieren. Erst danach ist die Prüfung auf echten Geräten abgeschlossen.
