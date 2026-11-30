---
name: Plattformgetrennte Screenreader-Ansagen
description: Verhindert doppelte VoiceOver- und TalkBack-Ansagen bei Status- und Formularwechseln.
---

Für Zustandsmeldungen beim Passwortspeichern iOS-Ansagen über `AccessibilityInfo.announceForAccessibility` und Android-Ansagen über `accessibilityLiveRegion` auslösen. Für Fehler nicht zusätzlich eine manuelle Ansage und eine aktive iOS-Alert-Rolle oder Android-Live-Region kombinieren.

Bei Countdowns die wechselnde Restzeit im Button-Namen belassen, aber nicht sekündlich als Live-Region melden. Das Ende einmalig auf iOS direkt ansagen und auf Android über eine höfliche Live-Region melden; den Fokus dabei nicht verschieben.

Beim Wechsel zwischen Anmelde-, Registrierungs- und Passwortlinkformularen die neue Überschrift auf iOS fokussieren und auf Android über eine höfliche Live-Region melden. Android nicht zusätzlich programmatisch fokussieren. Die Kontenüberschrift wird außerdem für die Abmeldemeldung verwendet; ihre Android-Live-Region darf daher nicht global abgeschaltet werden.

**Why:** Eine Meldung, die gleichzeitig über native Statussemantik und manuelle Ansage ausgelöst wird, kann mehrfach und störend vorgelesen werden.

**Why:** Die Formularüberschrift wird auch nach der Abmeldung als Statusziel verwendet. Eine globale Abschaltung der Android-Live-Region unterdrückt diese separate Statusmeldung.

**How to apply:** Bei Änderungen an Speichern, Countdowns, Fehlern, Erfolg oder Formularmoduswechseln die Ansage je Plattform auf genau einen aktiven Ausgabepfad begrenzen und beide Plattformen getrennt testen. Bei gemeinsam genutzten Texten jede Statusfunktion mitprüfen.
