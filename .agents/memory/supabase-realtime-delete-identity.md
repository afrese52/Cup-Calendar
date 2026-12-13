---
name: Supabase-Realtime-Löschidentität
description: Verhindert, dass Realtime-Löschmeldungen den zusammengesetzten Konten- und Termin-Schlüssel offenlegen.
---

Bei einer veröffentlichten Tabelle, die Updates sendet, kann `REPLICA IDENTITY NOTHING` Schreibvorgänge wie den Favoriten-Upsert verhindern. Nutze stattdessen eine separate eindeutige, nicht-null UUID als Replica Identity, wenn der Primärschlüssel private Konten- oder Datensatzdetails enthält.

**Why:** PostgreSQLs Standard-Replica-Identity sendet bei DELETE die Primärschlüsselwerte. Im CupCal-Schema enthält der zusammengesetzte Schlüssel sowohl `user_id` als auch `event_id`; im lokalen Supabase-Realtime-Test kamen beide Werte tatsächlich beim anderen Konto an.

**How to apply:** Prüfe die echten `old`-Payloads bei Kaskadenlöschungen, einschließlich bereits vorhandener Zeilen. Erlaube höchstens die undurchsichtige Kennung; akzeptiere auch leere `old`-Objekte, wenn die Realtime-Version keine Identitätsspalten mitsendet.
