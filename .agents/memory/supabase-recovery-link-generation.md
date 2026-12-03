---
name: Supabase-Recovery-Link-Generierung
description: Antwortformat von Supabase beim Erzeugen interner Recovery-Links für Live-Tests.
---

`auth.admin.generateLink({ type: "recovery", email })` liefert `hashed_token` auf oberster Ebene der Antwort, nicht unter `properties`. Der Token darf nur intern an den Test übergeben und niemals protokolliert oder angezeigt werden.

**Why:** Die API-Antwortstruktur unterscheidet sich von der häufig angenommenen verschachtelten Form; ein falscher Pfad verhindert den Teststart.

**How to apply:** Beim internen Recovery-Live-Test den Token aus der tatsächlich gelieferten Antwortform lesen und ausschließlich die sichere Zusammenfassung des Testwrappers auswerten.
