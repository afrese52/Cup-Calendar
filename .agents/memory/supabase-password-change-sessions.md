---
name: Supabase-Sitzungen nach Passwortwechsel
description: Beobachtetes Sitzungsverhalten des verbundenen Supabase-Projekts nach CupCals Passwortänderung.
---

Ein sicherer Zwei-Client-Live-Test mit dem ausdrücklich als Wegwerf-Konto markierten Nutzer hat CupCals `createPasswordRecovery.saveNewPassword()` gegen Supabase ausgeführt. Direkt danach wies Supabase sowohl `getUser()` mit dem zwischengespeicherten Token als auch `refreshSession()` des zweiten Clients ab. Das ursprüngliche Testpasswort wurde anschließend wiederhergestellt.

Der Test verwendet zwei getrennte Supabase-Clients als simulierte Geräte; er ist kein Test auf physischen Android- oder iOS-Geräten und verwendet keinen echten Recovery-Link. Supabase dokumentiert, dass Sitzungen nach einer Passwortänderung abhängig von der Konfiguration beendet werden können; das Live-Ergebnis gilt für das aktuell verbundene Projekt.

**Why:** Das Sitzungsverhalten wird serverseitig bestimmt und kann sich durch Supabase-Konfiguration oder Änderungen am Auth-Dienst unterscheiden; der App-Code allein kann es nicht verlässlich belegen.

**How to apply:** Vor Änderungen am Passwortwechsel den geschützten Live-Test mit einem markierten Wegwerf-Konto wiederholen. Zugangsdaten und Sitzungswerte nie ausgeben; physische Gerätetests erst nach dem Android-Go-Live durchführen.
