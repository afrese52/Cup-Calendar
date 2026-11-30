---
name: Plattformgetrennte Screenreader-Ansagen
description: Verhindert doppelte VoiceOver- und TalkBack-Ansagen bei Status- und Formularwechseln.
---

Für Zustandsmeldungen beim Passwortspeichern iOS-Ansagen über `AccessibilityInfo.announceForAccessibility` und Android-Ansagen über `accessibilityLiveRegion` auslösen. Für Fehler nicht zusätzlich eine manuelle Ansage und eine aktive iOS-Alert-Rolle oder Android-Live-Region kombinieren.

Bei Android-Kontofehlern die assertive Live-Region als einzige unmittelbare Ansage nutzen und keinen zusätzlichen Accessibility-Fokus senden. Die Meldung bleibt für die Screenreader-Navigation zugänglich; iOS darf den Fehler weiterhin fokussieren.

**Why:** Eine Live-Region und ein gleichzeitiger Fokusimpuls können denselben Kontofehler zweimal vorlesen.

**How to apply:** Bei Änderungen an Konto-Fehlern für Android die Live-Region aktiv lassen, den Fokusimpuls auslassen und in Tests sowohl die Erreichbarkeit der Meldung als auch das Ausbleiben des Fokusimpulses prüfen.

Bei Countdowns die wechselnde Restzeit im Button-Namen belassen, aber nicht sekündlich als Live-Region melden. Das Ende einmalig auf iOS direkt ansagen und auf Android über eine höfliche Live-Region melden; den Fokus dabei nicht verschieben.

Beim Wechsel zwischen Anmelde-, Registrierungs- und Passwortlinkformularen die neue Überschrift auf iOS fokussieren und auf Android über eine höfliche Live-Region melden. Android nicht zusätzlich programmatisch fokussieren. Die Kontenüberschrift wird außerdem für die Abmeldemeldung verwendet; ihre Android-Live-Region darf daher nicht global abgeschaltet werden.

Sitzungsänderungen auch bei verborgenem Tab übernehmen, aber Statusansagen nur auslösen, solange der Kontobereich fokussiert ist. Beim Zurückkehren den aktuellen Sitzungsstatus anzeigen, ohne eine ältere Zwischenmeldung nachzuholen.

**Why:** Eine Meldung, die gleichzeitig über native Statussemantik und manuelle Ansage ausgelöst wird, kann mehrfach und störend vorgelesen werden.

**Why:** Die Formularüberschrift wird auch nach der Abmeldung als Statusziel verwendet. Eine globale Abschaltung der Android-Live-Region unterdrückt diese separate Statusmeldung.

**Why:** Ein Tab kann im Hintergrund weiterlaufen und Sitzungsänderungen empfangen. Ohne Fokusprüfung spricht die App Statusmeldungen auf einem anderen sichtbaren Bildschirm aus.

**How to apply:** Bei Änderungen an Speichern, Countdowns, Fehlern, Erfolg, Formularmoduswechseln oder Sitzungsstatus die Ansage je Plattform auf genau einen aktiven Ausgabepfad begrenzen und beide Plattformen getrennt testen. Bei gemeinsam genutzten Texten jede Statusfunktion mitprüfen.
