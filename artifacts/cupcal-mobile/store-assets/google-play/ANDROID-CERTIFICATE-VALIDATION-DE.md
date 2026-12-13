# Android: Ablehnung ungültiger Serverzertifikate

Stand: 4. Dezember 2026.

## Ergebnis

**BLOCKIERT – die Zertifikatsablehnung der unveränderten Release-App ist
nicht nachgewiesen.** Weder ein nicht vertrauenswürdiges Zertifikat noch
ein Zertifikat mit falschem Hostnamen wurde der Android-App im Test
vorgelegt. Auch ein neuer normaler HTTPS-Vergleich auf demselben Gerät
wurde nicht ausgeführt. Dies ist weder ein bestandener Test noch ein
beobachteter Sicherheitsfehler.

Grundlage ist der
[Transportbericht mit den bisherigen Gerätenachweisen](./RELEASE-V2-TRANSPORT-AUDIT-DE.md).
Die dort sichtbaren PCAPdroid-HTTPS-Verbindungen ersetzen keinen
Zertifikats-Negativtest. Frühere erfolgreiche TLS-Handshakes außerhalb
der Android-App ersetzen ebenfalls keinen gerätebezogenen Vergleich.

## Geräte- und Buildbezug

Aus dem Ausgangsbericht übernommen, **nicht neu am Gerät verifiziert**:

| Merkmal | Bisher dokumentierter Stand |
| --- | --- |
| Testgerät | Laut Betreiber Samsung Galaxy S24 Ultra |
| Android | Laut Betreiber Android 17 |
| Vorgesehene Release-App | `de.cup.calendar`, Version `1.0.0`, Versionscode `2` |
| SHA-256 des geprüften AAB | `6bfa80281bbdce52d4c9e1f6956b7ba4fcad76997b8dc3e0f67362b8c3d2e3ce` |
| Installationszuordnung | Herkunft und Übereinstimmung der installierten App mit diesem AAB weiterhin nicht unabhängig belegt |

Der AAB-Hash ist kein Hash einer installierten APK. Eine Play-Installation
kann aus mehreren signierten Split-APKs bestehen; deren Herkunft muss
gesondert nachvollzogen werden. Eine andere Version darf nicht stillschweigend
als Nachweis für diesen Build verwendet werden.

## Tatsächlich geprüfte Voraussetzungen

- In der Arbeitsumgebung ist `adb` nicht verfügbar; darüber besteht kein
  nutzbarer Gerätezugriff.
- Die lesende Geräteabfrage über beide vorhandenen Expo-Verbindungen
  lieferte jeweils die Meldung, dass ein Geräteziel benötigt wird.
  Es wurde kein Bildschirm ausgelesen und keine Bedienhandlung ausgelöst.
  Das beweist nicht, dass beim Betreiber kein Gerät vorhanden ist;
  ein steuerbares Ziel ist für diese Prüfung jedoch nicht verfügbar.
- In Auftrag und Ausgangsnachweisen ist kein konkret benanntes, ausdrücklich
  für diese Zertifikatsmanipulation freigegebenes isoliertes Testnetz samt
  kontrolliertem TLS-Testendpunkt dokumentiert. Die frühere Freigabe
  einer passiven PCAPdroid-Aufnahme ist keine solche Netzfreigabe.
- Die bereitgestellten Expo-Gerätefunktionen weisen weder Netzisolation
  noch Kontrolle über Zertifikate des Serverendpunkts nach. Expo Go,
  ein Entwicklungsbuild oder ein Browser wären kein Ersatz für die
  unveränderte Release-App.

Es wurden keine Testserver oder kostenpflichtigen Simulatoren gestartet,
keine DNS-/Proxy-/VPN-Regeln geändert und keine Produktionsverbindungen
umgeleitet. App-Code, Release-Artefakte, Zertifikatsspeicher und Play-Angaben
blieben unverändert. Keine Anmeldung, keine Verwendung von Zugangsdaten,
keine Rohmitschnitte und keine Erfassung von Request-/Response-Inhalten.

## Ergebnismatrix

| Prüffall | Erwartung bei späterer freigegebener Durchführung | Tatsächlicher Stand |
| --- | --- | --- |
| Gültige Kette und passender Hostname | Frische HTTPS-Anfrage der Release-App erreicht den vorgesehenen Endpunkt; nicht nur Cache-Anzeige | Nicht durchgeführt |
| Nicht vertrauenswürdige Kette, ansonsten passender Hostname | TLS-Verbindung wird vor Übermittlung einer HTTP-Anfrage abgelehnt | Nicht durchgeführt |
| Vertrauenswürdige Kette, aber nicht passender Hostname | TLS-Verbindung wird wegen des Hostnamens vor Übermittlung einer HTTP-Anfrage abgelehnt | Nicht durchgeführt |
| Rückkehr zum gültigen Endpunkt | Derselbe frische App-Abruf funktioniert wieder | Nicht durchgeführt |

## Voraussetzungen zum Aufheben des Blockers

Erforderlich sind eine ausdrückliche Betreiberfreigabe für das konkrete
isolierte Netz, das Testgerät, die erlaubten Zielhosts und das Zeitfenster
sowie ein verantwortlicher Prüfer mit Zugriff auf Gerät und Testendpunkt.
Isolation und Rückbau müssen vor dem Versuch feststehen. Andere Nutzer
oder Geräte dürfen nicht betroffen sein.

Vor dem Start sind Modell, Android-Version, Paket, Versionscode,
Installationsherkunft und unveränderter Release-Stand zu bestätigen.
Das Gerät bzw. dessen CupCal-Installation darf keine echte Sitzung,
Refresh-Tokens, gespeicherten Zugangsdaten oder ausstehenden
Hintergrundaktionen mit Kontobezug enthalten. Dazu ein freigegebenes,
leeres Testgerät verwenden; keine Nutzerdaten ungefragt löschen.

## Abgegrenzter Prüfablauf nach Freigabe

1. Einen ohne Anmeldung erreichbaren, tatsächlich von der unveränderten
   App verwendeten Datenabruf wählen. Zunächst mit normaler Namensauflösung,
   gültigem Zertifikat und korrekter Gerätezeit einen frischen Abruf belegen.
   Die Erfolgskontrolle darf nicht allein aus einer gefüllten Kalenderansicht
   bestehen, die aus dem Cache stammen könnte.
2. Ausschließlich im freigegebenen Testnetz den gewählten Host auf einen
   kontrollierten TLS-Endpunkt führen; URL und Hostname der Release-App
   unverändert lassen. Alle Ausweichwege berücksichtigen, insbesondere
   Mobilfunk, IPv6, alternative DNS-Wege und bereits offene TLS-Verbindungen.
   Keine globale DNS-Änderung und keine Umleitung fremder Geräte.
3. Zwei getrennte Zertifikatsfälle vorbereiten. Beim Vertrauensfehler muss
   der Hostname passen und die Kette nicht vertrauenswürdig sein. Beim
   Hostnamenfehler muss die Kette für Android ansonsten gültig und
   vertrauenswürdig sein, das Zertifikat aber zu einem anderen kontrollierten
   Host gehören. Ein selbstsigniertes Zertifikat mit gleichzeitig falschem
   Hostnamen isoliert den zweiten Fall nicht. Keine Test-CA auf dem Gerät
   installieren, keine Systemuhr verstellen.
4. Pro Fall eine neue Verbindung der App auslösen. Ohne Änderung am
   Release-Client die Ablehnung anhand bereinigter App-/TLS-Fehlermetadaten
   und korrelierter Server-Verbindungsmetadaten belegen. Am Testendpunkt
   darf keine HTTP-Anfrage ankommen. Inhaltsprotokollierung bereits vorab
   deaktivieren. Keine Anmeldung und keine Konto-/Favoritenaktionen über
   den manipulierten Weg.
5. Ein Timeout, allgemeines „Network request failed“, fehlende HTTP-Zeilen
   oder „Geschlossen“ allein reichen nicht: Die Verbindung muss dem
   kontrollierten Endpunkt und dem angebotenen Zertifikatsfall zugeordnet
   sein. Ohne ausreichend spezifische Fehlerklasse bzw. korrelierbaren
   TLS-Abbruch bleibt die Ursache unbestätigt. Ein nicht erreichbarer
   Server ist kein Beweis für Zertifikatsprüfung.
6. Normale Netzkonfiguration wiederherstellen und denselben frischen
   App-Abruf erneut erfolgreich ausführen. Testumleitung und Testendpunkt
   zurückbauen. Rückbau mit dokumentieren.

**Abbruchregeln:** Kein Root, kein Pinning-Bypass, keine deaktivierte
Zertifikats-/Hostnamenprüfung, keine geänderte Trust-Konfiguration und kein
Ersatzbuild. Ist der zweite Zertifikatsfall nicht unabhängig vom ersten
herstellbar oder der App-Pfad ohne Sitzung nicht erreichbar, genau diese
Grenze dokumentieren statt Schutzmaßnahmen zu umgehen.

## Zulässiger Nachweisumfang

Je Fall nur Zeitfenster mit Zeitzone, nicht personenbezogene Geräte-/
Buildmerkmale, Zielhostname, Port, Transport, beobachtete TLS-Version
(sonst „unbekannt“), Zertifikatsfall, bereinigte Fehlerklasse,
Handshake-Ergebnis, „HTTP-Anfrage angekommen: ja/nein/unbekannt“,
frischer Abruf ja/nein und eine nicht vertrauliche Nachweisreferenz
aufnehmen. Soll-Erwartung und beobachtetes Ergebnis getrennt halten.

Keine Passwörter, Tokens, Header, Cookies, Kontokennungen, URL-Querys,
privaten Schlüssel, lokalen IP-/MAC-Adressen, Seriennummern oder
Request-/Response-Inhalte speichern. Keine PCAP-/HAR-Rohdaten ins
Repository oder in den Chat übernehmen.

## Verbleibende Aussagegrenze

Bis zur sicheren Durchführung bleiben beide Negativfälle offen.
Eine spätere erfolgreiche Prüfung des öffentlichen Kalenderabrufs belegt
nicht automatisch das Verhalten von Supabase Auth, REST, WSS oder
separaten nativen SDKs. Die gespeicherte Play-Antwort zur
Übertragungsverschlüsselung wird durch dieses Dokument weder erweitert
noch unabhängig bestätigt.
