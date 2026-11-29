---
name: Recovery-Link-Fehlertexte
description: Sichere, nutzerverständliche Meldungen für Supabase-Fehler bei Passwortlinks.
---

Bei Fehlern aus Recovery-URLs nur eine kleine Allowlist bekannter OAuth-/Supabase-Codes in CupCal-eigene Meldungscodes übersetzen. Unbekannte Fehlercodes und Beschreibungen nicht in die Oberfläche übernehmen; stattdessen eine allgemeine sichere Meldung zeigen. Query und URL-Fragment gleich behandeln.

**Why:** Providerbeschreibungen sind nicht kontrollierter UI-Text und können interne oder unnötig technische Details enthalten. Gleichzeitig helfen bekannte Ablauf- und Ablehnungsfälle Nutzern mit einer passenden nächsten Aktion.

**How to apply:** Für jeden erlaubten Code Query- und Fragmentfälle testen; außerdem unbekannte Codes mit vertraulichem Beschreibungstext einspeisen und sicherstellen, dass nur die allgemeine Meldung erscheint.
