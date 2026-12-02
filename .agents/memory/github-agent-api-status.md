---
name: GitHub-Agent-API-Zugriff
description: Unterschied zwischen aktivierter GitHub-Code-Synchronisierung und für den Agenten verfügbarem Actions-API-Zugriff.
---

Eine aktive GitHub-Integration in Replit-Einstellungen belegt nicht automatisch, dass der Agent den GitHub-API-Connector verwenden kann. Vor Actions- oder Environment-Abfragen muss der Connector-Status für den Agenten `ready` sein; `connect` bedeutet, dass API-Abfragen noch nicht verfügbar sind.

**Why:** In diesem Repl blieb der Agent-Connector trotz aktiver GitHub-Integration und erneutem Einbinden auf `connect`.

**How to apply:** Bei GitHub-Aufgaben zwischen Code-Synchronisierung und API-Zugriff unterscheiden. Keine Abfragen versuchen, bevor der Agent-Connector als bereit angezeigt wird.
