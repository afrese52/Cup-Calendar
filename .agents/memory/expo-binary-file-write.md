---
name: Binäre Expo-Dateien
description: Binärdaten in Dateien über die öffentliche Expo-File-API schreiben.
---

Die öffentliche `File`-Klasse schreibt Binärdaten mit `write(Uint8Array)`. Eine ähnlich benannte `writeBytes`-Methode kann in separaten Low-Level-Typen auftauchen, gehört aber nicht zwingend zur exportierten `File`-Klasse.

**Why:** Beim Prüfen der installierten Expo-Typen war die Low-Level-Methode sichtbar, während der mobile Typecheck sie auf `File` ablehnte.

**How to apply:** Beim Schreiben von ZIP-, XLSX- oder anderen Binärdateien die öffentliche `File.write(bytes)`-Signatur verwenden und gegen den tatsächlichen Pakettyp prüfen.
