# Kontolöschung bei gesperrter Supabase-Mailvorlage

## Ergebnis und Grenze dieser Prüfung

App und öffentliche Website fordern den Löschlink mit `emailRedirectTo` an. Er
enthält die jeweilige Bestätigungsroute, `flow=cupcal-account-deletion` und
einen serverseitig signierten, 30 Minuten gültigen Löschcode. Die App oder
Website ruft die Lösch-API erst nach einem erfolgreichen Supabase-Codeaustausch
beziehungsweise einer vollständigen bestätigten E-Mail-Sitzung auf. Die API
prüft die Sitzung serverseitig mit Supabase, Signatur, Ablaufzeit und
Kontozuordnung.

**Ein echter E-Mail-Rücksprung in Browser und installierter Android-App ist
nicht bestanden.** Es wurden keine echten E-Mails versendet und keine Konten
gelöscht. Es stehen weder eine authentifizierte Supabase-Verwaltungssitzung
noch ein freigegebenes entbehrliches Postfach/Testkonto oder ein bedienbares
Android-Gerät mit installiertem CupCal-Build zur Verfügung.

Die vom Nutzer gemeldete schreibgeschützte Magic-Link-Vorlage ist als
Projektvoraussetzung bekannt. Ihre konkrete Sperrursache und der tatsächlich
gespeicherte HTML-Inhalt lassen sich mit den App-/Datenzugängen im Repository
nicht feststellen. Insbesondere wird nicht behauptet, dass ein bestimmtes
Supabase-Rollenprofil als Ursache nachgewiesen wurde.

## Berechtigung für die Vorlage

Supabase unterscheidet das Lesen und Ändern von E-Mailvorlagen und
Auth-Einstellungen. Laut offizieller Rollenbeschreibung können **Developer**
keine Projekteinstellungen ändern; **Read-Only** ist ebenfalls nicht
schreibberechtigt. Ein **Owner** oder **Administrator** muss im verwendeten
Projekt prüfen:

1. Welche Projektrolle die betroffene Dashboard-Sitzung besitzt.
2. Ob **Email Templates → Update** erlaubt ist.
3. Ob der Magic-Link-Link `{{ .ConfirmationURL }}` verwendet oder ein festes
   Ziel wie `{{ .SiteURL }}` enthält.

`{{ .ConfirmationURL }}` enthält bereits Supabases Verifizierungsadresse mit
dem angeforderten Rücksprung. Für selbst gebaute Vorlagen dokumentiert
Supabase außerdem `{{ .RedirectTo }}` statt eines festen `{{ .SiteURL }}`.
Ein im App-Code gesetztes `emailRedirectTo` ersetzt jedoch keinen fest
codierten Link in einer nicht änderbaren Vorlage.

Es wurde keine Auth-Konfiguration geändert. Ein Service-Role-Key im
Anwendungsserver ersetzt keine Freigabe zur Änderung der Dashboard- oder
Management-Konfiguration.

## Unterstützter Ersatz: Send Email Auth Hook

Wenn die Vorlage absichtlich unveränderbar bleiben muss, ist Supabases
**Send Email Hook** der unterstützte alternative Versandweg. Er ersetzt den
eingebauten E-Mailversand und benutzt die Dashboard-Vorlage nicht.

Die Einrichtung benötigt:

- einen berechtigten Projektverantwortlichen zum Aktivieren und Konfigurieren
  des Hooks;
- einen freigegebenen E-Mail-Anbieter und gegebenenfalls eine verifizierte
  Absenderdomain;
- einen vertrauenswürdigen Hook-Endpunkt oder eine Edge Function, die die
  Supabase-Webhook-Signatur prüft.

Der Hook erhält unter anderem `user`, `email_data.token_hash`,
`email_data.email_action_type` und `email_data.redirect_to`. Für die
CupCal-Löschanfrage mit Typ `magiclink` muss er einen HTTPS-Link zu Supabase
versenden, dessen Struktur so aussieht:

```text
https://<projekt-ref>.supabase.co/auth/v1/verify?token=<token_hash>&type=magiclink&redirect_to=<URL-kodierter-CupCal-Ruecksprung>
```

Dabei wird der vollständige angeforderte Rücksprung unverändert übernommen:

```text
Browser: https://<CupCal-Expo-Host>/auth/confirm?flow=cupcal-account-deletion&deletion_token=<signierter-Code>
Android: cupcal-android://auth/confirm?flow=cupcal-account-deletion&deletion_token=<signierter-Code>
```

Für den externen Website-Löschweg lautet der bestätigte Rücksprung:

```text
https://cupcal.af-software.app/konto-loeschen/bestaetigen/?flow=cupcal-account-deletion&deletion_token=<signierter-Code>
```

Diese HTTPS-URL muss vor dem Versand in der Supabase-Redirect-Allowlist
freigegeben sein. Der Eintrag wurde im Dashboard nicht überprüft oder
geändert. Die Website-Route ist vorab gerendert und nicht indexierbar.

Der Supabase-HTTPS-Link bleibt der Link in der E-Mail; erst Supabase führt
nach der einmaligen Auth-Prüfung zum Browserziel oder registrierten
Android-Schema. Der Hook darf weder selbst ein Konto löschen noch einen
Löschcode aus einer beliebigen eingehenden Anfrage erzeugen. Er darf Tokens
und vollständige Links nicht protokollieren. Ein erfolgreicher Hook-Aufruf
darf erst nach Annahme der Nachricht durch den Anbieter bestätigt werden.
Andere Auth-E-Mailtypen müssen weiterhin korrekt versendet werden, weil der
Hook den gesamten eingebauten Auth-Mailversand ersetzt.

**Ein eigener SMTP-Server allein ist kein Vorlagen-Workaround.** Er ändert
den Transport, nicht automatisch den in einer Vorlage festgelegten Link.
Auch ein Send Email Hook ist keine App-seitig aktivierbare Umgehung einer
fehlenden Supabase-Berechtigung.

## Implementierter IONOS-Hook-Endpunkt

Nach ausdrücklicher Freigabe und Auswahl von IONOS Maildiensten wurde im
API-Server ein Supabase Send Email Hook-Endpunkt ergänzt. Er prüft die
Standard-Webhooks-Signatur über den unveränderten Request-Body und sendet
E-Mails über `smtp.ionos.de` mit SSL/TLS auf Port 465. Der vollständige Wert
aus `email_data.redirect_to` wird als einzelner URL-Parameter an den
Supabase-HTTPS-Verifizierungslink übergeben; Browser- und
`cupcal-android://`-Rücksprünge bleiben dabei erhalten. Tokens und
SMTP-Fehlerdetails werden nicht protokolliert.

Der Hook verarbeitet die dokumentierten Verifizierungsarten, Einladungen,
Passwort-Wiederherstellungen, E-Mailänderungen (einschließlich beider
Bestätigungen bei sicherem E-Mailwechsel) sowie die dokumentierten
Sicherheitsbenachrichtigungen ohne Verifizierungstoken.

**Nicht als aktiv eingerichtet:** Die Supabase-Auth-Einstellung wurde bei
dieser Prüfung nicht eingesehen oder geändert; eine Aktivierung ist daher nicht
belegt. Bis der Send Email Hook im Supabase-Dashboard nachweislich aktiviert
ist, wird IONOS SMTP nicht als aktiv verwendet aufgeführt. Der Endpunkt im
Quellcode allein belegt keinen laufenden E-Mailversand.

Die öffentliche CupCal-Bereitstellung ist inzwischen unter
`https://cupcal.af-software.app` erreichbar; die API-Gesundheitsprüfung
antwortet. Diese Erreichbarkeit aktiviert den Auth-Hook jedoch nicht. Vor
echtem Versand müssen die IONOS-Mailboxdaten und das von Supabase erzeugte
Hook-Geheimnis sicher in den Replit-Secrets hinterlegt sowie die öffentliche
HTTPS-URL des API-Servers im Supabase-Dashboard eingetragen und der Hook dort
aktiviert werden. Bei dieser Prüfung wurde keine Änderung an der App-
Veröffentlichung oder Auth-Konfiguration vorgenommen.

## Dashboardstatus und empfohlene Konfiguration

Am 4. Dezember 2026 zeigte der bereitgestellte Supabase-Screenshot das Formular
„Add Send Email hook“ mit noch nicht gespeicherten Einstellungen: „Postgres“
war ausgewählt, es war keine Funktion gesetzt, und „Create hook“ war noch nicht
ausgeführt. Der aktivierte Schalter in diesem Entwurfsformular belegt deshalb
keine gespeicherte oder funktionierende Hook-Aktivierung. Für CupCal ist
„HTTPS“ statt „Postgres“ erforderlich.

Der produktive API-Endpunkt ist unter
`https://cupcal.af-software.app/api/v1/hooks/send-email` erreichbar. Die
Gesundheitsroute antwortete mit HTTP 200. Ein absichtlich ungültiger,
nicht versendender POST an den Hook antwortete mit HTTP 503, weil
`SUPABASE_AUTH_SEND_EMAIL_HOOK_SECRET` in der Produktionsumgebung fehlt. Auch
`IONOS_SMTP_USER` und `IONOS_SMTP_PASSWORD` sind dort nicht hinterlegt. Es
wurde keine E-Mail versendet; der Hook ist noch nicht versandbereit.

Für eine spätere Aktivierung müssen diese Punkte zusammenpassen:

1. In Supabase **Authentication → Hooks → Send Email** den Hook-Typ **HTTPS**
   wählen und als URL
   `https://cupcal.af-software.app/api/v1/hooks/send-email` eintragen.
2. Das Supabase-Hook-Geheimnis im Format `v1,whsec_…` sicher in Supabase und
   als Replit-Secret `SUPABASE_AUTH_SEND_EMAIL_HOOK_SECRET` hinterlegen.
3. Die IONOS-Mailbox als Replit-Produktions-Secrets
   `IONOS_SMTP_USER` und `IONOS_SMTP_PASSWORD` bereitstellen. Der Endpunkt
   verwendet `smtp.ionos.de` mit SSL/TLS auf Port 465.
4. Den Hook erst aktivieren, wenn alle drei Secrets vorhanden sind und ein
   entbehrliches Testkonto mit zugänglichem Postfach für einen kontrollierten
   Versand bereitsteht. Das Aktivieren ersetzt Supabases eingebauten Versand
   für alle Auth-E-Mailtypen, nicht nur für Kontolöschungen.

## Prüfung nach dem erneuten Publish (5. Dezember 2026)

Der Nutzer bestätigte, dass der HTTPS-Hook in Supabase gespeichert und aktiv
ist. Die vier erforderlichen Produktions-Secrets wurden nur auf Vorhandensein
geprüft, nicht ausgelesen. Nach dem erneuten Publish antwortete ein absichtlich
ungültiger, nicht versendender Hook-Aufruf mit HTTP 401 statt HTTP 503; damit
erkennt die veröffentlichte Revision den Hook-Schlüssel und weist ungültige
Signaturen zurück.

Ein kontrollierter Passwort-Reset-Versuch für das konfigurierte Testpostfach
löste einen Hook-Aufruf aus, der mit HTTP 200 endete. Der Handler antwortet erst
nach erfolgreichem `sendMail`; IONOS hat die Nachricht daher angenommen. Der
Supabase-Client meldete für denselben Versuch jedoch HTTP 400. Der Nutzer
meldete zunächst, dass die Nachricht noch nicht angekommen war, bestätigte
später aber den Eingang derselben E-Mail. Es wurde kein zweiter Versand
ausgelöst und kein Link geöffnet. Damit sind SMTP-Annahme und tatsächliche
Zustellung bestätigt; der HTTP-400-Befund des Supabase-Clients bleibt ungeklärt
und sollte getrennt untersucht werden.

Secrets dürfen weder in Chatnachrichten noch in Screenshots oder Quellcode
eingetragen werden. Der Test muss den Versand in einem Testpostfach bestätigen;
ein erfolgreicher API-Healthcheck oder HTTP-Status allein genügt dafür nicht.

## Sicherheitsprüfungen ohne echte Kontolöschung

Die lokalen Tests prüfen:

- Browser- und native Rücksprünge behalten Löschkennung und signierten Code.
- `sb_flow_id` und das ältere `flow_id` werden dem PKCE-Codeaustausch
  zugeordnet, sofern Supabase sie liefert.
- Abgelaufene oder bereits verwendete Auth-Codes führen zu keiner
  Löschanfrage; eine bestehende Sitzung wird nicht als Ersatz verwendet.
- Eine Löschkennung ohne E-Mail-Auth-Nachweis und ein Link ohne signierten
  Löschcode führen zu keiner Löschanfrage.
- Der serverseitige Tokencheck weist falsche Signaturen, abgelaufene Codes
  und die Zuordnung zu einem anderen angemeldeten Konto zurück.

Die Einmaligkeit des E-Mail-Auth-Codes wird von Supabase erzwungen. Der
separate signierte CupCal-Löschcode besitzt keine eigene persistente
Verbrauchsliste; die lokalen Tests behaupten daher keinen zusätzlichen
serverübergreifenden Einmalverbrauch dieses isolierten Codes.

Es gibt bewusst keinen Fallback, der einen normalen Login allein aufgrund
eines lokal gespeicherten Löschwunschs in eine Kontolöschung umdeutet.

## Noch auszuführende echte Plattformprüfung

Nach freigegebener Konfiguration sind getrennte, entbehrliche Testkonten mit
zugänglichen Postfächern und ein installierter Android-Build nötig. Die
folgenden Ergebnisse sind **offen, nicht bestanden**:

| Prüfung | Status |
| --- | --- |
| Frische E-Mail öffnet die CupCal-Bestätigung in der Browser-Vorschau | Nicht ausgeführt |
| Frische E-Mail öffnet die Bestätigung in installierter Android-App, kalt und bereits geöffnet | Nicht ausgeführt |
| Gültiger Link löscht ausschließlich das zugehörige entbehrliche Testkonto | Nicht ausgeführt |
| Derselbe echte E-Mail-Link wird nach erster Verwendung abgewiesen | Nicht ausgeführt |
| Abgelaufener echter Link löscht kein Konto | Nicht ausgeführt |
| Link und angemeldetes Konto passen nicht zusammen; kein Konto wird gelöscht | Nicht ausgeführt |

Bei der Diagnose dürfen nur Zielhost, Pfad, Parameternamen, HTTP-Status und
bereinigte Fehlercodes festgehalten werden. Keine vollständigen Links,
Auth-Codes, Token oder Kontodaten in Testberichten speichern. Ein äußerer
Gmail-/Google-Linkwrapper beweist für sich allein nicht, welches Ziel
Supabase anschließend verwendet.

## Offizielle Quellen

- [Supabase: Rollen und Zugriffssteuerung](https://supabase.com/docs/guides/platform/access-control)
- [Supabase: E-Mailvorlagen und Variablen](https://supabase.com/docs/guides/auth/auth-email-templates)
- [Supabase: Redirects und E-Mailvorlagen](https://supabase.com/docs/guides/auth/redirect-urls)
- [Supabase: Send Email Hook](https://supabase.com/docs/guides/auth/auth-hooks/send-email-hook)
- [Supabase: Eigener SMTP-Server](https://supabase.com/docs/guides/auth/auth-smtp)
