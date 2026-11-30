---
name: Supabase Postgres test images
description: CI migration tests against the official Supabase PostgreSQL images.
---

Beim direkten Start von `supabase/postgres` in CI muss der Image-Standardbefehl `postgres -D /etc/postgresql` erhalten bleiben. Zusätzliche PostgreSQL-Optionen kommen dahinter; nur `-c ...` als Containerkommando ersetzt den Standard und lädt die Supabase-Konfiguration nicht. Für die Bereitschaft den Image-Healthcheck abwarten, da `pg_isready` während der Initialisierung kurzzeitig vor dem finalen Serverstart erfolgreich sein kann.

Die offiziellen Images enthalten die globalen Rollen `anon`, `authenticated` und `service_role` bereits. Testaufbau soll diese Rollen nur anlegen, wenn sie fehlen. Datenbankspezifische Testobjekte wie `auth.users` und die Realtime-Publikation werden weiterhin in der isolierten Testdatenbank erstellt.

**Why:** Ein erster Lauf überschritt den Image-Standardbefehl, band Postgres nur an localhost und meldete fehlende Preload-Erweiterungen während des Bootstrap. Nach Wiederherstellung des Standard-CMDs zeigte sich, dass die Testrollen im Supabase-Image bereits existieren.

**How to apply:** Bei `docker run` für `supabase/postgres` das Standardkommando samt Konfigurationsverzeichnis beibehalten, Healthstatus prüfen und Fixture-Setup sowohl gegen vorhandene als auch neu anzulegende Rollen ausführen.
