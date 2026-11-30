---
name: Countdown-Screen-Tests
description: Verhindert Timer-Leaks und überlappende React-act-Aufrufe bei Einstellungsbildschirmtests.
---

Bildschirmtests, die den Bestätigungs-Countdown starten oder nach einem Neustart wiederherstellen, müssen ihre gerenderten Ansichten ausdrücklich und abgewartet unmounten. Den Wiederherstellungsfall ans Ende der Einstellungsbildschirmtests stellen.

Tests, die den Countdown bis zum Ablauf vorspulen, sollen ihre Ansicht ausdrücklich unmounten. Wenn ein Test `AppState` stubbt, darf das Wiederherstellen eines lokalen Spys in der Mitte der Datei nicht spätere Countdowns beeinträchtigen: Das React-Native-Jest-Preset ließ danach spätere Aufräumarbeiten ohne gültiges `remove()`-Abonnement laufen.

**Why:** React Native Testing Library 14 zeigte nach solchen Tests überlappende `act`-Aufrufe; ein übrig gebliebener Countdown-Timer störte nachfolgende Bildschirmtests.

**Why:** Ein lokal restaurierter `AppState`-Spy kann spätere Tests in derselben Datei mit einem nicht entfernbaren Listener zurücklassen.

**How to apply:** Bei Tests mit AppState-Stubs eine suiteweit stabile Rückgabe verwenden oder den Test hinter alle anderen Countdown-Tests stellen. Immer mit dem vollständigen Bildschirmtestlauf prüfen, dass Timer und Listener nach dem Unmount keine Folgetests stören.
