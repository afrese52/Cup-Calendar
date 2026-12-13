---
name: Recovery-Link-Fehlertexte
description: Sichere, nutzerverständliche Meldungen für Supabase-Fehler bei Passwortlinks.
---

Bei Fehlern aus Recovery-URLs nur eine kleine Allowlist bekannter OAuth-/Supabase-Codes in CupCal-eigene Meldungscodes übersetzen. Unbekannte Fehlercodes und Beschreibungen nicht in die Oberfläche übernehmen; stattdessen eine allgemeine sichere Meldung zeigen. Query und URL-Fragment gleich behandeln. Für Fehler beim Anfordern eines Passwortlinks gilt dasselbe Prinzip: bekannte nutzerrelevante Fälle wie Netzwerkfehler und Drosselung behalten ihre konkreten Hinweise, unbekannte Fälle erhalten einen allgemeinen nächsten Schritt. E-Mail-Eingaben sollen bei solchen Fehlern erhalten bleiben, damit ein erneuter Versuch möglich ist.

**Why:** Providerbeschreibungen sind nicht kontrollierter UI-Text und können interne oder unnötig technische Details enthalten. Gleichzeitig helfen bekannte Ablauf- und Ablehnungsfälle Nutzern mit einer passenden nächsten Aktion.

**How to apply:** Für jeden erlaubten Code Query- und Fragmentfälle testen; außerdem unbekannte Codes mit vertraulichem Beschreibungstext einspeisen und sicherstellen, dass nur die allgemeine Meldung erscheint. Bei Versandfehlern zusätzlich die sichere Bildschirmmeldung und die erhaltene E-Mail-Adresse prüfen.
