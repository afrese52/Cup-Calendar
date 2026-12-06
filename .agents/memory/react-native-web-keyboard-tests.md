---
name: Tastaturtests für React Native Web
description: Browser-Tastaturaktivierung in Expo-Screen-Tests prüfen.
---

Der React-Native-Screen-Renderer ist kein DOM und bildet die Web-Tastaturbehandlung nicht durch einen bloßen Aufruf von `onClick` ab. Den React-Native-Web-Pressable separat mit dem Aktionscallback des Screens rendern, `tabIndex` und Button-Rolle prüfen und die echten `onKeyDown`-/Dokument-`keyup`-Handler für Enter oder Leertaste auslösen. Da die Test-Renderer-Refs keine DOM-Elemente sind, kann der Hover-Hook für diesen isolierten Test deaktiviert werden.

**Why:** Ein synthetischer Klick bestätigt nur den App-Callback, aber nicht, dass die Web-Komponente per Tastatur erreichbar ist und den Callback bei einer Tastaturaktivierung auslöst.

**How to apply:** Bei Expo-Web-Tastaturtests prüfen, ob der Test den Pressable-Tastaturpfad tatsächlich ausführt; falls nicht, den Web-Pressable separat testen oder einen echten Browser verwenden.

Für Web-Fokuswiederherstellung im Screen wird ein `nativeID` am Ziel gesetzt und `document.getElementById(...).focus()` nur im Web-Pfad verwendet. Im Screen-Test `document.getElementById` samt zurückgegebenem `focus()` mocken, statt den React-Native-Test-Renderer-Ref als DOM-Element zu behandeln.

**Why:** Der Test-Renderer-Ref ist kein tatsächliches DOM-Element und besitzt daher keine verlässliche Browser-Fokusmethode.

**How to apply:** Bei Web-Screen-Tests mit Fokuswechsel die DOM-Suche und den Fokusaufruf mocken; native Screenreader-Fokuspfade weiterhin über AccessibilityInfo und einen Test-Handle prüfen.
