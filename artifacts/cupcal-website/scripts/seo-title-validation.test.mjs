import assert from 'node:assert/strict';
import test from 'node:test';

import {
  assertSeoTitleLength,
  SEO_TITLE_MAX_LENGTH,
  SEO_TITLE_MIN_LENGTH,
} from './seo-title-validation.mjs';

test('akzeptiert Seitentitel an beiden Grenzen', () => {
  assert.doesNotThrow(() => assertSeoTitleLength('A'.repeat(SEO_TITLE_MIN_LENGTH), '/'));
  assert.doesNotThrow(() => assertSeoTitleLength('A'.repeat(SEO_TITLE_MAX_LENGTH), '/datenschutz/'));
});

test('meldet den Seitenpfad bei einem zu kurzen Seitentitel', () => {
  assert.throws(
    () => assertSeoTitleLength('Zu kurz', '/datenschutz/'),
    /\/datenschutz\/ hat einen Seitentitel mit 7 Zeichen; erlaubt sind 50 bis 60 Zeichen/,
  );
});

test('meldet den Seitenpfad bei einem fehlenden Seitentitel', () => {
  assert.throws(
    () => assertSeoTitleLength('', '/datenschutz/'),
    /\/datenschutz\/ hat keinen Seitentitel/,
  );
});

test('meldet den Seitenpfad bei einem zu langen Seitentitel', () => {
  assert.throws(
    () => assertSeoTitleLength('A'.repeat(SEO_TITLE_MAX_LENGTH + 1), '/konto-loeschen/'),
    /\/konto-loeschen\/ hat einen Seitentitel mit 61 Zeichen; erlaubt sind 50 bis 60 Zeichen/,
  );
});
