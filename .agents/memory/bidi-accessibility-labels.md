---
name: Gemischte Schreibrichtungen in Screenreader-Labels
description: Isoliert mehrsprachige Werte in zugänglichen Beschriftungen.
---

Wenn ein deutscher Kontexttext einen unbekannten oder gemischt geschriebenen Wert in einer Screenreader-Beschriftung umgibt, isoliere den unveränderten Wert mit Unicode FSI/PDI (`\u2068...\u2069`). Den Inhalt nicht normalisieren oder umordnen.

Für sichtbare React-Native-Textwerte mit gemischter Schreibrichtung `writingDirection: 'auto'` verwenden, statt unsichtbare Richtungszeichen in den angezeigten Wert einzufügen. Den Originaltext unverändert lassen, damit Auswahl, Kopieren und Export nicht verändert werden.

**Why:** Ein LTR-Präfix kann arabische Inhalte und darin enthaltene lateinische Wörter, Zahlen oder Satzzeichen beeinflussen. FSI/PDI isoliert zugängliche Beschriftungen; `writingDirection: 'auto'` passt sichtbare Texte an, ohne den kopierten oder exportierten Wert mit Steuerzeichen anzureichern.

**How to apply:** Bei zugänglichen Beschriftungen mit beliebigen Suchbegriffen oder ähnlich nutzerkontrollierten Texten FSI/PDI um den Originalwert verwenden. Bei sichtbaren React-Native-Texten `writingDirection: 'auto'` nutzen. Bildschirmtests sollen sichtbaren Wert, Schreibrichtung, isolierte Beschriftung und unveränderten Export prüfen; wenn Geräte verfügbar sind, zusätzlich mit VoiceOver und TalkBack testen.
