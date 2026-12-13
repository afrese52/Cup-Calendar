import assert from 'node:assert/strict';
import test from 'node:test';

import {
  assertNoBrokenInternalLinks,
  findBrokenInternalLinks,
} from './internal-link-validation.mjs';
import { assertSeoTopicLinks } from './seo-topic-link-validation.mjs';
import { seoTopicPages, SITE_ORIGIN } from '../src/content/seo-pages.ts';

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

test('meldet den fehlenden Link von einer konfigurierten Übersichtsseite mit Quell- und Zielpfad', () => {
  const topicPage = seoTopicPages.find((page) => page.slug === 'turnierkalender-app');
  assert.ok(topicPage, 'Die konfigurierte Kalender-Themenseite muss vorhanden sein.');
  assert.ok(
    topicPage.internalLinkSourcePaths.includes('/'),
    'Die Startseite muss als Linkquelle für die Themenseite konfiguriert sein.',
  );

  assert.throws(
    () => assertSeoTopicLinks({
      siteOrigin: SITE_ORIGIN,
      topicPages: [topicPage],
      pageAnchorsByPath: new Map([['/', []]]),
    }),
    (error) => {
      assert.match(error.message, /Fehlender interner SEO-Link: \/ -> \/turnierkalender-app\/\./);
      return true;
    },
  );
});

test('akzeptiert relative und absolute interne Links auf konfigurierte Themenseiten', () => {
  const topicPage = seoTopicPages.find((page) => page.slug === 'turnierkalender-app');
  assert.ok(topicPage);

  for (const href of [
    'turnierkalender-app/',
    `${SITE_ORIGIN}${topicPage.path}`,
  ]) {
    assertSeoTopicLinks({
      siteOrigin: SITE_ORIGIN,
      topicPages: [topicPage],
      pageAnchorsByPath: new Map([['/', [{ href }]]]),
    });
  }
});
