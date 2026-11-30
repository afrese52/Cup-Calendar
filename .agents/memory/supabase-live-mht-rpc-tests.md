---
name: Supabase-Live-Tests für den MHT-Import
description: Sicherheits- und Setup-Regeln für echte REST-RPC-End-to-End-Tests des Admin-Imports.
---

Echte MHT-RPC-Live-Tests brauchen einen temporären bestätigten Supabase-Auth-Nutzer, weil die Importhistorie dessen ID als Fremdschlüssel verlangt. Termine dürfen nicht direkt über REST eingefügt werden; sie müssen zum Vorbereiten ebenfalls über `commit_mht_import` angelegt werden. Für den Admin-API-Aufruf einen separaten Client für die Anmeldung verwenden: `signInWithPassword` ersetzt sonst die Service-Role-Sitzung des RPC-Clients. Den Test nur explizit aktivieren, eindeutige Testkennungen verwenden, Testtermine entfernen und den temporären Nutzer löschen; dadurch werden seine Historieneinträge per Kaskade mit entfernt.

**Why:** Die Live-RLS-Regeln sperren direkte Termin-Schreibzugriffe und die Historie verlangt einen echten Auth-Nutzer. Die Auth-Sitzung eines Supabase-Clients verändert außerdem dessen Berechtigungsrolle für Folgeanfragen.

**How to apply:** Bei neuen echten Supabase-Tests diese Trennung und Bereinigung beibehalten; Standardtests sollen keine externen Schreibzugriffe ausführen.
