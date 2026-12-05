# Supabase-Konfiguration

CupCal initialisiert den gemeinsamen Supabase-Client nur, wenn beide Expo-Variablen gesetzt sind:

- `EXPO_PUBLIC_SUPABASE_URL` — Basis-Projekt-URL des Supabase-Projekts
- `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY` — öffentlicher Publishable Key

Die Projekt-URL muss auf die Supabase-Projektbasis zeigen, zum Beispiel
`https://<projekt-ref>.supabase.co`. Hänge weder `/rest/v1` noch
`/auth/v1` an; Supabase ergänzt die passenden API-Pfade selbst.

Die Variablen müssen beim Starten des Expo-Entwicklungsservers beziehungsweise beim Erstellen des Web-Bundles verfügbar sein. Falls keine `EXPO_PUBLIC_*`-Variablen gesetzt sind, übernimmt CupCal dafür `SUPABASE_URL` und `SUPABASE_ANON_KEY` aus der Replit-Umgebung. Nach einer Änderung muss der Entwicklungsserver neu gestartet oder das Bundle neu erstellt werden.

Für EAS-Builds müssen `EXPO_PUBLIC_SUPABASE_URL` und
`EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY` im Expo-Projekt unter der Umgebung
hinterlegt sein, die zum EAS-Profil gehört: Das Preview-Profil verwendet
`preview`, das Android-Produktionsprofil `production`. Beide Expo-Umgebungen
müssen beide Variablen enthalten. Prüfe oder ergänze sie im Expo-Dashboard unter
**Project → Environment variables** in der jeweils passenden Umgebung. Falls
Werte fehlen, übernimm die Supabase-Projektbasis-URL und ausschließlich den
öffentlichen Publishable-Key aus dem Replit-Secrets-Speicher; verwende niemals
einen Service-Role- oder Secret-Key. Gib Werte nicht in Chat, Logs oder
Build-Ausgaben ein. `eas env:list preview` und `eas env:list production`
zeigen, ob die Variablennamen hinterlegt sind. Änderungen wirken sich erst auf
neu erstellte App-Builds aus.

### Prüfung vor EAS-Builds

Der Hook `eas-build-pre-install` prüft beide öffentlichen Variablen, bevor
EAS Abhängigkeiten installiert und den nativen Build vorbereitet. Fehlen
Werte, ist die Projektadresse keine HTTPS-Basisadresse oder ist der Schlüssel
kein öffentlicher Publishable-/Legacy-Anon-Key, bricht der Build mit einer
deutschen Meldung ab. Variablenwerte werden nicht ausgegeben. Bei einem Fehler
ergänze die genannten Variablen in der Umgebung des ausgewählten EAS-Profils
(Preview: `preview`, Produktion: `production`) und starte den Build danach neu.

Die Prüfung verwendet bewusst nur die beiden `EXPO_PUBLIC_SUPABASE_*`
Buildvariablen und keinen stillen Rückgriff auf serverseitige Variablen.
Sie prüft nur das Format, nicht die Signatur eines Legacy-JWT, die
Projektzugehörigkeit oder die tatsächliche Erreichbarkeit von Supabase.
Sie verändert weder Expo-Variablen noch Provider-Einstellungen.
Der Entwicklungsstart und sein bestehender Fallback bleiben unverändert.

Die Prüfung lässt sich mit `pnpm run validate:build-config` im App-Verzeichnis
aufrufen. `pnpm run test:build-config` verwendet ausschließlich erfundene
Testwerte und startet keinen Build.

### Verbindungsprüfung vor dem Go Live

Am 5. Dezember 2026 bestanden die formale Android-Build-Konfigurationsprüfung
und 17 zugehörige Tests. Zusätzlich antwortete ein lesender Aufruf an Supabase
Auth Settings mit HTTP 200. Dabei wurden weder URL noch Schlüssel ausgegeben.
Das bestätigt die Supabase-Erreichbarkeit aus der Replit-Umgebung, aber nicht,
dass ein nativer Android-Build die Variablen eingebettet hat.

Ein Android-Gerät oder lokales Android-Debug-Bridge-Ziel war in der Umgebung
nicht verfügbar. Gemäß der Projektregel wurde vor dem Go Live kein echter
Gerätetest durchgeführt. Der Smoke-Test eines installierten nativen Android-
Builds bleibt daher offen; die obigen automatisierten Prüfungen ersetzen ihn
nicht.

Beide Werte werden in den nativen und Web-Client eingebettet und sind öffentlich sichtbar. Verwende hier ausschließlich den Publishable Key, niemals einen Service-Role-Key. Ohne vollständige Konfiguration bleibt die App nutzbar; CupCal gibt eine verständliche Warnung in der Entwicklerkonsole aus. Der Status und die Meldung sind außerdem über `isSupabaseConfigured` und `supabaseConfigurationMessage` aus `services/supabase` verfügbar.

Der Web-Client speichert Auth-Sitzungen über AsyncStorage. Auf iOS speichert
`expo-secure-store` die Supabase-Werte in der Keychain; auf Android verschlüsselt
es sie mit einem Schlüssel aus dem Android Keystore. Die iOS-Keychain-Einträge
sind auf das entsperrte Gerät beschränkt und werden nicht auf andere Geräte
migriert. Die automatische Token-Erneuerung bleibt aktiv.

Beim ersten Zugriff auf jeden Supabase-Sitzungsschlüssel wird ein vorhandener
AsyncStorage-Wert zuerst in den geschützten Speicher kopiert und erst danach
aus AsyncStorage entfernt. Scheitert das sichere Schreiben, bleibt der alte
Wert erhalten und der Fehler wird weitergegeben; die Sitzung wird nicht
still verworfen. Die Abmeldung versucht zunächst die globale Supabase-Abmeldung.
Wenn diese wegen fehlendem Netzwerk oder eines anderen Serverfehlers scheitert,
entfernt CupCal die Sitzung lokal und prüft den gespeicherten Zustand. Dann wird
angezeigt, dass dieses Gerät abgemeldet ist, die Abmeldung anderer Geräte aber
nicht bestätigt werden konnte. Lässt sich die lokale Sitzung nicht sicher
löschen oder prüfen, zeigt CupCal einen Fehler und meldet keinen erfolgreichen
Abschluss. Vor dem lokalen Fallback prüft CupCal außerdem, dass noch dieselbe
Sitzung aktiv ist; ein inzwischen angemeldetes anderes Konto wird nicht
abgemeldet. Der Adapter gilt auch für PKCE-Verifier, damit native
Auth-Rücksprünge weiterhin funktionieren. Die Migration läuft beim Start nur
bei Zugriff auf den jeweiligen Schlüssel.

### Geräteprüfung: Sitzungsspeicher

Die automatisierten Tests verwenden einen persistenten Speicher-Dummy. Sie
prüfen die Adapterlogik für iOS und Android, aber nicht die native iOS-Keychain
oder den Android Keystore. Ein Simulator ist ebenfalls kein Nachweis für die
Speicherung auf echter Gerätehardware.

Auf einem echten iPhone und Android-Gerät jeweils mit einem nativen CupCal-Build
oder der Expo-Go-Vorschau prüfen:

1. Mit einem Testkonto anmelden und warten, bis der angemeldete Zustand sichtbar
   ist.
2. CupCal vollständig beenden (iOS: App im App-Umschalter schließen; Android:
   App-Info → **Beenden erzwingen**).
3. CupCal erneut starten und prüfen, dass das Konto weiter angemeldet ist.
4. In CupCal abmelden, die App erneut vollständig beenden und starten.
5. Prüfen, dass die App abgemeldet bleibt und geschützte Kontofunktionen eine
   neue Anmeldung verlangen.
6. Gerät, Betriebssystemversion, App-Version und verwendeten App-Modus
   (nativer Build oder Expo Go) sowie Abweichungen eintragen.

**Ergebnisstand: 16. November 2026 — laut Nutzerrückmeldung auf beiden
Plattformen bestanden.** Gerätemodelle, Betriebssystemversionen und App-Modus
(nativer Build oder Expo Go) wurden nicht mitgeteilt. Es wurden keine
Plattformabweichungen gemeldet. Die Tabelle hält diese fehlenden Angaben fest;
automatisierte Tests oder Simulatorläufe allein gelten weiterhin nicht als
Geräteergebnis.

| Plattform | Sitzung nach erzwungenem Beenden erhalten | Abmeldung nach Neustart wirksam | Gerät / Version / Abweichungen |
| --- | --- | --- | --- |
| iOS | Bestanden (laut Nutzerrückmeldung) | Bestanden (laut Nutzerrückmeldung) | Modell, Version und App-Modus nicht erfasst; keine Abweichung gemeldet |
| Android | Bestanden (laut Nutzerrückmeldung) | Bestanden (laut Nutzerrückmeldung) | Modell, Version und App-Modus nicht erfasst; keine Abweichung gemeldet |

### Zusatzprüfung: Abmeldung ohne Netzwerk

Die Adaptertests simulieren einen nicht erreichbaren Supabase-Server und prüfen,
dass CupCal nach einem fehlgeschlagenen globalen Abmeldeversuch die Sitzung
lokal entfernt. Auf echten iOS- und Android-Geräten zusätzlich prüfen:

1. Mit einem Testkonto anmelden und den angemeldeten Zustand abwarten.
2. WLAN und mobile Daten ausschalten beziehungsweise den Flugmodus aktivieren.
3. In CupCal **Abmelden** wählen. Erwartet wird eine lokale Abmeldung mit dem
   Hinweis, dass die Abmeldung auf anderen Geräten nicht bestätigt werden konnte.
4. CupCal vollständig schließen und offline erneut öffnen. Die Sitzung darf
   nicht wieder erscheinen.
5. Netzwerk wieder einschalten und CupCal erneut öffnen. Das Konto muss
   weiterhin abgemeldet sein; geschützte Kontofunktionen verlangen eine neue
   Anmeldung.
6. Gerät, Betriebssystemversion, CupCal-Version, App-Modus und Abweichungen
   dokumentieren.

Wenn die sichere lokale Löschung fehlschlägt, darf CupCal keinen Erfolg anzeigen.
Es muss klar melden, dass die Sitzung möglicherweise wiederhergestellt werden
kann, und die Abmeldung offenlassen.

**Ergebnisstand:** Laut Nutzerrückmeldung blieben iOS und Android nach der
Offline-Abmeldung, dem erneuten Öffnen ohne Netzwerk und der Rückkehr ins
Netzwerk abgemeldet. Gerätemodell, Betriebssystemversion, CupCal-Version und
App-Modus wurden nicht mitgeteilt; es wurden keine Abweichungen gemeldet.

| Plattform | Offline-Abmeldung | Offline-App-Neustart | Nach Rückkehr des Netzwerks | Gerät / Version / App-Modus |
| --- | --- | --- | --- | --- |
| iOS | Bestanden (laut Nutzerrückmeldung) | Bestanden (laut Nutzerrückmeldung) | Bestanden (laut Nutzerrückmeldung) | Nicht erfasst; keine Abweichung gemeldet |
| Android | Bestanden (laut Nutzerrückmeldung) | Bestanden (laut Nutzerrückmeldung) | Bestanden (laut Nutzerrückmeldung) | Nicht erfasst; keine Abweichung gemeldet |

### Zusatzprüfung: vollständiger Geräte-Neustart

Die Ergebnisse oben decken das erzwungene Beenden und erneute Starten der App
ab, nicht das Ausschalten und erneute Einschalten des Geräts. Für diese
Zusatzprüfung auf beiden echten Geräten:

1. CupCal im angegebenen App-Modus öffnen, mit einem Testkonto anmelden und
   warten, bis der angemeldete Zustand angezeigt wird.
2. Das iPhone beziehungsweise Android-Gerät über das Betriebssystem vollständig
   ausschalten und wieder einschalten. Ein App-Neustart allein genügt nicht.
3. Das Gerät entsperren, CupCal starten und warten, bis die
   Sitzungswiederherstellung abgeschlossen ist.
4. Prüfen, ob CupCal weiterhin das Testkonto als angemeldet anzeigt. Abweichungen
   oder Fehlermeldungen notieren.
5. Gerätemodell, Betriebssystemversion, CupCal-Version und App-Modus
   (installierter nativer Build oder Expo Go) dokumentieren.

**Ergebnisstand:** Laut Nutzerrückmeldung blieb die Sitzung sowohl auf iOS als
auch auf Android nach einem vollständigen Geräte-Neustart erhalten. Gerätemodell,
Betriebssystemversion, CupCal-Version und App-Modus wurden nicht erfasst; laut
Nutzer waren diese Angaben nicht erforderlich. Es wurden keine Abweichungen
gemeldet.

| Plattform | Sitzung nach vollständigem Geräte-Neustart | Gerät / Betriebssystem / CupCal-Version / App-Modus / Abweichungen |
| --- | --- | --- |
| iOS | Bestanden (laut Nutzerrückmeldung) | Details nicht erfasst; keine Abweichung gemeldet |
| Android | Bestanden (laut Nutzerrückmeldung) | Details nicht erfasst; keine Abweichung gemeldet |

### Gerätewechsel, Neuinstallation und Backup-Wiederherstellung

Der Sitzungsadapter ist für einen fehlenden nativen Schlüssel fail-closed:
Liefert SecureStore keinen Wert und existiert auch kein alter AsyncStorage-Wert,
lädt Supabase keine Sitzung. Ein neuer Gerätespeicher bleibt damit abgemeldet;
geschützte Kontofunktionen benötigen eine neue Anmeldung. Tests mit
Speicher-Doubles bestätigen diesen Ablauf für Android und iOS. Sie simulieren
keine System-Backups oder echten Geräte.

| Fall | Erwartetes Verhalten laut Plattformkonfiguration | Geräteprüfung |
| --- | --- | --- |
| iOS: App-Update oder Neustart auf demselben iPhone | Keychain-Sitzung bleibt normalerweise verfügbar | Nicht auf echter Hardware geprüft |
| iOS: Neuinstallation mit gleicher Bundle-ID auf demselben iPhone | Keychain-Daten können die Deinstallation überdauern; eine bestehende Sitzung kann deshalb wieder erscheinen. Das ist laut Expo nicht garantiert. | Nicht auf echter Hardware geprüft |
| iOS: Backup eines anderen iPhones auf neuem Gerät | `WHEN_UNLOCKED_THIS_DEVICE_ONLY` verhindert die Migration dieses Keychain-Eintrags; ohne anderen gespeicherten Wert startet CupCal abgemeldet. | Nicht auf echter Hardware geprüft |
| Android: App-Update oder Neustart auf demselben Gerät | SecureStore-Sitzung bleibt mit dem lokalen Keystore-Schlüssel verfügbar. | Nicht auf echter Hardware geprüft |
| Android: Neuinstallation oder Wiederherstellung auf einem anderen Gerät | Android entfernt den Keystore-Schlüssel bei Deinstallation; das SecureStore-Plugin nimmt seine SharedPreferences von Cloud-Backup und Geräteübertragung aus. Ohne Schlüssel startet CupCal abgemeldet. | Nicht auf echter Hardware geprüft |

Die Android-Backup-Ausschlüsse stammen aus der Standardkonfiguration des
`expo-secure-store`-Plugins (`configureAndroidBackup: true`); `app.json`
verwendet das Plugin ohne abweichende Optionen. iOS verwendet in
`services/supabase.ts` ausdrücklich `WHEN_UNLOCKED_THIS_DEVICE_ONLY`.
Die Supabase-Tests bestätigen zusätzlich: Wenn nach einer simulierten
Wiederherstellung der geschützte Gerätespeicher leer ist, gibt `getSession()`
keine Sitzung zurück und keinen Fehler aus.

### Android-Prüfung auf echter Hardware

Diese Prüfung muss mit einem installierten nativen CupCal-Build unter der
Paketkennung `de.cup.calendar` erfolgen; Expo Go prüft nicht dieselben
Installations- und Backup-Grenzen. Vor der Deinstallation ein Testkonto
verwenden und sicherstellen, dass benötigte Favoriten synchronisiert sind.
Eine Neuinstallation kann die lokale Sitzung entfernen. Für Cloud-Wiederherstellung
oder Geräteübertragung ein Ersatz- beziehungsweise Zielgerät verwenden; das
Hauptgerät nicht allein für diesen Test zurücksetzen und keine vorhandenen
Zieldaten ohne Sicherung überschreiben.

1. **App-Update und Neustart:** Falls ein neueres CupCal-Update verfügbar ist,
   es aus Google Play installieren. Danach CupCal beenden und erneut öffnen;
   auf demselben Gerät soll die Sitzung erhalten bleiben. Ohne verfügbares
   Update den Updatefall als nicht geprüft notieren.
2. **Neuinstallation:** CupCal auf dem Testgerät deinstallieren und mit derselben
   Paketkennung erneut installieren. CupCal soll ohne übertragbaren Schlüssel
   nutzbar abgemeldet starten und eine neue Anmeldung verlangen.
3. **Cloud-Backup:** Ein Backup auf ein Ersatzgerät oder ein frisch
   eingerichtetes Android-Gerät wiederherstellen und CupCal installieren. Die
   Sitzung soll nicht aus dem Backup wiederhergestellt werden; CupCal soll ohne
   fehlerhaften Sitzungszustand eine neue Anmeldung verlangen.
4. **Geräteübertragung:** CupCal mit der Android-Geräteübertragung auf ein
   anderes Gerät übernehmen. Prüfen, dass es dort ebenfalls abgemeldet und
   ohne Fehler startet.
5. Vor und nach jedem Fall Modell, Android-Version, CupCal-Version,
   App-Modus und Sitzungsergebnis notieren.

**Ergebnisstand:** Auf Wunsch des Nutzers waren alle vier Hardwareprüfungen
nicht erforderlich. Sie wurden daher nicht durchgeführt; es liegen keine
Geräteergebnisse vor. Die Speicheradaptertests bestätigen nur das Verhalten bei
fehlendem Geräteschlüssel, nicht die tatsächliche Backup- oder
Wiederherstellungsausführung auf Android-Geräten.

| Fall | Geräteprüfung | Gerät / Android-Version / CupCal-Version / App-Modus |
| --- | --- | --- |
| App-Update und Neustart auf demselben Gerät | Nicht erforderlich laut Nutzerrückmeldung; nicht geprüft | Nicht erfasst |
| Neuinstallation auf demselben Gerät | Nicht erforderlich laut Nutzerrückmeldung; nicht geprüft | Nicht erfasst |
| Wiederherstellung aus Cloud-Backup | Nicht erforderlich laut Nutzerrückmeldung; nicht geprüft | Nicht erfasst |
| Übertragung auf ein anderes Gerät | Nicht erforderlich laut Nutzerrückmeldung; nicht geprüft | Nicht erfasst |

**Ergebnisstand:** Eine iOS-Prüfung auf echter Hardware wurde auf Wunsch nicht
durchgeführt und ist für diesen Abschluss nicht erforderlich. Die Tabelle
kennzeichnet die Fälle daher weiterhin als nicht auf echter Hardware geprüft.
Die erwarteten Ergebnisse beruhen auf der Plattformkonfiguration, der
Expo-/Apple-Dokumentation und automatisierten Adaptertests; besonders die
Aufbewahrung der Keychain nach einer Neuinstallation ist nicht garantiert.

Dokumentation:

- [Expo SecureStore – Plattformverhalten und Android-Backups](https://docs.expo.dev/versions/v58.0.0/sdk/securestore/)
- [Apple – `WhenUnlockedThisDeviceOnly`](https://developer.apple.com/documentation/security/ksecattraccessiblewhenunlockedthisdeviceonly)

## Benutzerprofile

Supabase Auth ist die Quelle für Konten, E-Mail-Adressen und Anmeldedaten. Diese
Konten stehen unter **Authentication → Users** beziehungsweise intern in
`auth.users`. CupCal verwendet zusätzlich `public.user_profiles` für optionale
Profilfelder und Rollenflags; Passwörter oder E-Mail-Adressen werden dort nicht
dupliziert.

Migration `0006_user_profiles.sql` legt ein Profil für neue Auth-Benutzer
automatisch an und trägt bereits vorhandene Auth-Benutzer nach. Führe die
Migration einmal im SQL Editor des richtigen Supabase-Projekts oder über den
autorisierten Migrationsweg aus. Sie zielt auf die SQL-Tabelle
`public.user_profiles`. Neue Profile enthalten die Auth-User-ID, einen
optionalen Anzeigenamen aus den Auth-Metadaten, sichere Standardwerte für
`is_admin` und `is_pro` sowie Zeitstempel.

Row-Level-Security erlaubt angemeldeten Benutzern nur das Lesen des eigenen
Profils. Die App kann daher keine fremden Profile auflisten und keine
Admin- oder Pro-Rechte selbst setzen. Das Supabase-Dashboard beziehungsweise
ein vertrauenswürdiger Server kann die Tabellenzeilen weiterhin verwalten.

## E-Mail-Bestätigung, Passwort-Wiederherstellung und Redirects

Im Browser verwendet CupCal die HTTPS-Adresse der gerade geöffneten App-Vorschau
mit dem Pfad `/auth/reset`. Diese vollständige Adresse muss in Supabase unter
**Authentication → URL Configuration → Redirect URLs** freigegeben sein. Für
native Builds bleibt zusätzlich `cupcal-android://auth/reset` als Redirect-URL
eingetragen. Die native URI funktioniert nicht als Ziel in einem normalen
Browser.

Für Registrierungs- und erneut angeforderte Bestätigungs-E-Mails muss außerdem
`cupcal-android://auth/confirm` als Redirect-URL freigegeben sein. CupCal
verwendet für die Bestätigung den PKCE-Ablauf: Supabase muss nach dem Klick
einen Code an diese Adresse zurückgeben, den CupCal gegen eine Sitzung tauscht.
Die Sitzung wird auf nativen Geräten geschützt gespeichert und beim nächsten
Start geladen. Vorhandene AsyncStorage-Sitzungen werden beim ersten Zugriff
übernommen; im Web bleibt AsyncStorage unverändert.

### Öffentliche Web-Kontolöschung

Der öffentliche Browserablauf fordert die Löschung auf der CupCal-Website an
und kehrt für die E-Mail-Bestätigung zu dieser Website-Route zurück:

```text
https://cupcal.af-software.app/konto-loeschen/bestaetigen/
```

Vor dem echten Versand muss ein Projektverantwortlicher genau diese HTTPS-URL
unter **Authentication → URL Configuration → Redirect URLs** freigeben. Die
Bestätigungsseite tauscht den Supabase-PKCE-Code im Browser gegen eine Sitzung
und ruft danach den bestehenden, sitzungs- und kontogebundenen Löschendpunkt
auf. Eine nicht freigegebene URL kann auf die Supabase-Site-URL zurückfallen;
das ist kein erfolgreicher Löschablauf. Die Redirect-Freigabe wurde im
Dashboard nicht überprüft oder geändert.

### Native App-Link

Die native App verwendet in `app.json` das URL-Schema `cupcal-android`. Der von
CupCal angeforderte Bestätigungsrücksprung lautet in einem installierten
Android- oder iOS-Build:

```text
cupcal-android://auth/confirm?flow=cupcal-email-confirmation
```

Der Passwort-Rücksprung lautet:

```text
cupcal-android://auth/reset?flow=cupcal-password-reset
```

Die Query-Parameter `code` und `flow_id` (oder bei älteren Token-Links
`access_token` und `refresh_token`) werden von Supabase an diesen Rücksprung
angehängt. Der
Wiederherstellungsbildschirm tauscht den Code gegen eine Sitzung und verarbeitet
sowohl den Kaltstart-Link als auch URL-Ereignisse bei bereits geöffneter App.

Vor dem Versand echter Auth-E-Mails müssen beide Basis-URIs in Supabase unter
**Authentication → URL Configuration → Redirect URLs** exakt zugelassen sein:

```text
cupcal-android://auth/confirm
cupcal-android://auth/reset
```

Die URI muss ohne Query-Parameter eingetragen werden. Prüfe vor einem
Gerätetest, dass der Eintrag in der Redirect-Allowlist des verwendeten
Supabase-Projekts gespeichert ist. Die Konfiguration im Repository bestätigt
nur das App-Schema und die Route; sie bestätigt nicht den Inhalt des
Supabase-Dashboards.

### Prüfung von `sb_flow_id`

**Ergebnis vom 16. November 2026:** Laut Rückmeldung steht im verwendeten
Supabase-Projekt bereits die Redirect-Regel
`cupcal-android://auth/confirm**`. Sie wurde deshalb nicht geändert.
Supabases Redirect-Dokumentation beschreibt `**` als Platzhalter für eine
beliebige Zeichenfolge. Die Regel lässt damit auch Query-Parameter wie
`flow=cupcal-email-confirmation` und `sb_flow_id=<Flow-ID>` am
Bestätigungsziel zu.

CupCal liest `sb_flow_id` (mit Rückwärtskompatibilität für `flow_id`) aus der
Bestätigungsroute und übergibt den Wert beim PKCE-Codeaustausch an Supabase.
Automatisierte Tests prüfen diese Übergabe. Der gemeldete Linktest wurde in
Expo Go angefordert und führte zur Site URL. Dieser Test bestätigt nicht, ob
Supabase das native CupCal-Schema akzeptiert: Expo dokumentiert, dass
`Linking.createURL` in Expo Go eine `exp://.../--/...`-Adresse erzeugt. Diese
Adresse wird von `cupcal-android://auth/confirm**` nicht abgedeckt; der
Site-URL-Fallback ist in diesem Modus daher zu erwarten.

Für den vollständigen Nachweis muss die Bestätigung aus einem installierten
nativen Entwicklungs- oder Release-Build angefordert werden. Dort verwendet
`Linking.createURL` das konfigurierte Schema `cupcal-android`. Falls auch dann
die Site URL erscheint, müssen der tatsächlich angeforderte Redirect und die
Bestätigungs-E-Mailvorlage geprüft werden. Laut Supabase enthält
`{{ .ConfirmationURL }}` den angeforderten `redirect_to`; ein festes
Site-URL-Ziel in der Vorlage kann den App-Rücksprung umgehen.

Quelle für das Redirect-Muster:
[Supabase Auth – Redirect URLs](https://supabase.com/docs/guides/auth/redirect-urls)

Quelle für App-Schemas und Expo Go:
[Expo Linking – `createURL`](https://docs.expo.dev/versions/v58.0.0/sdk/linking/)

### Geräte-Prüfung

Die Bestätigung benötigt installierte native Builds und ein echtes
Supabase-Testkonto mit Zugriff auf sein E-Mail-Postfach. Expo-Web oder Expo Go
allein bestätigen das App-Schema nicht. Der Redirect-Eintrag muss im
Supabase-Dashboard vor dem Test geprüft werden; die Repository-Konfiguration
beweist nicht, dass er im Projekt freigegeben ist.
Die Tabelle beschreibt erwartete Prüfschritte, keine bestätigten Ergebnisse
eines Tests auf physischen Geräten.

**Prüfversuch am 22. November 2026:** In der Arbeitsumgebung war kein
Android-Gerät über ADB oder den Expo-Gerätetunnel verbunden. Daher konnten
weder eine frische Bestätigungs-Mail aus dem installierten CupCal angefordert
noch Kaltstart, geöffnete App, natives Redirect-Ziel und PKCE-Sitzung auf einem
echten Gerät geprüft werden. Die automatisierten Tests bestätigen weiterhin
nur die Code-Verarbeitung; sie sind kein Nachweis für den Geräte-Rücksprung.

| Plattform | Zustand vor Link-Klick | Ergebnis |
| --- | --- | --- |
| Android | App vollständig beendet | Bestätigungslink öffnet CupCal; Code wird gegen eine Sitzung getauscht |
| Android | CupCal bereits geöffnet | Link navigiert zur Bestätigungsroute; Sitzung bleibt gespeichert |
| iOS | App vollständig beendet | Bestätigungslink öffnet CupCal; Code wird gegen eine Sitzung getauscht |
| iOS | CupCal bereits geöffnet | Link navigiert zur Bestätigungsroute; Sitzung bleibt gespeichert |
| Android und iOS | Link abgelaufen oder erneut verwendet | Deutsche Meldung fordert einen neuen Bestätigungslink an |

### Bestätigungslink nach vollständigem Geräte-Neustart

Dieser Test prüft den PKCE-Verifier auf demselben Gerät, auf dem der frische
Bestätigungslink angefordert wurde. Er ist getrennt vom normalen Linktest und
vom bloßen Beenden und erneuten Öffnen der App. Die automatisierten Bildschirm-
und Speichertests decken Codeaustausch, Flow-ID und Speichermigration ab, aber
keinen vollständigen Neustart eines echten Geräts.

Für Android und iOS jeweils separat:

1. CupCal in einem installierten nativen Build öffnen und ein eigenes
   Bestätigungstestkonto verwenden.
2. In CupCal einen neuen Bestätigungslink anfordern. Die Mail auf demselben
   Gerät empfangen und den Link noch nicht öffnen.
3. Das Gerät vollständig ausschalten und wieder einschalten. Ein App-Neustart
   oder erzwungenes Beenden genügt nicht.
4. Nach dem Entsperren die Mail-App öffnen und den frischen Link antippen.
   Innerhalb der Gültigkeitsdauer des Links online bleiben.
5. Prüfen, dass CupCal geöffnet wird, die Bestätigung erfolgreich ist und genau
   das erwartete Testkonto die Sitzung erhält. Link und Kontodaten nicht in die
   Dokumentation übernehmen.
6. Ergebnis, Gerätemodell, Betriebssystemversion, CupCal-Version und
   Build-Modus notieren. Bei Fehlern Meldung und den sichtbaren Zielbildschirm
   beschreiben, ohne Bestätigungslink oder Zugangsdaten zu teilen.

**Ergebnisstand: 30. November 2026.** Laut Nutzerrückmeldung wurde der
Bestätigungslink nach dem vollständigen Neustart auf beiden Plattformen
erfolgreich verarbeitet und das erwartete Konto bestätigt. Gerätemodell,
Betriebssystemversion, CupCal-Version und Build-Modus wurden nicht mitgeteilt.

| Plattform | Link nach vollständigem Neustart | Erwartetes Konto angemeldet | Gerät / Betriebssystem / CupCal-Version / Build-Modus |
| --- | --- | --- | --- |
| Android | Bestanden (laut Nutzerrückmeldung) | Ja (laut Nutzerrückmeldung) | Nicht mitgeteilt |
| iOS | Bestanden (laut Nutzerrückmeldung) | Ja (laut Nutzerrückmeldung) | Nicht mitgeteilt |

### Bestätigungslink auf einem zweiten Gerät öffnen

Der PKCE-Verifier wird auf dem Gerät gespeichert, auf dem der Link angefordert
wurde. Die automatische Zuordnung einer Bestätigung zu einem anderen Gerät ist
nicht vorgesehen. Die Code-Fehlerbehandlung zeigt bei einem fehlenden
PKCE-Verifier diesen Hinweis an:

> Öffne den Bestätigungslink auf dem Gerät, auf dem du CupCal registriert hast. Fordere sonst einen neuen Link an.

Der Bildschirmtest prüft diese Meldung bei einem simulierten fehlenden
Verifier. Zusätzlich den Ablauf auf echten Geräten mit einem Wegwerf-Testkonto
prüfen:

1. Auf Gerät A in einem installierten nativen CupCal-Build mit dem Testkonto
   einen frischen Bestätigungslink anfordern. Den Link auf A nicht öffnen.
2. Den Link aus dem Testkonto-Postfach auf Gerät B öffnen, auf dem CupCal
   ebenfalls installiert ist.
3. Prüfen, dass CupCal auf B keinen erfolgreichen Bestätigungszustand für das
   Konto von A anzeigt. Ist B mit einem separaten Kontroll-Testkonto angemeldet,
   muss dieses Konto unverändert bleiben.
4. Erwartet wird die Meldung, den Link auf dem Gerät anzunehmen, auf dem CupCal
   registriert wurde, oder einen neuen Link anzufordern. Keine fremde Sitzung
   darf erstellt werden.
5. Plattform, Gerät A und B, CupCal-Version, Build-Modus, angezeigte Meldung
   und Sitzungszustand auf B dokumentieren. Bestätigungslinks, E-Mail-Adressen
   und Zugangsdaten nicht teilen.

**Ergebnisstand:** Auf Wunsch des Nutzers ist der echte Gerätewechsel-Test
nicht erforderlich und wurde nicht durchgeführt. Der automatisierte
Bildschirmtest prüft nur, dass ein simulierter fehlender PKCE-Verifier den
verständlichen Hinweis auslöst und kein Bestätigungserfolg angezeigt wird. Er
belegt nicht das Verhalten auf echten Geräten oder den Zustand einer dort
bereits vorhandenen Sitzung.

| Link angefordert auf | Link geöffnet auf | Ergebnis auf Gerät B | Modell / Betriebssystem / CupCal-Version / Build-Modus |
| --- | --- | --- | --- |
| Nicht erforderlich laut Nutzerrückmeldung; nicht geprüft | Nicht erforderlich laut Nutzerrückmeldung; nicht geprüft | Nicht auf echter Hardware geprüft | Nicht erfasst |

### Geschützter GitHub-Actions-Passwortgrenzentest

Der geschützte GitHub-Actions-Lauf in
`.github/workflows/supabase-password-boundaries.yml` führt ausschließlich die
beiden Passwortgrenzentests für Unicode-Mindestlänge und NFC-/NFD-Unterscheidung
aus. Dafür verwendet er die Supabase-URL, den öffentlichen Publishable-/Anon-Key
und die beiden unten genannten Wegwerf-Konto-Secrets. Er benötigt weder einen
Recovery-Link noch einen Service-Role-Key. Der vollständige lokale Lauf weiter
unten umfasst zusätzlich die Recovery-Prüfung und braucht dafür weiterhin einen
frischen Recovery-Link.

Richte im GitHub-Repository unter **Settings → Environments** die Umgebung
`cupcal-supabase-password-test` ein. Hinterlege dort diese Repository-Variablen:

- `SUPABASE_URL` — Supabase-Projektbasis
- `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY` — ausschließlich der öffentliche Key

Als Environment-Secrets sind ausschließlich die Daten des bestätigten
Wegwerf-Kontos einzutragen:

- `CUPCAL_SUPABASE_PASSWORD_TEST_EMAIL`
- `CUPCAL_SUPABASE_PASSWORD_TEST_PASSWORD`

Das Konto muss in `user_metadata` mit
`cupcal_disposable_password_test: true` markiert sein und darf nicht regulär
verwendet werden. Keine Service-Role-, Secret- oder regulären Konto-Zugangsdaten
hinterlegen. Der Workflow prüft nur den Standardbranch; er startet bei passenden
Änderungen oder montags um 04:17 UTC. Ein manueller Workflow-Start ist derzeit
nicht eingerichtet.

### Manuelle Supabase-Passwort- und Recovery-Live-Prüfung

Der normale Testlauf überspringt die Live-Prüfungen. Für einen isolierten Lauf
lege ein separates, bestätigtes Supabase-Konto an und setze in dessen
`user_metadata` den booleschen Wert `cupcal_disposable_password_test` auf `true`.
Das Konto darf nicht regulär verwendet werden. Hinterlege seine E-Mail und sein
aktuelles Passwort ausschließlich im Replit-Secrets-Speicher:

- `CUPCAL_SUPABASE_PASSWORD_TEST_EMAIL`
- `CUPCAL_SUPABASE_PASSWORD_TEST_PASSWORD`
- `CUPCAL_SUPABASE_PASSWORD_RECOVERY_TEST_LINK`

Hinterlege die Supabase-Projekt-URL sowie ausschließlich den öffentlichen
Publishable-/Anon-Key ebenfalls im Secrets-Speicher:

- `SUPABASE_URL` (oder `EXPO_PUBLIC_SUPABASE_URL`)
- `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY` (oder `SUPABASE_ANON_KEY`)

Fordere über CupCal einen Passwortlink für das Wegwerf-Konto an und kopiere den
noch nicht geöffneten Link in `CUPCAL_SUPABASE_PASSWORD_RECOVERY_TEST_LINK`.
Führe anschließend im Workspace den kombinierten manuellen Lauf aus:

```sh
pnpm --filter @workspace/cupcal-mobile run test:supabase-password-live
```

Der Lauf prüft Unicode-Passwortgrenzen, NFC-/NFD-Unterscheidung und die
Passwortgrenze in einer echten Recovery-Sitzung. Er verwendet ausschließlich
das markierte Wegwerf-Konto und einen öffentlichen Publishable-/Anon-Key;
Service-Role- und Secret-Keys werden abgewiesen. Er erstellt oder löscht keine
Konten. Die Ausgabe unterdrückt Testfehlerdetails, damit weder Passwörter noch
Recovery-Links in Protokollen oder Terminalausgaben erscheinen. Nach jedem
verändernden Test wird das ursprüngliche Passwort wiederhergestellt; der Befehl
meldet ausdrücklich, ob dies bestätigt wurde. Die Recovery-Prüfung braucht
einen gültigen, noch nicht verwendeten Link.

Für die Recovery-Prüfung allein gibt es außerdem
`pnpm --filter @workspace/cupcal-mobile run test:supabase-password-recovery-live`.

Die separate Registrierungsprüfung benötigt die E-Mail-Adresse des vorhandenen
Wegwerf-Kontos, aber nicht dessen Passwort oder einen Recovery-Link. Sie
verwendet zwei zufällige Plus-Adressen dieses Wegwerf-Postfachs, prüft fünf und
sechs ASCII-Zeichen direkt gegen Supabase und entfernt jedes zurückgegebene
Testkonto anschließend über `SUPABASE_SERVICE_ROLE_KEY`. Hinterlege diesen
Schlüssel ausschließlich im Replit-Secrets-Speicher; er wird nie für die
Registrierung verwendet und nicht in der Ausgabe angezeigt. Starte sie separat
mit:

```sh
pnpm --filter @workspace/cupcal-mobile run test:supabase-password-signup-live
```

Der Test bestätigt die Wegwerf-Markierung in Supabases Antwort und verifiziert
vor dem Entfernen die zufällige Testadresse anhand der zurückgegebenen
Konto-ID. Bei unklaren Antworten sucht er ausschließlich nach genau dieser
Adresse. Ein abweichender Datensatz lässt den Test fehlschlagen, statt ein
anderes Konto zu löschen.

Für die kontobasierte Merkliste müssen die Migrationen `0002`, `0003` und
`0004` in dieser Reihenfolge aus `artifacts/api-server/supabase/migrations/`
auf dem Supabase-Projekt ausgeführt werden. Sie richten die Favoritentabelle
und Zugriffsregeln ein,
stellen konfliktgeprüfte Schreibvorgänge sicher und aktivieren Realtime für
Änderungen auf weiteren Geräten. Ohne diese Migrationen bleiben Favoriten lokal
gespeichert; CupCal zeigt den ausstehenden Abgleich an.
## Konto löschen

In den Kontoeinstellungen kann ein angemeldeter Benutzer zunächst den Versand
eines Bestätigungslinks anfordern. Erst nach dem Öffnen des Links und der
Bestätigung der E-Mail-Sitzung löscht der API-Server das Konto über Supabase
Auth. Der Link ist 30 Minuten gültig. Der Server signiert ihn mit dem
serverseitigen `SUPABASE_SERVICE_ROLE_KEY`; dieser Schlüssel darf niemals in
die Expo-App eingebettet werden.

Die Kontolöschungs-Weiterleitung enthält zusätzlich `flow` und ein
Bestätigungstoken als Query-Parameter. Deshalb reicht es nicht, nur die
Basisadresse einzutragen. Gib in **Authentication → URL Configuration →
Redirect URLs** beide Ziele frei. Die Browser-Adresse muss zur gerade
verwendeten CupCal-Expo-Vorschau gehören; trage deren HTTPS-Host und den
Bestätigungspfad ein. Das Suffix `**` lässt die von CupCal angehängten
Löschparameter zu:

```text
https://<aktuelle-vorschau-domain>/auth/confirm**
cupcal-android://auth/confirm**
```

Ersetze `<aktuelle-vorschau-domain>` durch den Host der gerade geöffneten
Replit-Vorschau. Der native Eintrag muss mit `cupcal-android://auth/confirm`
beginnen; das Schema `cupcal-android` ist in `app.json` registriert. Setze
außerdem die **Site URL** auf eine HTTPS-Adresse der Web-App, nicht auf
`cupcal-android://...`. Falls Supabase das jeweilige Redirect-Ziel nicht
zulässt, kann es auf die Site URL zurückfallen; dann fehlen die
Löschkennzeichnung und das Bestätigungstoken und der Link kann das Konto nicht
löschen. Für reine Vorschautests kann die Site URL vorübergehend die aktuelle
Vorschau-Adresse sein. Die Bestätigungsroute wird auch für Registrierungslinks
verwendet.

Der Versand nutzt Supabases **Magic Link**-E-Mailvorlage unter
**Authentication → Email Templates → Magic Link or OTP**. Wenn diese Vorlage
editierbar ist, passe dort Betreff
und Nachricht an, damit die Mail nicht wie eine normale Anmeldung klingt. Zum
Beispiel:

**Betreff**

```text
Bestätige die endgültige Löschung deines CupCal-Kontos
```

**Nachricht (HTML)**

```html
<p>Du hast beantragt, dein CupCal-Konto endgültig zu löschen.</p>
<p>Wenn du fortfährst, werden dein Konto und die damit verbundenen Daten
unwiderruflich gelöscht. Klicke auf den folgenden Link, um die Löschung
endgültig auszuführen:</p>
<p><a href="{{ .ConfirmationURL }}">CupCal-Konto endgültig löschen</a></p>
<p>Wenn du diese Löschung nicht angefordert hast, ignoriere diese E-Mail.
Dein Konto wird dann nicht gelöscht.</p>
```

Der Link muss `{{ .ConfirmationURL }}` verwenden, damit Supabase den von CupCal
angeforderten Redirect nutzt. Die Löschung wird erst durch Öffnen des Links und
die serverseitige Bestätigung ausgeführt. CupCal verwendet diesen Anmeldeweg
nicht für normale Anmeldungen. Nach erfolgreicher Löschung entfernt Supabase
auch die an das Konto geknüpften Favoriten und Importhistorie; die öffentlichen
Turniertermine bleiben erhalten.

### Wenn die Magic-Link-Vorlage gesperrt ist

Ein App-Parameter kann eine Vorlage mit einem fest eingebauten Ziel nicht
überschreiben. Die tatsächliche Projektrolle und der Inhalt der laufenden
Vorlage sind aus diesem Repository nicht überprüfbar. Supabase dokumentiert,
dass Developer- und Read-Only-Rollen keine Projekteinstellungen ändern dürfen;
ein Owner oder Administrator muss die Berechtigung und Vorlage prüfen.

Als unterstützter Ersatz kann ein berechtigter Projektverantwortlicher einen
**Send Email Auth Hook** aktivieren. Dieser ersetzt den eingebauten Versand und
erhält `email_data.token_hash`, `email_action_type` und `redirect_to`. Ein
signaturgeprüfter Hook kann damit denselben Supabase-Verifizierungslink samt
vollständigem CupCal-Rücksprung versenden, ohne die gesperrte Vorlage zu
verwenden. Ein eigener SMTP-Server allein ersetzt dagegen nicht die Vorlage.
Der Hook und ein freigegebener Mailanbieter müssen tatsächlich eingerichtet
sein; CupCal aktiviert sie nicht automatisch.

Die Voraussetzungen, der sichere Linkaufbau und die ausdrücklich **nicht
bestandenen echten Browser-/Android-Tests** stehen in
[`KONTOLOESCHUNG-PRUEFUNG.md`](./KONTOLOESCHUNG-PRUEFUNG.md).

