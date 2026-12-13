---
name: Gerätetests und Task-Fortsetzung
description: Projektregeln zu Gerätetests und zum automatischen Fortsetzen von CupCal-Tasks.
---

Führe echte Android- und iOS-Gerätetests erst nach dem Go Live durch. Frage nicht erneut, ob diese Nachprüfung nötig ist. Fahre nach Abschluss eines Tasks automatisch mit dem nächsten vom Task-System zugewiesenen Task fort, ohne erneut nach der Auswahl zu fragen.

Vorgeschlagene Folgeaufgaben sollen automatisch in „Active“-Tasks übernommen und automatisch weiterbearbeitet werden, bis der Nutzer diese Regel widerruft.

**Why:** Der Nutzer hat diese Projektregel ausdrücklich festgelegt.

**How to apply:** Vor dem Go Live nur automatisierte oder simulierte Prüfungen verwenden. Danach ausstehende echte Gerätetests mit TalkBack und VoiceOver als zugewiesene Tasks fortsetzen, ohne erneut nachzufragen. Behandle vorgeschlagene Folgeaufgaben als vorab genehmigt und beginne mit der Umsetzung, sobald das Task-System sie aktiv zuweist; die dokumentierten Task-Funktionen erlauben keine direkte Änderung von „PROPOSED“ zu „Active“.
