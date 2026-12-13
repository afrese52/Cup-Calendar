# CupCal: Feldbefunde und Web-Vitals aus echten Besuchen

## Prüfergebnis vom 22. November 2026

Für die Startseite `https://cupcal.af-software.app/` ist derzeit kein INP-Wert aus
echten Nutzungsdaten verfügbar. PageSpeed Insights meldete für die CrUX-Felddaten
„does not have sufficient real-world speed data“ / „No Data“. Das Ergebnis war
bei einer Abfrage mit `PHONE` und einer Abfrage mit `DESKTOP` gleich.

| Merkmal | Ergebnis |
| --- | --- |
| Geprüfte Seite | `https://cupcal.af-software.app/` |
| Datenquelle | PageSpeed Insights, Chrome User Experience Report (CrUX) |
| PSI-Bericht erstellt | 21. November 2026, ca. 19:02 Uhr |
| Erfasster Zeitraum | Vorangegangener, rollierender 28-Tage-Zeitraum; PSI zeigt in der Meldung ohne Felddaten keine genauen Grenzen |
| Geräteklassen | PHONE und DESKTOP |
| Datenumfang | Für die Seite nicht ausreichend; PSI zeigt keine Zahl der erfassten Besuche oder Stichproben |
| INP-Feldwert | **Nicht verfügbar** |

Die letzte eindeutig geladene CrUX-Meldung stammt vom 21. November 2026.
Der spätere Abrufversuch am 1. Dezember lieferte wegen des ausgeschöpften
PSI-Kontingents und der weiter ladenden Weboberfläche keine neue Aussage zur
CrUX-Abdeckung. Das ist kein INP-Wert von null und erlaubt keine Aussage über
die tatsächliche Interaktionslatenz. Ein Lighthouse-Laborwert darf daher nicht
als INP ausgegeben werden. Google erklärt, dass CrUX eine ausreichende Zahl
unterschiedlicher, repräsentativer und anonymisierter Nutzungsbeispiele benötigt.

## Abfragehinweise

- Die PageSpeed-Insights-Weboberfläche konnte den Bericht am 21. November
  erfolgreich anzeigen und lieferte die obige CrUX-Meldung.
- Die frühere PageSpeed-API-Abfrage wurde laut Aufgabenverlauf am
  19. November 2026 mit HTTP 429 wegen des erschöpften Tageskontingents
  abgewiesen. Dieser Fehler ist keine Messung.
- Ein zusätzlicher direkter CrUX-API-Aufruf ohne API-Schlüssel wurde mit
  HTTP 403 abgewiesen. Auch dieser Fehler ist keine Messung und wird nicht als
  Beleg für fehlende CrUX-Daten gewertet.

Quellen:

- [PageSpeed Insights-Bericht für CupCal](https://pagespeed.web.dev/analysis?url=https%3A%2F%2Fcupcal.af-software.app%2F)
- [Google: Warum CrUX-Felddaten nicht verfügbar sein können](https://developers.google.com/speed/docs/insights/v5/about#why-is-the-real-user-crux-data-not-available-for-a-url-or-origin)
- [Google: CrUX-Datenquellen und Zeiträume](https://developer.chrome.com/docs/crux/methodology/tools)

## Erneuter Prüfversuch am 1. Dezember 2026

Die Startseite und der PSI-Bericht wurden am 30. November und am
1. Dezember erneut auf aktuelle CrUX-Felddaten geprüft. Ein neues
Feldergebnis ließ sich dabei nicht verifizieren:

| Merkmal | Ergebnis |
| --- | --- |
| Geprüfte Seite | `https://cupcal.af-software.app/` |
| Domain-/Origin-Ergebnis | Nicht abrufbar; im PSI-Bericht wurde kein Ergebnis geladen |
| Prüfdatum | 1. Dezember 2026 (erneute Versuche am 30. November und 1. Dezember) |
| Rollierender Zeitraum | Nicht feststellbar, weil kein CrUX-Ergebnis zurückkam |
| Angefragte Geräteansichten | PSI API: `mobile` und `desktop`; daraus folgt kein bestätigter CrUX-Datenumfang |
| Datenumfang und Stichprobe | Nicht feststellbar |
| Feld-INP | Kein neuer Wert abrufbar |
| Abfragehindernis | Beide PSI-API-Anfragen endeten erneut mit HTTP 429 (`RESOURCE_EXHAUSTED`); die öffentliche PSI-Seite zeigte am 1. Dezember weiterhin Ladeanzeigen |

Dieser Prüfversuch ist **keine Messung** und bestätigt weder fehlende noch
ausreichende CrUX-Daten. Der letzte tatsächlich verifizierte Feldstatus stammt
vom 21. November 2026. Die vorhandenen Lighthouse-Laborwerte weiter unten
bleiben getrennt und sind kein Ersatz für Feld-INP.

## PSI-Nachprüfung am 2. Dezember 2026

Ein PSI-Bericht vom 2. Dezember 2026, 08:05 Uhr, zeigte in der mobilen Ansicht
erneut die Meldung, dass der Chrome User Experience Report für diese Seite
keine ausreichenden realen Nutzungsdaten enthält („No Data“). Eine spätere
Berichtsansicht blieb beim Laden; der Befund ließ sich dort nicht erneut
vollständig anzeigen.

| Merkmal | Ergebnis |
| --- | --- |
| Geprüfte Seite | `https://cupcal.af-software.app/` |
| PSI-Prüfdatum | 2. Dezember 2026, Bericht um ca. 08:05 Uhr |
| Geräteklasse mit angezeigtem Feldbefund | Mobil (PHONE): keine ausreichenden CrUX-Daten, kein INP-Wert |
| Desktop | Angefragt, aber die Felddatenanzeige blieb beim Laden; kein verifizierbarer Wert |
| Domain-/Origin-Daten | Nicht abrufbar; die API lieferte kein Ergebnisobjekt |
| Rollierender Zeitraum | PSI beschreibt CrUX als rollierenden 28-Tage-Zeitraum; bei „No Data“ wurden keine konkreten Start- und Enddaten angezeigt |
| Datenumfang | Für die mobile Seiten-URL nicht ausreichend; keine Stichproben- oder Besuchszahl angezeigt. Desktop und Origin bleiben ungeklärt |
| API-Antwort | Mobile und Desktop jeweils HTTP 429 wegen ausgeschöpftem Tageskontingent; kein Felddaten- oder INP-Wert aus diesen Antworten |

Damit ist nur der mobile Seitenbefund für diesen Bericht bestätigt. Die
fehlende CrUX-Abdeckung ist kein INP-Wert von null und sagt nichts über die
tatsächliche Interaktionslatenz aus. Desktop- und Origin-Daten konnten in
dieser Nachprüfung nicht bestätigt werden. Die Lighthouse-Laborwerte im
folgenden Abschnitt bleiben klar davon getrennt.

## Eigene Web-Vitals-Felderfassung

Die Website erfasst LCP, CLS und INP zusätzlich über das vorhandene
`web-vitals`-Paket. Pro Seitenaktivierung wird beim Verlassen höchstens ein
letzter Wert je verfügbarer Kennzahl an die vorhandene Replit-Analytics-
Schnittstelle gesendet:

| Ereignis | Kennzahl | Eigenschaften |
| --- | --- | --- |
| `web_vital_lcp` | LCP | `value_ms`, `rating`, `page_type` |
| `web_vital_cls` | CLS | `value`, `rating`, `page_type` |
| `web_vital_inp` | INP | `value_ms`, `rating`, `page_type` |

`page_type` trennt die Startseite (`home`) von den Themenseiten (`topic`).
Konkrete URLs, Messungskennungen, Interaktionselemente und Eingaben werden
nicht in diese CupCal-Ereignisse aufgenommen. Messwerte bleiben bis zum
Seitenende im Arbeitsspeicher; ohne vorhandene Analytics-Schnittstelle sendet
CupCal keine Ereignisse. Die Schnittstelle wird nur verwendet, wenn
Replit-Analytics in den Veröffentlichungseinstellungen aktiviert ist.

### Erste Live-Auswertung vom 7. Dezember 2026

Die Ereignisse wurden in den Analytics-Daten der veröffentlichten Website
`https://cupcal.af-software.app` gefunden. Die Abfrage umfasste den Zeitraum
**30. November 2026, 00:27:20 bis 7. Dezember 2026, 00:27:20 UTC**. Die
beobachteten Ereignisse stammen vom 4. bis 6. Dezember. Die Perzentile wurden
exakt aus den vorhandenen Ereigniswerten berechnet.

| Seitenart | Kennzahl | Messwerte | Sitzungen im Dezember | p50 | p75 | Übermittelte Bewertung |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| Startseite (`home`) | LCP | 12 | 5 | 476 ms | 648 ms | gut |
| Startseite (`home`) | CLS | 7 | 4 | 0 | 0,067 | gut |
| Startseite (`home`) | INP | 2 | 1 | 296 ms | 296 ms | verbesserungswürdig |
| Themenseiten (`topic`) | LCP | 10 | 2 | 368 ms | 392 ms | gut |
| Themenseiten (`topic`) | CLS | 1 | 1 | 0 | 0 | gut |
| Themenseiten (`topic`) | INP | 0 | 0 | — | — | kein Messwert eingetroffen |

„Messwerte“ zählt übermittelte Kennzahl-Ereignisse, nicht verschiedene Personen.
Die Sitzungszahlen sind ungefähre Analytics-Sitzungen je Kennzahl innerhalb
des Dezember-Zeitraums; Sitzungen können sich zwischen den Kennzahlen
überschneiden. CupCal übermittelt die Werte beim Verlassen der Seite und nur,
wenn die jeweilige Kennzahl verfügbar ist. Die Zahlen bilden daher nicht alle
Seitenaufrufe ab.

Die bisher empfangenen LCP- und CLS-Ereignisse tragen die Bewertung „gut“.
Die zwei INP-Messwerte der Startseite wurden als „verbesserungswürdig“
bewertet; für Themenseiten liegt noch kein INP-Ereignis vor. Die Stichprobe ist
sehr klein und nicht repräsentativ. Insbesondere lässt sich aus den zwei
Startseiten-INP-Ereignissen noch keine belastbare Aussage über die typische
Interaktionsleistung ableiten.

Das sind **eigene Replit-Analytics-Ereignisse**, keine CrUX-Felddaten. Sie
ändern nicht die zuvor dokumentierten PageSpeed-Insights-/CrUX-Befunde und
dürfen nicht als CrUX-Stichprobe ausgegeben werden.

## Mobiler Labortest aller Website-Seiten

Prüfung vom 22. November 2026 mit dem lokalen Produktionsbuild: Chromium im
390 × 844 Pixel großen Mobil-Viewport, 4-fache CPU-Drosselung, simuliertes 4G
mit 150 ms Latenz und ausgeschaltetem Cache. Je Seite wurden drei kalte
Seitenaufrufe ausgeführt; die Tabelle zeigt die Medianwerte.

| Seite | LCP vorher | LCP nachher | Laden vorher | Laden nachher | Höchster CLS nachher |
| --- | ---: | ---: | ---: | ---: | ---: |
| Startseite `/` | 800 ms | 844 ms | 1.688 ms | 1.494 ms | 0,036 |
| Kalender-App | 648 ms | 652 ms | 1.499 ms | 1.319 ms | 0,055 |
| Termine organisieren | 644 ms | 656 ms | 1.490 ms | 1.316 ms | 0,043 |
| Zeitangaben | 640 ms | 660 ms | 1.499 ms | 1.316 ms | 0,009 |

Die Messwerte zeigen keinen langsamen LCP: Auf allen vier Seiten blieb das
größte sichtbare Element eine Überschrift; der Median lag unter 0,9 Sekunden.
Der CLS blieb bei allen Seiten unter dem Grenzwert 0,1. Das sind lokale
Labormesswerte, keine Messwerte echter Nutzungsdaten und kein INP-Ersatz.

### Ursachen und Prioritäten

1. **Schriftdateien – größter überflüssiger Transfer:** Vorher luden fünf
   WOFF2-Dateien der drei Schriftfamilien insgesamt rund 113 KiB; einzelne
   Dateien benötigten im simulierten 4G etwa 650–930 ms. Space Mono wurde nur
   für kleine monospace Beschriftungen genutzt. Diese Familie wird jetzt durch
   die lokale System-Monospace-Schrift ersetzt: drei Dateien und rund 32 KiB
   weniger, ohne zusätzlichen Blocker für den LCP.
2. **JavaScript – beobachten, nicht weiter reduzieren:** Das Skript übertrug
   rund 62 KiB. Eine einzelne Messrunde sah auf der Startseite eine 58-ms-
   Hauptthread-Aufgabe; im abschließenden Wiederholungslauf war der Median
   aller Seiten 0 ms. Auf den Themenseiten wurden keine langen Aufgaben
   beobachtet. Der LCP blieb unter 0,9 Sekunden, daher wurde das
   Seitenverhalten nicht für einen kleineren Skript-Download umgebaut.
3. **Bilder – kein erkennbarer LCP-Verursacher:** Die größten Dateien waren
   das 31-KiB-App-Symbol und das 27-KiB-Website-Logo. Das LCP war jeweils die
   Überschrift; auf Themenseiten wird nur das Logo geladen.
4. **CSS – kein auffälliger Engpass:** Das übertragene Stylesheet war rund
   17 KiB groß. Es gab keinen Hinweis, dass es den sichtbaren Seitenaufbau
   verzögert.

Die erneute Messung bestätigte die gezielte Schriftkorrektur: von fünf auf drei
Font-Dateien und rund 32 KiB weniger Schrifttransfer pro Seite. Die
Ladezeit-Mediane der Themenseiten sanken gegenüber der Vorher-Messung um
174–183 ms; LCP und CLS blieben auf vergleichbarem Niveau.

Der separate mobile Layout-Test bei 320 Pixeln schlug fehl: Er meldete, dass
Themenseiten-Überschrift und fokussierte Links beim Prüfen nicht im sichtbaren
Ausschnitt lagen. Gleichzeitig meldete er weder horizontalen Überlauf noch
abgeschnittene Inhaltselemente. Dieser separate Fokus-/Viewport-Test ist nicht
Teil der LCP- und CLS-Ergebnisse und sollte unabhängig untersucht werden.

### Einschränkung externer Messdienste

Am 22. November 2026 antwortete die PageSpeed-Insights-API für alle vier
URLs mit HTTP 429 wegen des ausgeschöpften Tageskontingents. Auch die erneuten
PSI-Abfragen am 30. November und 1. Dezember wurden mit HTTP 429 abgewiesen.
Die letzte tatsächlich geladene CrUX-Meldung für die Startseite stammt vom
21. November 2026 und besagte, dass keine ausreichenden Felddaten vorliegen.
Die späteren fehlgeschlagenen Abrufe bestätigen diesen Datenstatus nicht. Die
oben aufgeführten Labormessungen wurden lokal ausgeführt und sind davon
unabhängig.

Der Messlauf ist mit `pnpm --filter @workspace/cupcal-website run
test:mobile-performance` wiederholbar; die CLS-Prüfung läuft mit
`pnpm --filter @workspace/cupcal-website run test:cls`.
