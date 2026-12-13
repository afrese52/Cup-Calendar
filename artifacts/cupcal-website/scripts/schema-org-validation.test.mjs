import assert from 'node:assert/strict';
import test from 'node:test';

import { assertSoftwareApplicationSchema } from './schema-org-validation.mjs';

const androidUrl = 'https://play.google.com/store/apps/details?id=de.cup.calendar';
const iosUrl = 'https://apps.apple.com/app/cupcal/id1234567890';

function createApplication(links = { android: null, ios: null }) {
  return {
    '@type': 'SoftwareApplication',
    '@id': 'https://cupcal.af-software.app/#cupcal-app',
    name: 'CupCal',
    description: 'Turniere und Termine im CupCal-Kalender.',
    applicationCategory: 'UtilitiesApplication',
    operatingSystem: ['Android', 'iOS'],
    offers: [
      { '@type': 'Offer', name: 'CupCal für Android', availability: links.android ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock', ...(links.android ? { url: links.android } : {}) },
      { '@type': 'Offer', name: 'CupCal für iOS', availability: links.ios ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock', ...(links.ios ? { url: links.ios } : {}) },
    ],
  };
}

function validate(application, links = { android: null, ios: null }) {
  assertSoftwareApplicationSchema(application, {
    pagePath: '/',
    confirmedStoreLinks: links,
  });
}

test('akzeptiert schema.org-konforme nicht verfügbare Angebote ohne URL', () => {
  assert.doesNotThrow(() => validate(createApplication()));
});

test('akzeptiert verfügbare Angebote nur mit bestätigten offiziellen Store-URLs', () => {
  assert.doesNotThrow(() => validate(
    createApplication({ android: androidUrl, ios: iosUrl }),
    { android: androidUrl, ios: iosUrl },
  ));
});

test('weist nicht verfügbare Angebote mit einer URL zurück', () => {
  const application = createApplication();
  application.offers[0].url = androidUrl;
  assert.throws(() => validate(application), /darf ohne Store-Freigabe keine Download-URL enthalten/);
});

test('weist unbekannte Schema.org-Angebotstypen zurück', () => {
  const application = createApplication();
  application.offers[0]['@type'] = 'Product';
  assert.throws(() => validate(application), /muss vom Typ Offer sein/);
});

test('weist verfügbare Angebote mit fremden URLs zurück', () => {
  const application = createApplication({
    android: 'https://example.com/download',
    ios: null,
  });
  assert.throws(
    () => validate(application, { android: 'https://example.com/download', ios: null }),
    /keine gültige offizielle CupCal-Store-Seite/,
  );
});

test('weist ungültige Verfügbarkeitswerte zurück', () => {
  const application = createApplication();
  application.offers[0].availability = 'https://schema.org/Available';
  assert.throws(() => validate(application), /availability muss den bestätigten Store-Status abbilden/);
});
