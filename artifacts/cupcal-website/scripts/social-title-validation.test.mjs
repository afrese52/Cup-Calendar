import assert from 'node:assert/strict';
import test from 'node:test';

import { assertSocialTitlesMatch } from './social-title-validation.mjs';

test('akzeptiert identische Seitentitel für Open Graph und Twitter', () => {
  assert.doesNotThrow(() => assertSocialTitlesMatch(
    '/turnierkalender-app/',
    'CupCal Turnierkalender-App',
    'CupCal Turnierkalender-App',
    'CupCal Turnierkalender-App',
  ));
});

test('meldet den betroffenen Seitenpfad bei abweichendem Open-Graph-Titel', () => {
  assert.throws(
    () => assertSocialTitlesMatch(
      '/turnierkalender-app/',
      'CupCal Turnierkalender-App',
      'Veraltete Vorschau',
      'CupCal Turnierkalender-App',
    ),
    /\/turnierkalender-app\/ Open-Graph-Titel muss dem Seitentitel entsprechen/,
  );
});

test('meldet den betroffenen Seitenpfad bei abweichendem Twitter-Titel', () => {
  assert.throws(
    () => assertSocialTitlesMatch(
      '/turnierkalender-app/',
      'CupCal Turnierkalender-App',
      'CupCal Turnierkalender-App',
      'Veraltete Vorschau',
    ),
    /\/turnierkalender-app\/ Twitter-Titel muss dem Seitentitel entsprechen/,
  );
});
