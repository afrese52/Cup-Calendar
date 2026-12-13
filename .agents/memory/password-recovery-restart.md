---
name: Recovery nach App-Neustart
description: Sichere Wiederherstellung einer Passwort-Reset-Sitzung nach einem Prozessneustart.
---

Die Supabase-Sitzung kann einen App-Neustart überleben, während das Prozess-Flag für eine Recovery-Sitzung zurückgesetzt wird. Eine normale Anmeldung darf nicht automatisch als Recovery gelten. Recovery-Berechtigung separat im selben geschützten Auth-Speicher ablegen und nur wiederherstellen, wenn `getSession()` eine gültige Sitzung mit derselben Benutzer-ID liefert. Bei Abmeldung, erfolgreichem Passwortwechsel, fehlender Sitzung oder Kontowechsel den Marker löschen.

**Why:** Ohne gespeicherte Recovery-Berechtigung können Nutzer nach einem Neustart nicht mit ihrer gültigen Reset-Sitzung fortfahren. Ein allgemeines Sitzungs-Flag würde dagegen auch gewöhnliche Anmeldungen für den Reset-Bildschirm freigeben.

**How to apply:** Bei Änderungen an Passwort-Reset und Session-Persistenz Neustart, Kontowechsel, fehlende Sitzung und erfolgreiche Passwortänderung als getrennte Fälle testen. Authentifizierungsdaten nicht im Marker duplizieren.
