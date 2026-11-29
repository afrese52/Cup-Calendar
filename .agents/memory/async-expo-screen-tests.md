---
name: Asynchrone Expo-Bildschirmtests
description: Asynchrone Testabläufe mit React Native Testing Library 14 für CupCal-Bildschirme.
---

Mit React Native Testing Library 14 müssen `render` und Aktionen wie `fireEvent.press` oder `fireEvent.changeText` abgewartet werden, bevor Abfragen oder weitere Interaktionen beginnen.

**Why:** Ohne `await` liefen Zustandsänderungen parallel weiter; Tests sahen alte Formularwerte, ungebundene React-Updates und zeitweise noch die vorherige gerenderte Ansicht.

**How to apply:** In neuen Expo-Bildschirmtests alle asynchronen Render- und Interaktionsaufrufe abwarten und erst danach sichtbare Meldungen, Eingabewerte oder Schaltflächenzustände prüfen.

Bei asynchronen Screens plattformübergreifende UI-Prüfungen pro Plattform als
separate Tests mit jeweils einem gemounteten Screen halten. Persistenz über
den Service testen, statt im selben UI-Test mehrere App-Starts direkt
hintereinander zu simulieren.

**Why:** Mehrere App-Mounts mit laufenden `useEffect`-Aufgaben in einem
Plattformtest verursachten überlappende `act()`-Bereiche und unzuverlässige
Abfragen für den nächsten Screen.

**How to apply:** Für iOS/Android denselben Screen-Test parametrisieren, aber
pro Fall nur einmal mounten; Speichern und Wiederherstellen separat im
Präferenz-Service prüfen.

Für einen schnellen Mehrfachklick, der vor dem nächsten React-Render abgefangen
werden muss, `fireEvent.press` nicht parallel aufrufen: Das erzeugt überlappende
`act()`-Aufrufe. Der gerenderte React-Native-`Pressable` stellt stattdessen den
Pressability-Handler unter `onClick` bereit. Mehrere synchrone Aufrufe dieses
Handlers mit `currentTarget === target` innerhalb eines einzelnen `act()` prüfen
die synchrone Sperre, bevor `disabled` neu gerendert wird.

**Why:** Der Button wird nach dem Start zwar sofort deaktiviert, aber die
zusätzliche Ref-Sperre muss auch mehrere Ereignisse abweisen, die vor diesem
Render bereits eingereiht wurden.

Wenn ein Test asynchrone Accessibility-Effekte wie Fokus oder Screenreader-
Ansagen prüft, diese Wirkung abwarten, bevor der Test endet oder ein Spy für den
nächsten Screen gesetzt wird.

**Why:** Verzögerte Effekte eines vorherigen Screens können sonst in den
Accessibility-Spy des nächsten Tests laufen und plattformabhängig falsche
Ergebnisse erzeugen.

**How to apply:** Assertions direkt an die erwartete Fokus- oder Ansagewirkung
binden und asynchrone Screen-Effekte vor dem nächsten Test auslaufen lassen.

Wenn ein asynchroner Ablauf nur über eine native Alert-Schaltfläche ausgelöst
wird, muss der Handler sein Promise zurückgeben, damit der Test die Aktion
innerhalb von `act()` vollständig abwarten kann.

**Why:** Ein verworfenes Promise lässt spätere React-Zustandsänderungen nach
dem Test-`act()` laufen und erzeugt ungebundene Update-Warnungen.

**How to apply:** In Bildschirmtests den Alert-Handler innerhalb eines
asynchronen `act()`-Blocks aufrufen und sein Promise abwarten.

`AccessibilityInfo.announceForAccessibility`-Spies können in der vollständigen
Bildschirmtestsuite noch Ansagen aus vorigen Tests erfassen, obwohl derselbe
Test isoliert nur eine Ansage auslöst.

**Why:** Ein exakter globaler Aufrufszähler kann dadurch suite-abhängig fehlschlagen,
ohne dass der geprüfte Screen die Ansage mehrfach auslöst.

**How to apply:** Bei Screenreader-Regressionen den Fokus-Handle direkt zählen
und konkrete Ansagetexte prüfen; rohe Ansage-Zähler nur in isolierten Tests
verwenden oder nachdem alle vorigen Screens sicher unmounted und Effekte beendet sind.
