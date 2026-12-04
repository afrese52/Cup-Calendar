import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  createSoftwareApplicationSchema,
  createStoreSearchMetadata,
  HOME_PAGE_DESCRIPTION,
  getOfficialStoreUrl,
  SEO_DESCRIPTION_MAX_LENGTH,
  SEO_DESCRIPTION_MIN_LENGTH,
} from '../src/content/seo-pages.ts';
import { assertStoreLinksConfirmed } from './store-link-validation.mjs';

const baseUrl = 'https://cupcal.app/';
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const prerenderScript = path.join(projectRoot, 'scripts/prerender.mjs');

test('weist nicht bestätigte Google-Play- und App-Store-Ziele zurück', () => {
  const unconfirmedLinks = [
    {
      pagePath: '/',
      href: 'https://play.google.com/store/apps/details?id=app.example.cupcal',
    },
    {
      pagePath: '/turnierkalender-app/',
      href: 'https://apps.apple.com/app/id1234567890',
    },
  ];

  assert.throws(
    () =>
      assertStoreLinksConfirmed(unconfirmedLinks, {
        baseUrl,
        confirmedStoreLinks: [],
      }),
    /Nicht bestätigte Store-Adressen dürfen nicht als Download-Ziel verlinkt sein/,
  );
});

test('akzeptiert Store-Ziele nur, wenn sie ausdrücklich bestätigt wurden', () => {
  const confirmedUrl = 'https://play.google.com/store/apps/details?id=app.example.cupcal';

  assert.doesNotThrow(() =>
    assertStoreLinksConfirmed(
      [{ pagePath: '/', href: confirmedUrl }],
      {
        baseUrl,
        confirmedStoreLinks: [confirmedUrl],
      },
    ),
  );
});

test('weist abweichende Pfade, Suchparameter und Fragmente bestätigter Store-Adressen zurück', () => {
  const confirmedUrl = 'https://play.google.com/store/apps/details?id=app.example.cupcal';
  const changedUrls = [
    'https://play.google.com/store/apps/details/other?id=app.example.cupcal',
    'https://play.google.com/store/apps/details?id=app.example.other',
    'https://play.google.com/store/apps/details?id=app.example.cupcal&hl=de',
    'https://play.google.com/store/apps/details',
    'https://play.google.com/store/apps/details?id=app.example.cupcal#details',
  ];

  for (const href of changedUrls) {
    assert.throws(
      () =>
        assertStoreLinksConfirmed(
          [{ pagePath: '/', href }],
          {
            baseUrl,
            confirmedStoreLinks: [confirmedUrl],
          },
        ),
      /Nicht bestätigte Store-Adressen dürfen nicht als Download-Ziel verlinkt sein/,
      `${href} darf nicht durch die Bestätigung von ${confirmedUrl} freigegeben werden.`,
    );
  }
});

test('weist nicht bestätigte Store-Adressen in strukturierten Seitendaten zurück', () => {
  const structuredData = [
    {
      pagePath: '/',
      data: [
        {
          '@type': 'SoftwareApplication',
          offers: [
            {
              name: 'Android',
              url: 'https://play.google.com/store/apps/details?id=app.example.cupcal',
            },
            {
              name: 'iOS',
              url: 'https://apps.apple.com/app/id1234567890',
            },
          ],
        },
      ],
    },
  ];

  assert.throws(
    () =>
      assertStoreLinksConfirmed([], {
        baseUrl,
        confirmedStoreLinks: [],
        structuredData,
      }),
    /Nicht bestätigte Store-Adressen dürfen nicht als Download-Ziel verlinkt sein oder in strukturierten Seitendaten enthalten sein/,
  );
});

test('weist geänderte Store-Adressen auch in strukturierten Seitendaten zurück', () => {
  const confirmedUrl = 'https://apps.apple.com/app/id1234567890';
  const changedUrl = 'https://apps.apple.com/app/id1234567890?platform=iphone#reviews';

  assert.throws(
    () =>
      assertStoreLinksConfirmed([], {
        baseUrl,
        confirmedStoreLinks: [confirmedUrl],
        structuredData: [
          {
            pagePath: '/turnierkalender-app/',
            data: {
              '@type': 'SoftwareApplication',
              offers: [{ url: changedUrl }],
            },
          },
        ],
      }),
    /Nicht bestätigte Store-Adressen dürfen nicht als Download-Ziel verlinkt sein oder in strukturierten Seitendaten enthalten sein/,
  );
});

test('akzeptiert bestätigte Store-Adressen in strukturierten Seitendaten', () => {
  const confirmedUrls = [
    'https://play.google.com/store/apps/details?id=app.example.cupcal',
    'https://apps.apple.com/app/id1234567890',
  ];

  assert.doesNotThrow(() =>
    assertStoreLinksConfirmed([], {
      baseUrl,
      confirmedStoreLinks: confirmedUrls,
      structuredData: [
        {
          pagePath: '/turnierkalender-app/',
          data: {
            '@type': 'SoftwareApplication',
            offers: confirmedUrls.map((url) => ({ url })),
          },
        },
      ],
    }),
  );
});

test('akzeptiert nur CupCal-Listings über die offiziellen HTTPS-Store-Seiten', () => {
  assert.equal(
    getOfficialStoreUrl('https://play.google.com/store/apps/details?id=de.cup.calendar', 'android'),
    'https://play.google.com/store/apps/details?id=de.cup.calendar',
  );
  assert.equal(
    getOfficialStoreUrl('https://apps.apple.com/app/cupcal/id1234567890', 'ios'),
    'https://apps.apple.com/app/cupcal/id1234567890',
  );
  assert.equal(
    getOfficialStoreUrl('https://apps.apple.com/de/app/cupcal-kalender-fuer-fn/id1234567890', 'ios'),
    'https://apps.apple.com/de/app/cupcal-kalender-fuer-fn/id1234567890',
  );

  for (const [url, platform] of [
    ['http://play.google.com/store/apps/details?id=de.cup.calendar', 'android'],
    ['https://play.google.com/store/apps/details?id=com.example.other', 'android'],
    ['https://apps.apple.com/app/other-app/id1234567890', 'ios'],
    ['https://example.com/app/cupcal/id1234567890', 'ios'],
  ]) {
    assert.throws(
      () => getOfficialStoreUrl(url, platform),
      /keine gültige offizielle CupCal-Store-Seite/,
      `${platform} darf kein unbestätigtes oder fremdes Listing als CupCal akzeptieren.`,
    );
  }
});

test('spiegelt alle Android- und iOS-Freigabekombinationen in Suchtexten und Angeboten', () => {
  const cases = [
    { android: null, ios: null },
    {
      android: 'https://play.google.com/store/apps/details?id=app.example.cupcal',
      ios: null,
    },
    {
      android: null,
      ios: 'https://apps.apple.com/app/cupcal/id1234567890',
    },
    {
      android: 'https://play.google.com/store/apps/details?id=app.example.cupcal',
      ios: 'https://apps.apple.com/app/cupcal/id1234567890',
    },
  ];

  for (const links of cases) {
    const { homePageDescription, calendarAppDescription } =
      createStoreSearchMetadata(links);
    const schema = createSoftwareApplicationSchema(
      links,
      calendarAppDescription,
      'https://cupcal.app',
    );

    assert.equal(
      homePageDescription,
      HOME_PAGE_DESCRIPTION,
      'Die Startseitenbeschreibung muss den Produktnutzen und den aktuellen Beispieldaten-Status nennen.',
    );
    assert.match(homePageDescription, /Fortnite-Turnierkalender/);
    assert.match(homePageDescription, /Inoffizielles Fanprojekt/);
    assert.match(homePageDescription, /Beispieldaten/);
    assert.match(homePageDescription, /noch ohne Live-Termine/);
    assert.match(calendarAppDescription, /Android/);
    assert.match(calendarAppDescription, /iOS/);
    assert.ok(
      homePageDescription.length >= SEO_DESCRIPTION_MIN_LENGTH
        && homePageDescription.length <= SEO_DESCRIPTION_MAX_LENGTH,
      `Die Startseiten-Suchbeschreibung hat ${homePageDescription.length} Zeichen.`,
    );
    assert.ok(
      calendarAppDescription.length >= 145 && calendarAppDescription.length <= 165,
      `Die Kalender-App-Suchbeschreibung hat ${calendarAppDescription.length} Zeichen.`,
    );
    assert.deepEqual(
      schema.offers.map((offer) => [offer.name, offer.availability, offer.url ?? null]),
      [
        [
          'CupCal für Android',
          links.android ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
          links.android,
        ],
        [
          'CupCal für iOS',
          links.ios ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
          links.ios,
        ],
      ],
    );
    for (const [platform, available] of [
      ['Android', Boolean(links.android)],
      ['iOS', Boolean(links.ios)],
    ]) {
      const descriptionSaysAvailable = new RegExp(
        platform === 'Android'
          ? 'Android bei Google Play verfügbar'
          : 'iOS im App Store verfügbar',
      ).test(calendarAppDescription);
      assert.equal(
        descriptionSaysAvailable,
        available,
        `${platform}-Status in Suchbeschreibung und Store-Link weichen voneinander ab.`,
      );
      if (!available) {
        assert.match(
          calendarAppDescription,
          platform === 'Android'
            ? /Android geplant am 30\.12\.2026/
            : /iOS noch nicht verfügbar/,
        );
      }
    }
  }
});

test('rendert Start- und Kalender-App-Seite mit allen Store-Freigaben konsistent vor', () => {
  const androidUrl = 'https://play.google.com/store/apps/details?id=de.cup.calendar';
  const iosUrl = 'https://apps.apple.com/app/cupcal/id1234567890';
  const cases = [
    { name: 'ohne Store-Freigaben', links: { android: null, ios: null } },
    { name: 'nur Android', links: { android: androidUrl, ios: null } },
    { name: 'nur iOS', links: { android: null, ios: iosUrl } },
    { name: 'Android und iOS', links: { android: androidUrl, ios: iosUrl } },
  ];
  const temporaryRoot = mkdtempSync(path.join(os.tmpdir(), 'cupcal-store-prerender-'));

  function getMetaContent(html, key) {
    const metaTag = (html.match(/<meta\b[^>]*>/gi) ?? []).find((tag) =>
      new RegExp(`(?:name|property)="${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`, 'i').test(tag),
    );
    assert.ok(metaTag, `Meta-Angabe ${key} fehlt.`);
    const content = metaTag.match(/\bcontent="([^"]*)"/i);
    assert.ok(content, `Meta-Angabe ${key} hat keinen Inhalt.`);
    return content[1];
  }

  function getStructuredData(html) {
    const scripts = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/gi)];
    assert.ok(scripts.length > 0, 'JSON-LD fehlt im vorgerenderten HTML.');
    return scripts.map(([, json]) => JSON.parse(json));
  }

  try {
    for (const [index, { name, links }] of cases.entries()) {
      const outputDir = path.join(temporaryRoot, `case-${index}`);
      execFileSync(process.execPath, [prerenderScript], {
        cwd: projectRoot,
        env: {
          ...process.env,
          NODE_ENV: 'production',
          CUPCAL_PRERENDER_OUTPUT_DIR: outputDir,
          CUPCAL_PRERENDER_STORE_LINKS: JSON.stringify(links),
        },
        stdio: 'pipe',
      });

      const { homePageDescription, calendarAppDescription } =
        createStoreSearchMetadata(links);
      const expectedOffers = [
        {
          name: 'CupCal für Android',
          availability: links.android ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
          ...(links.android ? { url: links.android } : {}),
        },
        {
          name: 'CupCal für iOS',
          availability: links.ios ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
          ...(links.ios ? { url: links.ios } : {}),
        },
      ];
      const pages = [
        {
          pathname: '/',
          description: homePageDescription,
          structuredDataPath: path.join(outputDir, 'index.html'),
        },
        {
          pathname: '/turnierkalender-app/',
          description: calendarAppDescription,
          structuredDataPath: path.join(outputDir, 'turnierkalender-app/index.html'),
        },
      ];

      for (const page of pages) {
        const html = readFileSync(page.structuredDataPath, 'utf8');
        const title = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1].trim();
        assert.ok(title, `${name}: Seitentitel auf ${page.pathname} fehlt.`);
        assert.equal(
          getMetaContent(html, 'description'),
          page.description,
          `${name}: Meta-Beschreibung auf ${page.pathname} passt nicht zu den Freigaben.`,
        );
        assert.equal(
          getMetaContent(html, 'og:description'),
          page.description,
          `${name}: Open-Graph-Beschreibung auf ${page.pathname} weicht ab.`,
        );
        assert.equal(
          getMetaContent(html, 'twitter:description'),
          page.description,
          `${name}: Twitter-Beschreibung auf ${page.pathname} weicht ab.`,
        );
        assert.equal(
          getMetaContent(html, 'og:title'),
          title,
          `${name}: Open-Graph-Titel auf ${page.pathname} weicht vom Seitentitel ab.`,
        );
        assert.equal(
          getMetaContent(html, 'twitter:title'),
          title,
          `${name}: Twitter-Titel auf ${page.pathname} weicht vom Seitentitel ab.`,
        );

        const graphs = getStructuredData(html);
        const application = graphs
          .flatMap((graph) => graph['@graph'] ?? [graph])
          .find((node) => node['@type'] === 'SoftwareApplication');
        assert.ok(application, `${name}: SoftwareApplication-JSON-LD fehlt auf ${page.pathname}.`);
        assert.equal(
          application.description,
          page.description,
          `${name}: JSON-LD-Beschreibung auf ${page.pathname} passt nicht.`,
        );
        assert.deepEqual(
          application.offers.map(({ name: offerName, availability, url }) => ({
            name: offerName,
            availability,
            ...(url ? { url } : {}),
          })),
          expectedOffers,
          `${name}: strukturierte Angebote auf ${page.pathname} weichen von den Freigaben ab.`,
        );

        if (page.pathname === '/') {
          const website = graphs
            .flatMap((graph) => graph['@graph'] ?? [graph])
            .find((node) => node['@type'] === 'WebSite');
          assert.equal(
            website?.description,
            homePageDescription,
            `${name}: WebSite-JSON-LD-Beschreibung passt nicht zu den Freigaben.`,
          );
        }
      }
    }
  } finally {
    rmSync(temporaryRoot, { recursive: true, force: true });
  }
});
