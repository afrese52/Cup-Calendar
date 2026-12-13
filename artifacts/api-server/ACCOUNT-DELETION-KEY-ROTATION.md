# Signaturschlüssel für Kontolöschungen wechseln

Diese Anleitung beschreibt den regulären Wechsel des dedizierten Schlüssels für
Kontolösch-Bestätigungslinks. Die API verwendet
`CUPCAL_ACCOUNT_DELETION_SIGNING_KEY` zum Signieren neuer Links und akzeptiert
`CUPCAL_ACCOUNT_DELETION_PREVIOUS_SIGNING_KEY` vorübergehend zum Prüfen älterer
Links.

Ein Bestätigungslink ist höchstens 30 Minuten gültig. Neue Links werden immer
mit dem aktuellen Schlüssel signiert. Der vorherige Schlüssel verlängert die
Gültigkeit eines Links nicht.

## Regulärer Wechsel

1. Erzeuge einen neuen kryptografisch zufälligen Schlüssel mit mindestens
   32 Byte. Bewahre den Wert ausschließlich im freigegebenen Secret-Manager
   auf. Füge ihn weder in Quellcode noch in Dateien, Tickets, Logs oder Chats
   ein.
2. Trage den neuen Wert als `CUPCAL_ACCOUNT_DELETION_SIGNING_KEY` ein. Setze
   `CUPCAL_ACCOUNT_DELETION_PREVIOUS_SIGNING_KEY` auf den bisherigen Wert von
   `CUPCAL_ACCOUNT_DELETION_SIGNING_KEY`.
3. Übernimm beide Änderungen gemeinsam und starte den API-Server neu oder
   veröffentliche ihn erneut. Warte, bis alle API-Instanzen die neue
   Konfiguration verwenden. Bis dahin können alte Instanzen noch Links mit dem
   bisherigen Schlüssel ausstellen.
4. Notiere den Zeitpunkt, an dem die letzte alte Instanz beendet wurde. Lass
   den vorherigen Schlüssel danach mindestens 30 Minuten gesetzt. So können
   alle zuvor ausgestellten Links bis zu ihrem ursprünglichen Ablauf geprüft
   werden.
5. Entferne nach Ablauf dieser Frist
   `CUPCAL_ACCOUNT_DELETION_PREVIOUS_SIGNING_KEY` vollständig aus der
   Konfiguration und starte den API-Server erneut oder veröffentliche ihn
   erneut.
6. Prüfe in einer kontrollierten Umgebung, dass neue Bestätigungslinks weiter
   funktionieren und Links mit dem entfernten Schlüssel abgewiesen werden.
   Löse in Produktion keinen Bestätigungslink eines echten Kontos als Test
   aus: Die Bestätigung löscht das Konto.

Wenn der bisherige Wert nicht mehr sicher verfügbar ist, trage keinen
vermuteten Ersatz als vorherigen Schlüssel ein. Alte Links können dann nicht
mehr bestätigt werden; Betroffene müssen nach Ablauf oder Ablehnung einen
neuen Link anfordern.

## Bei Verdacht auf Offenlegung

Einen möglicherweise offengelegten Schlüssel **nicht** als vorherigen
Schlüssel hinterlegen. Setze stattdessen sofort einen neuen aktuellen
Schlüssel, entferne den offengelegten Wert aus der Konfiguration und starte
alle API-Instanzen neu oder veröffentliche sie erneut. Dadurch werden noch
offene Links des alten Schlüssels ungültig; Betroffene müssen einen neuen Link
anfordern.

## Sicherheitsregeln

- Verwende einen eigenen Schlüssel für Kontolöschungen; verwende dafür nicht
  den Supabase-Service-Schlüssel.
- Hinterlege oder dokumentiere niemals Schlüsselwerte oder vollständige
  Bestätigungslinks.
- Entferne den vorherigen Schlüssel nach dem Übergangsfenster. Lasse ihn nicht
  dauerhaft in der Produktionskonfiguration stehen.
