import assert from 'node:assert/strict';
import test from 'node:test';

import {
  assertNoBrokenInternalLinks,
  findBrokenInternalLinks,
} from './internal-link-validation.mjs';

const siteOrigin = 'https://cupcal.af-software.app';
const knownRoutes = ['/', '/turnierkalender-app/', '/datenschutz/', '/konto-loeschen/bestaetigen/'];

test('prüft relative, absolute und fragmentierte interne Links gegen bekannte Routen', () => {
  const brokenLinks = findBrokenInternalLinks({
    siteOrigin,
    knownRoutes,
    pages: [
      {
        sourcePath: '/',
        hrefs: [
          '/turnierkalender-app/',
          '/datenschutz/?from=footer',
          `${siteOrigin}/konto-loeschen/bestaetigen/#status`,
          '#funktionen',
          'https://example.com/extern/',
          'mailto:info@af-software.app',
        ],
      },
      {
        sourcePath: '/turnierkalender-app/',
        hrefs: ['datenschutz/', '/nicht-vorhanden/'],
      },
    ],
  });

  assert.deepEqual(brokenLinks, [
    { sourcePath: '/turnierkalender-app/', targetPath: '/turnierkalender-app/datenschutz/' },
    { sourcePath: '/turnierkalender-app/', targetPath: '/nicht-vorhanden/' },
  ]);
});

test('meldet Quell- und Zielpfad eines defekten internen Links', () => {
  assert.throws(
    () => assertNoBrokenInternalLinks({
      siteOrigin,
      knownRoutes,
      pages: [{ sourcePath: '/datenschutz/', hrefs: ['/falsch-geschrieben/'] }],
    }),
    /Defekte interne Linkziele gefunden:\n\/datenschutz\/ -> \/falsch-geschrieben\//,
  );
});
