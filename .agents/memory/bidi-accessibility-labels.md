---
name: Gemischte Schreibrichtungen in Screenreader-Labels
description: Isoliert mehrsprachige Werte in zugänglichen Beschriftungen.
---

Wenn ein deutscher Kontexttext einen unbekannten oder gemischt geschriebenen Wert in einer Screenreader-Beschriftung umgibt, isoliere den unveränderten Wert mit Unicode FSI/PDI (`\u2068...\u2069`). Den Inhalt nicht normalisieren oder umordnen.

**Why:** Ein LTR-Präfix kann die bidirektionale Auswertung arabischer Inhalte und darin enthaltener lateinischer Wörter, Zahlen oder Satzzeichen beeinflussen. Isolierung trennt den Wert vom Kontext, ohne seinen Inhalt zu verändern.

**How to apply:** Bei zugänglichen Beschriftungen mit beliebigen Suchbegriffen oder ähnlich nutzerkontrollierten Texten FSI/PDI um den Originalwert verwenden. Bildschirmtests sollen sichtbaren Wert und isolierte Beschriftung prüfen; wenn Geräte verfügbar sind, zusätzlich mit VoiceOver und TalkBack testen.
