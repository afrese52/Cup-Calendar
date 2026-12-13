import assert from 'node:assert/strict';
import test from 'node:test';

import {
  assertPlatformAvailability,
  assertPlatformAvailabilityIfMentioned,
  assertPlatformAvailabilityInTextSources,
  extractTextAttributeSources,
} from './store-availability-validation.mjs';

test('erkennt aktuelle geplante Android- und offene iOS-Formulierungen', () => {
  assert.doesNotThrow(() => assertPlatformAvailability(
    'Android-Start am 30. Dezember 2026 geplant; iOS-Termin offen.',
    'android',
    false,
    'Meta-Beschreibung',
  ));
  assert.doesNotThrow(() => assertPlatformAvailability(
    'Android-Start am 30. Dezember 2026 geplant; iOS-Termin offen.',
    'ios',
    false,
    'Meta-Beschreibung',
  ));
});

test('erkennt verfügbare Store-Angaben bei bestätigtem Eintrag', () => {
  assert.doesNotThrow(() => assertPlatformAvailability(
    'Android jetzt verfügbar.',
    'android',
    true,
    'Startseite',
  ));
  assert.doesNotThrow(() => assertPlatformAvailability(
    'iOS jetzt im App Store verfügbar.',
    'ios',
    true,
    'Startseite',
  ));
});

test('lehnt fehlende und falsche Verfügbarkeitsaussagen ab', () => {
  assert.throws(
    () => assertPlatformAvailability('CupCal entdecken.', 'android', false, 'Startseite'),
    /kennzeichnet android nicht/,
  );
  assert.throws(
    () => assertPlatformAvailability('Android jetzt verfügbar.', 'android', false, 'Startseite'),
    /trotz fehlender bestätigter Store-URL als verfügbar/,
  );
  assert.throws(
    () => assertPlatformAvailability('Android geplant, jetzt verfügbar.', 'android', false, 'Startseite'),
    /trotz fehlender bestätigter Store-URL als verfügbar/,
  );
  assert.throws(
    () => assertPlatformAvailability('iOS-Termin offen.', 'ios', true, 'Startseite'),
    /kennzeichnet ios nicht als verfügbar/,
  );
});

test('prüft jede erwähnte Plattform, lässt Seiten ohne Store-Aussage aber unverändert', () => {
  assert.doesNotThrow(() => assertPlatformAvailabilityIfMentioned(
    'Turniertermine im Kalender finden.',
    'android',
    false,
    '/turniertermine-organisieren/: Seiteninhalt',
  ));
  assert.doesNotThrow(() => assertPlatformAvailabilityIfMentioned(
    'Android noch nicht verfügbar; iOS-Termin offen.',
    'android',
    false,
    '/andere-seite/: Seiteninhalt',
  ));
  assert.doesNotThrow(() => assertPlatformAvailabilityIfMentioned(
    'Android noch nicht verfügbar; iOS-Termin offen.',
    'ios',
    false,
    '/andere-seite/: Seiteninhalt',
  ));
  assert.doesNotThrow(() => assertPlatformAvailabilityIfMentioned(
    'iOS jetzt im App Store verfügbar.',
    'ios',
    true,
    '/andere-seite/: Seiteninhalt',
  ));
  assert.throws(
    () => assertPlatformAvailabilityIfMentioned(
      'Android kann auf dem Gerät installiert werden.',
      'android',
      false,
      '/andere-seite/: Schema.org-Beschreibung',
    ),
    /\/andere-seite\/: Schema\.org-Beschreibung kennzeichnet android nicht als geplant oder noch nicht verfügbar/,
  );
  assert.throws(
    () => assertPlatformAvailabilityIfMentioned(
      'Android jetzt verfügbar.',
      'android',
      false,
      '/andere-seite/: Meta-Beschreibung',
    ),
    /\/andere-seite\/: Meta-Beschreibung behauptet android trotz fehlender bestätigter Store-URL als verfügbar/,
  );
  assert.throws(
    () => assertPlatformAvailabilityIfMentioned(
      'iOS noch nicht verfügbar.',
      'ios',
      true,
      '/andere-seite/: Schema.org-Beschreibung',
    ),
    /\/andere-seite\/: Schema\.org-Beschreibung kennzeichnet ios nicht als verfügbar/,
  );
});

test('extrahiert Alt-, Titel- und Accessibility-Texte samt Textquelle', () => {
  assert.deepEqual(
    extractTextAttributeSources(
      '<img alt="Android &amp; iOS" title=\'App Store\'><a aria-label="CupCal für Android"></a>',
    ),
    [
      { source: 'alt (<img>)', value: 'Android & iOS' },
      { source: 'title (<img>)', value: 'App Store' },
      { source: 'aria-label (<a>)', value: 'CupCal für Android' },
    ],
  );
});

test('akzeptiert bestätigte Stores in Download- und Öffnen-Beschriftungen', () => {
  assert.doesNotThrow(() => assertPlatformAvailabilityInTextSources(
    [
      { source: 'aria-label (<a>)', value: 'CupCal für Android bei Google Play herunterladen' },
      { source: 'title (<a>)', value: 'CupCal für iOS im Apple App Store öffnen' },
    ],
    'android',
    true,
    '/turnierkalender-app/',
  ));
  assert.doesNotThrow(() => assertPlatformAvailabilityInTextSources(
    [
      { source: 'aria-label (<a>)', value: 'CupCal bei Google Play herunterladen' },
      { source: 'title (<a>)', value: 'CupCal im Apple App Store öffnen' },
    ],
    'ios',
    true,
    '/turnierkalender-app/',
  ));
  assert.doesNotThrow(() => assertPlatformAvailabilityInTextSources(
    [{ source: 'aria-label (<a>)', value: 'CupCal bei Google Play herunterladen' }],
    'android',
    true,
    '/turnierkalender-app/',
  ));
});

test('meldet fehlende oder falsche Store-Angaben mit Seite und Textquelle', () => {
  assert.throws(
    () => assertPlatformAvailabilityInTextSources(
      [{ source: 'alt (<img>)', value: 'Android-App' }],
      'android',
      false,
      '/turnierkalender-app/',
    ),
    /\/turnierkalender-app\/: alt \(<img>\) kennzeichnet android nicht als geplant oder noch nicht verfügbar/,
  );
  assert.throws(
    () => assertPlatformAvailabilityInTextSources(
      [{ source: 'aria-label (<a>)', value: 'Android bei Google Play herunterladen' }],
      'android',
      false,
      '/turnierkalender-app/',
    ),
    /\/turnierkalender-app\/: aria-label \(<a>\) behauptet android trotz fehlender bestätigter Store-URL als verfügbar/,
  );
  assert.throws(
    () => assertPlatformAvailabilityInTextSources(
      [{ source: 'title (<img>)', value: 'CupCal bei Google Play herunterladen' }],
      'android',
      false,
      '/turnierkalender-app/',
    ),
    /\/turnierkalender-app\/: title \(<img>\) behauptet android trotz fehlender bestätigter Store-URL als verfügbar/,
  );
  assert.throws(
    () => assertPlatformAvailabilityInTextSources(
      [{ source: 'title (<a>)', value: 'iOS noch nicht verfügbar' }],
      'ios',
      true,
      '/turnierkalender-app/',
    ),
    /\/turnierkalender-app\/: title \(<a>\) kennzeichnet ios nicht als verfügbar/,
  );
});
