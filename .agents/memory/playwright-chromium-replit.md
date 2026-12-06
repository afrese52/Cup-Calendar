---
name: Playwright-Chromium in Replit
description: Verfügbarkeit des Chromium-Browsers für Playwright-Tests in Replit-Workspaces
---

Playwrights gebündelter Browser kann in Replit fehlen, obwohl Chromium systemweit unter `/repl/tools/bin/chromium` verfügbar ist. Tests können diesen Pfad verwenden und andernfalls Playwrights Standard-Browserpfad beibehalten.

**Why:** Eine reine Installation der Playwright-Abhängigkeit garantiert nicht, dass deren separate Browserdateien vorhanden sind.

**How to apply:** Vor dem Installieren eines Browserpakets prüfen, ob der Replit-Chromium-Pfad existiert; den Standardpfad als portable Alternative erhalten.
