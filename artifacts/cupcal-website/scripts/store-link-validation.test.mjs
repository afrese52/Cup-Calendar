import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createSoftwareApplicationSchema,
  createStoreSearchMetadata,
  getOfficialStoreUrl,
} from '../src/content/seo-pages.ts';
import { assertStoreLinksConfirmed } from './store-link-validation.mjs';

const baseUrl = 'https://cupcal.app/';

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

    assert.match(homePageDescription, /Android/);
    assert.match(homePageDescription, /iOS/);
    assert.match(calendarAppDescription, /Android/);
    assert.match(calendarAppDescription, /iOS/);
    assert.ok(
      homePageDescription.length >= 150 && homePageDescription.length <= 160,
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
          new RegExp(`${platform} noch nicht verfügbar`),
        );
      }
    }
  }
});
