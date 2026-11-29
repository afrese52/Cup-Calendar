---
name: Supabase-Realtime-Testabos
description: Bestätigte Anmeldung und zuverlässige Postgres-Changes-Abos in lokalen CLI-Tests.
---

Ein unmittelbarer `SUBSCRIBED`-Status bedeutet weder in lokalen Supabase-CLI-Tests noch in Live-Integrationstests zwingend, dass die Postgres-Changes-Replikation bereits aktiv ist. Für Kanäle mit Datenbankänderungen `config.postgres_changes_options.wait: true` setzen. Bei angemeldeten Testclients außerdem `client.realtime.setAuth(session.access_token)` vor dem Abonnieren abwarten.

**Why:** Der lokale Stack und das Live-Projekt können die Kanalbestätigung senden, bevor die Datenbankänderungs-Abonnementverbindung bereit ist; ohne explizite Auth-Initialisierung oder Warteoption kann eine Änderung direkt nach `SUBSCRIBED` sonst unbemerkt bleiben.

**How to apply:** End-to-End-Tests für `postgres_changes` sollen zuerst die Sitzung am Realtime-Client setzen, dann mit `wait: true` abonnieren und erst nach `SUBSCRIBED` die zu prüfende Änderung auslösen.
