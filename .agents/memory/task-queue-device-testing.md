---
name: Gerätetests und Task-Fortsetzung
description: Projektregeln zu Gerätetests und zum automatischen Fortsetzen von CupCal-Tasks.
---

Führe keine echten Gerätetests durch, bis alle CupCal-Projektaufgaben abgeschlossen sind. Frage nicht erneut, ob ein echter Gerätetest nötig ist. Fahre nach Abschluss eines Tasks automatisch mit dem nächsten vom Task-System zugewiesenen Task fort, ohne erneut nach der Auswahl zu fragen.

Vorgeschlagene Folgeaufgaben sollen automatisch in „Active“-Tasks übernommen und automatisch weiterbearbeitet werden, bis der Nutzer diese Regel widerruft.

**Why:** Der Nutzer hat diese Projektregel ausdrücklich festgelegt.

**How to apply:** Solange noch Projektaufgaben offen sind, nutze automatisierte oder simulierte Prüfungen statt echter Geräte. Behandle vorgeschlagene Folgeaufgaben als vorab genehmigt und frage nicht erneut nach ihrer Auswahl. Beginne mit der Umsetzung, sobald das Task-System sie als aktiv zugewiesen ausgibt; die dokumentierten Task-Funktionen erlauben keine direkte Änderung von „PROPOSED“ zu „Active“.
