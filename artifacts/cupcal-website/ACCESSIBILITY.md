# Tastatur- und Screenreader-Prüfung

Die drei Themenseiten verwenden dieselbe barrierearme Seitenstruktur:

- Sprunglink „Zum Inhalt springen“ als erster Tastaturstopp
- genau ein benannter Hauptbereich und ein benannter Themen-Navigationsbereich
- auf Themenseiten eine benannte Brotkrumennavigation mit markierter aktueller Seite
- sichtbarer, kontrastreicher Fokusrahmen für Links und Bedienelemente
- kurze, eindeutige Namen für Themenkarten

Der Website-Build prüft diese Struktur für die Startseite und alle drei
Themenseiten. Nach dem Produktionsbuild prüft
`pnpm --filter @workspace/cupcal-website run test:mobile-layout` die drei
Themenseiten bei 320 und 360 CSS-Pixeln auf horizontalen Überlauf sowie
sichtbare, fokussierbare Navigation, Breadcrumbs, Karten und Links. Den echten
Tastatur- und Screenreader-Ablauf zusätzlich so wiederholen:

## Tastatur

Für jede Seite öffnen:

- `/turnierkalender-app/`
- `/turniertermine-organisieren/`
- `/turnierzeiten-zeitzone/`

1. Seite neu laden und mit `Tab` zum Sprunglink wechseln. „Zum Inhalt springen“
   muss sichtbar fokussiert sein.
2. `Enter` drücken. Der Fokus muss in den Hauptbereich springen; die nächste
   Tab-Navigation darf nicht wieder bei Logo und Kopfzeile beginnen.
3. Mit `Tab` und `Umschalt+Tab` durch Themen-Navigation, Startseitenlink,
   Brotkrumennavigation, Themenkarten und Fußzeilenlink gehen. Jeder Fokus ist
   sichtbar und die Reihenfolge folgt der visuellen Leserichtung.
4. Themenlink mit `Enter` öffnen. Die Seite muss laden und die aktuelle Seite
   in der Themen-Navigation markieren. Mit `Alt+Links` zum vorherigen Thema
   zurückkehren.
5. Die Prüfung bei breitem Desktop-Fenster sowie bei schmaler Ansicht
   (320 und 360 CSS-Pixel) wiederholen. Auf schmalen Ansichten darf sich die
   Themen-Navigation auf mehrere Zeilen verteilen, ohne Links abzuschneiden.

Im mobilen Layout-Test werden die drei Themenlinks, der Breadcrumb-Link und
der Startseitenlink im Fußbereich bei 568×320 und 667×375 Pixeln zusätzlich
auf mindestens 44×44 CSS-Pixel große Touch-Ziele geprüft. Ein zu kleines oder
fehlendes Ziel meldet Linkname, gemessene Größe und Bereich im Testfehler.
Prüfergebnis am 02.12.2026: Alle fünf Ziele auf jeder Themenseite erreichten
bei beiden Querformaten mindestens 44×44 CSS-Pixel.

## Screenreader

Mit NVDA und Firefox oder TalkBack und Chrome jede der drei Seiten öffnen:

1. Überschriftenliste aufrufen. Es gibt genau eine H1; die Inhaltsabschnitte
   folgen als H2.
2. Mit der Landmarken-Navigation Kopfzeile, Themen-Navigation, Hauptbereich,
   Brotkrumennavigation und Fußbereich finden. Jede Navigation hat einen
   unterscheidbaren Namen.
3. Links durchsuchen. Der aktuelle Themenlink wird als aktuelle Seite
   angesagt; Themenkarten haben einen kurzen Namen aus Thema und Überschrift.
4. Den Sprunglink aktivieren und prüfen, dass der Screenreader den Hauptbereich
   erreicht.

Diese Schritte beschreiben die manuelle Prüfung mit echten Browsern und
Screenreadern. Der Build-Smoke-Test prüft die gerenderte Semantik, ersetzt
aber nicht den manuellen Fokus- und Ansagetest.

## Windows-Kontrastmodus

Die Startseiten-Navigation, die primären Aktionen, Themenkarten,
Themennavigation, Brotkrumennavigation und Fokusrahmen unterstützen
`forced-colors: active`. Im erzwungenen Farbmodus verwenden Links und
Fokusrahmen Systemfarben. Der aktuelle Themenlink und die aktuelle Seite in der
Brotkrumennavigation erhalten zusätzlich eine hervorgehobene Fläche und bleiben
damit nicht allein durch ihre Textfarbe erkennbar.

Die Chromium-Prüfung emuliert den erzwungenen Farbmodus für die Startseite und
alle drei Themenseiten. Sie kontrolliert auf der Startseite Kopfzeilenlinks,
Hauptnavigation, Aktionen, Themenkarten und deren Fokusrahmen. Auf Themenseiten
prüft sie die aktuelle Seite in Navigation und Breadcrumb sowie 3-Pixel-
Fokusrahmen. Vom Projektstamm ausführen:

```sh
PORT=19101 BASE_PATH=/ pnpm --filter @workspace/cupcal-website run build
pnpm --filter @workspace/cupcal-website run test:mobile-layout
```

Ergebnis der automatisierten Prüfung am 02.12.2026 in Linux/Chromium:
Startseite und alle drei Themenseiten bestanden die `forced-colors: active`-
Emulation. Kopfzeilenlinks, Hauptaktionen, Themenkarten, aktuelle Seite in
Navigation und Breadcrumb sowie Fokusrahmen waren sichtbar und fokussierbar.
Diese Browser-Emulation prüft die CSS-Regeln, ersetzt aber keinen Test mit
einem echten Windows-Kontrastdesign.

Der manuelle Test mit aktiviertem Windows-Kontrastdesign und Tastaturbedienung
wurde am 02.12.2026 für alle drei Themenseiten als erfolgreich gemeldet. Die
Themenlinks, die Markierung der aktuellen Seite, die Breadcrumbs und der
Tastaturfokus waren dabei erfolgreich geprüft. Es waren keine Korrekturen nötig.

## Browserzoom mit 200 und 400 Prozent

Die wiederholbare Layoutprüfung verwendet Chromium im Headless-Modus und
emuliert die resultierende CSS-Viewportbreite: Bei 1280 Pixeln Ausgangsbreite
entsprechen 640 CSS-Pixel ungefähr 200 Prozent und 320 CSS-Pixel ungefähr
400 Prozent Browserzoom. Zusätzlich prüft der Test schmale Ansichten mit 360
CSS-Pixeln und Querformate. Die Startseite und alle drei Themenseiten werden
auf horizontalen Seitenüberlauf, abgeschnittene Texte, überlappende
Kopfzeilen und Aktionen geprüft, deren Text nicht vollständig in den Link passt.

Auf jeder Themenseite wird bei 320 und 360 CSS-Pixeln außerdem die
Themennavigation mit echten Tab-Tastaturereignissen durchlaufen. Der Test prüft,
dass alle drei Links erreichbar, innerhalb des sichtbaren Bereichs und nicht
abgeschnitten sind und dass der Tastaturfokus deutlich sichtbar bleibt.

Vom Projektstamm aus ausführen:

```sh
PORT=19101 BASE_PATH=/ pnpm --filter @workspace/cupcal-website run build
pnpm --filter @workspace/cupcal-website run test:large-text
```

Prüfergebnis: Startseite und alle drei Themenseiten bestanden die Ansichten
mit 640 CSS-Pixeln (200 Prozent), 320 CSS-Pixeln (400 Prozent), 360 CSS-Pixeln
sowie die geprüften Querformate ohne horizontalen Überlauf oder abgeschnittene
Aktionen. Auf allen drei Themenseiten waren die drei Navigationslinks bei 320
und 360 CSS-Pixeln per Tab-Taste erreichbar und sichtbar fokussierbar.

Zusätzlich simuliert der Chromium-Test eine Textvergrößerung auf 200 Prozent:
auf der Startseite bei 640 und 360 CSS-Pixeln sowie auf allen drei Themenseiten
bei 568×320 und 667×375 im Querformat. Dort werden Text, Navigation, Breadcrumb,
Weiterlesekarten, Fußzeile und Links auf Überlauf und abgeschnittene Inhalte
geprüft. Tab-Tastaturereignisse müssen außerdem alle Navigations- und
Seitenlinks mit sichtbarem Fokus erreichen.

Prüfergebnis: Alle sechs Kombinationen aus Themenseite und Querformat-Viewport
bestanden den 200-Prozent-Texttest einschließlich der Tastaturfokussierung.

Für die manuelle Wiederholung im Browser ein 1280 Pixel breites Fenster
nacheinander auf 200 und 400 Prozent Zoom stellen und `/`,
`/turnierkalender-app/`, `/turniertermine-organisieren/` und
`/turnierzeiten-zeitzone/` öffnen. Den gesamten Inhalt bis zum Fußbereich
durchgehen: Es darf keine horizontale Bildlaufleiste geben; Überschriften,
Fließtext und Themenlinks müssen vollständig lesbar bleiben. Auf jeder
Themenseite die Navigation zusätzlich mit `Tab` durchlaufen. Alle Links müssen
sichtbar fokussierbar und per Tastatur erreichbar sein.

## Schriftprüfung in Firefox und WebKit

Der Cross-Browser-Test öffnet die Startseite und alle Themenseiten in Firefox
und der WebKit-Engine (Safari-Engine) bei schmalen Hoch- und Querformaten. Er
prüft, ob „DM Sans“ und „Barlow Condensed“ geladen werden, und meldet
abgeschnittene Überschriften, Navigationstexte, Schaltflächen oder
Seitenüberläufe mit Seite, Ansicht und betroffenem Text.
Im Replit-Linuxlauf startet WebKit unter einem kurzlebigen Xvfb-Display; die
benötigten Nix-Pakete sind in der Projektkonfiguration hinterlegt.

Nach dem Produktionsbuild ausführen:

```sh
pnpm --filter @workspace/cupcal-website exec playwright install webkit firefox
pnpm --filter @workspace/cupcal-website run test:cross-browser-layout
```

Die identischen 48 Kombinationen (zwei Browser, vier Seiten und sechs
Bildschirmgrößen) lassen sich mit gezielt blockierten Webschriften prüfen:

```sh
pnpm --filter @workspace/cupcal-website run test:cross-browser-layout --block-web-fonts
```

Die Sperre wird vor dem Seitenaufruf für `fonts.googleapis.com` und
`fonts.gstatic.com` eingerichtet. Jeder Aufruf muss mindestens eine blockierte
Schriftanfrage nachweisen und darf keine geladene Webschrift enthalten.
Überschriften, Navigation und Fließtext müssen auch mit Ersatzschriften ohne
Abschneiden, Überlappung oder horizontalen Seitenüberlauf lesbar bleiben.
Fehler nennen weiterhin Browser, Seite, Bildschirmgröße und betroffenen Text.
