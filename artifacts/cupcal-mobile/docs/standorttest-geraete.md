# Standortablauf: Geräteprüfung

**Stand:** 6. Dezember 2026
**Ergebnis:** Die native Geräteprüfung ist weiterhin offen. Es wurden keine Ergebnisse für iOS- oder Android-Systemdialoge vorgetäuscht.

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

## Android-Geräteversuch am 6. Dezember 2026

- **Gerät:** keines erreichbar; Expo meldete bei beiden verfügbaren Geräteverbindungen, dass ein Geräte-Ziel fehlt.
- **Android-Version:** nicht ermittelbar, da kein Android-Gerät verbunden war. Die Liste verfügbarer Android-Cloudsimulatoren war leer.
- **App-Start und Laufzeitfehler:** auf einem Android-Gerät nicht geprüft.
- **Erklärung vor dem nativen Berechtigungsdialog und „Automatisch auswählen“:** auf Android nicht geprüft; es wurde kein nativer Dialog geöffnet.
- **„Manuell wählen“, keine Standortabfrage und Auswahl nach erzwungenem Neustart:** auf einem echten Gerät nicht geprüft.
- Die Dienstetests für `deviceRegion` bestanden (13 Tests). Die gezielten Bildschirmtests zur Erklärung, Zustimmung und manuellen Regionswahl bestanden (4 Tests); sie verwenden simulierte Plattformen und ersetzen den nativen Android-Test nicht.
- Die Bildschirmtests benötigen einen `QueryClientProvider`; dieser wurde ergänzt, damit die gezielten Regionstests tatsächlich ausführbar sind.
- Die mobile Typprüfung bleibt wegen unabhängiger Fehler in `tests/confirm.screen.test.tsx` und `tests/settings.screen.test.tsx` rot. Die Standorttests selbst waren davon nicht betroffen.

## iPhone-Versuch am 6. Dezember 2026

- **Gerät und iOS-Version:** nicht ermittelbar; beide verfügbaren Expo-Geräteverbindungen meldeten, dass kein Gerät verbunden ist.
- **Cloudsimulator:** keine iOS-Sitzung vorhanden. Es wurde kein kostenpflichtiger Simulator gestartet.
- **App-Start und Laufzeitfehler, einschließlich `ExpoAsset`:** auf einem iPhone nicht geprüft. `expo-asset` 58.0.20 ist im installierten Abhängigkeitsbaum vorhanden; das bestätigt nicht, dass das native Modul auf einem iPhone startet.
- **Erklärung vor dem nativen Standortdialog und „Automatisch auswählen“:** auf iOS-Hardware nicht geprüft. Der Bildschirmtest bestätigt nur, dass die Erklärung vor dem simulierten Berechtigungsaufruf angezeigt wird.
- **„Manuell wählen“, keine Standortabfrage und Neustart:** auf einem iPhone nicht geprüft. Automatisierte Bildschirmtests bestätigen den manuellen Weg und die Wiederherstellung nach erneutem Öffnen der Ansicht, aber keinen erzwungenen App-Neustart.
- Die Dienstetests für `deviceRegion` bestanden (13 Tests). Die gezielten Bildschirmtests zur Erklärung und manuellen Auswahl bestanden (3 Tests); die Tests nach abgelehnter Freigabe bestanden auf simuliertem iOS und Android (4 Tests).

## Erforderlicher nächster Schritt

Für den offenen iOS-Lauf muss ein echtes iPhone mit Expo verbunden und die CupCal-Vorschau gestartet werden. iPhone-Modell und iOS-Version sowie Laufzeitfehler, die Erklärung vor dem Systemdialog, der automatische Berechtigungsweg und die manuelle Auswahl nach erzwungenem App-Neustart sind dann zu dokumentieren. Die entsprechenden Android-Prüfungen bleiben ebenfalls offen.
