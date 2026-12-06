# CupCal: Kalender für FN

Inoffizielle Android-first Begleit-App für Fortnite-Wettbewerbe mit Kalender, Filtern, Turnierdetails und kontogebundener Merkliste.

## Run & Operate

- `pnpm --filter @workspace/api-server run dev` — run the API server (port 5000)
- `pnpm --filter @workspace/cupcal-mobile run dev` — run the Expo mobile app
- `pnpm run typecheck` — full typecheck across all packages
- `pnpm run build` — typecheck + build all packages
- `pnpm --filter @workspace/api-spec run codegen` — regenerate API hooks and Zod schemas from the OpenAPI spec
- `pnpm --filter @workspace/db run push` — push DB schema changes (dev only)
- Required env: `DATABASE_URL` — Postgres connection string

## Stack

- pnpm workspaces, Node.js 24, TypeScript 5.9
- API: Express 5
- DB: PostgreSQL + Drizzle ORM
- Validation: Zod (`zod/v4`), `drizzle-zod`
- API codegen: Orval (from OpenAPI spec)
- Build: esbuild (CJS bundle)

## Where things live

- `artifacts/cupcal-mobile/app/` — Kalender, Merkliste, Einstellungen und Turnierdetails
- `artifacts/cupcal-mobile/data/events.ts` — deutlich gekennzeichnete Beispieldaten; Live-Daten sind noch nicht verbunden
- `artifacts/cupcal-mobile/state/AppContext.tsx` — gemeinsamer App-Zustand und lokale Favoriten
- `artifacts/cupcal-mobile/constants/colors.ts` — CupCal-Farbthema
- `lib/api-spec/openapi.yaml` — Quelle der API-Verträge

## Architecture decisions

- Neue Android-Paket-ID für einen separaten Google-Play-Eintrag: `de.cup.calendar`. Der bisherige Testeintrag `de.cup.calender` ist eine eigenständige App und erhält keine Updates aus diesem Paket.
- Termine dürfen nur mit aktivem Benutzerkonto gespeichert oder aus der Merkliste entfernt werden; Änderungen werden lokal zwischengespeichert und mit Supabase synchronisiert.
- Merkliste und Speichern-Schaltflächen gehören zum Kalender und zur Agenda, nicht zu Fortnite-Inhalten oder zum Infobereich. Nicht angemeldete Benutzer erhalten beim Tippen eine Anmeldeaufforderung.
- Beispieltermine dürfen nicht als echte oder live synchronisierte Turnierdaten dargestellt werden.

## Product

- Monatskalender mit Monatsnavigation, markiertem Tag, Kategorie-Filtern und passender Tagesagenda.
- Agenda-Liste mit kontogebundenen gespeicherten Turnieren und Turnierdetails.
- Speichern und Entfernen ist nur nach Anmeldung möglich; Gast-Benutzer werden beim Tippen zum Anmelden aufgefordert.
- Der Einstellungsbereich enthält den Hinweis zum inoffiziellen Fanprojekt.
- Supabase-Konten und Favoriten-Synchronisierung sind verbunden; Push-Nachrichten und Pro-Käufe sind noch nicht verbunden.

## User preferences

- Jegliche Kommunikation, Aufgaben und Beschreibungen im Projekt erfolgen auf Deutsch.

## Task-Agenten und Übernahme erledigter Änderungen

- Agenten außerhalb des Main Agents übernehmen die Änderungen abgeschlossener, ihnen zugewiesener Tasks automatisch in die vorgesehene Arbeitsbasis. Sie fragen den Nutzer nicht erneut, ob diese Änderungen übernommen werden sollen.
- Alle Agenten schließen Tasks automatisch ab, sobald deren festgelegte Fertig-Kriterien erfüllt und die erforderlichen Prüfungen bestanden sind. Sie fragen nicht erneut, ob ein erfüllter Task abgeschlossen werden kann.
- „Apply changes“ gilt als vorab genehmigt: abgeschlossene Änderungen über den vorgesehenen Replit-Ablauf anwenden, ohne erneut nachzufragen.
- Den von Replit vorgegebenen Merge- und Freigabeablauf einhalten; technische Plattformschritte nicht umgehen. Falls dadurch eine Übernahme noch aussteht, den Status klar mitteilen, aber keine erneute Zustimmung zur inhaltlichen Übernahme erfragen.
- Offene oder blockierte Tasks nicht fälschlich als abgeschlossen markieren und erforderliche Prüfungen oder Freigaben nicht umgehen.
- Echte Android- und iOS-Gerätetests erst nach dem Go Live durchführen. Bis dahin automatisierte oder simulierte Prüfungen verwenden; die spätere Geräteprüfung ohne erneute Rückfrage über zugewiesene Tasks fortsetzen.

## Android- und iOS-Tasks bis zum Android-Go-Live

- iOS-Arbeiten werden bis zum Android-App-Go-Live zurückgestellt. iOS-Tasks werden geschlossen und als separate vorgeschlagene Tasks für die Zeit nach dem Android-Go-Live neu angelegt; sie dürfen nicht vorgezogen als erledigt oder erfolgreich markiert werden.
- Bei Tasks für Android und iOS wird der Android-Anteil umgesetzt. Der iOS-Anteil wird separat zurückgestellt und als vorgeschlagener Task für nach dem Android-Go-Live angelegt.
- Vorgeschlagene iOS-Tasks sollen Aufgabennummern ab 10000 erhalten.
- Task-IDs werden von Replit vergeben und können nicht manuell gewählt werden. Wenn die Plattform keine Nummer ab 10000 zuweisen kann, darf keine Nummer vorgetäuscht werden; die Einschränkung und der offene Taskstatus müssen klar gemeldet werden.

## Gotchas

_Populate as you build — sharp edges, "always run X before Y" rules._

## Pointers

- See the `pnpm-workspace` skill for workspace structure, TypeScript setup, and package details
