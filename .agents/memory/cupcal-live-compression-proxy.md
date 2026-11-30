---
name: Live-Komprimierung hinter Proxys
description: Beobachtete Änderungen an Identity-HTML durch die vorgeschaltete CupCal-Live-Schicht.
---

Bei Live-Komprimierungstests für CupCal darf Identity-HTML nicht zwingend bytegleich mit dem dekomprimierten Brotli-/Gzip-HTML sein: Die vorgeschaltete Google-Frontend-Schicht kann das Replit-Analytics-Skript in unkomprimierte Antworten einfügen. Sie kann außerdem `Content-Length` bei Identity- oder chunked Antworten entfernen; bei `HEAD` kann die Länge daher von der extern veränderten `GET`-Antwort abweichen.

**Why:** Beim Live-Check wurde das Skript auf der Hauptdomain bei fehlendem `Accept-Encoding` und bei ausdrücklich erlaubtem `identity` beobachtet; auf der Replit-Domain trat es bei der expliziten `identity`-Anfrage auf, nicht aber bei fehlendem Header. Live-`HEAD`-Antworten zeigten außerdem eine Origin-Länge von 22651 Bytes, während der Edge die Identity-`GET`-Antwort auf 22769 Bytes erweiterte; Brotli behielt die übereinstimmende Länge. Lokal ist dieser Proxy-Zusatz nicht vorhanden.

**How to apply:** Bei künftigen Live-Komprimierungsprüfungen Status, `Content-Encoding`, `Vary` und erfolgreich decodierten Inhalt prüfen. `Content-Length` muss numerisch sein, wenn es gesendet wird; nur bei stabilen, nicht transformierten Darstellungen gegen die GET-Länge vergleichen. Ein pauschaler Bytevergleich zwischen Identity und komprimierten Antworten kann durch die vorgeschaltete Plattform fehlschlagen.
