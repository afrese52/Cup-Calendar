import assert from 'node:assert/strict';

import { getOfficialStoreUrl } from '../src/content/seo-pages.ts';

const schemaOrg = 'https://schema.org/';
const platforms = [
  { key: 'android', name: 'CupCal für Android' },
  { key: 'ios', name: 'CupCal für iOS' },
];

function hasType(node, expectedType) {
  return Array.isArray(node?.['@type'])
    ? node['@type'].includes(expectedType)
    : node?.['@type'] === expectedType;
}

function assertAbsoluteHttpsUrl(value, label) {
  assert.equal(typeof value, 'string', `${label} muss eine URL-Zeichenkette sein.`);
  let url;
  assert.doesNotThrow(() => {
    url = new URL(value);
  }, `${label} muss eine absolute URL sein.`);
  assert.equal(url.protocol, 'https:', `${label} muss HTTPS verwenden.`);
}

/**
 * Prüft die Schema.org-Typen und Eigenschaftswerte, die CupCal für seine
 * SoftwareApplication- und Offer-Knoten veröffentlicht.
 */
export function assertSoftwareApplicationSchema(
  application,
  { pagePath, confirmedStoreLinks },
) {
  const label = `${pagePath}: Schema.org`;
  assert.ok(hasType(application, 'SoftwareApplication'), `${label} muss vom Typ SoftwareApplication sein.`);
  assertAbsoluteHttpsUrl(application['@id'], `${label} SoftwareApplication.@id`);
  assert.equal(typeof application.name, 'string', `${label} SoftwareApplication.name muss Text sein.`);
  assert.ok(application.name.trim(), `${label} SoftwareApplication.name darf nicht leer sein.`);
  assert.equal(typeof application.description, 'string', `${label} SoftwareApplication.description muss Text sein.`);
  assert.ok(application.description.trim(), `${label} SoftwareApplication.description darf nicht leer sein.`);
  assert.equal(
    typeof application.applicationCategory,
    'string',
    `${label} SoftwareApplication.applicationCategory muss Text oder eine Schema.org-URL sein.`,
  );
  assert.ok(application.applicationCategory.trim(), `${label} SoftwareApplication.applicationCategory darf nicht leer sein.`);
  const operatingSystems = Array.isArray(application.operatingSystem)
    ? application.operatingSystem
    : [application.operatingSystem];
  assert.ok(
    operatingSystems.length > 0
      && operatingSystems.every((system) => typeof system === 'string' && system.trim()),
    `${label} SoftwareApplication.operatingSystem muss Text oder eine Liste aus Textwerten sein.`,
  );
  assert.ok(Array.isArray(application.offers), `${label} SoftwareApplication.offers muss eine Liste von Angeboten sein.`);
  assert.equal(
    application.offers.length,
    platforms.length,
    `${label} muss je ein Angebot für Android und iOS enthalten.`,
  );

  for (const platform of platforms) {
    const offer = application.offers.find((candidate) => candidate?.name === platform.name);
    const offerLabel = `${label} ${platform.name}`;
    assert.ok(offer, `${offerLabel} fehlt.`);
    assert.ok(hasType(offer, 'Offer'), `${offerLabel} muss vom Typ Offer sein.`);
    assert.equal(typeof offer.name, 'string', `${offerLabel}.name muss Text sein.`);
    assert.ok(offer.name.trim(), `${offerLabel}.name darf nicht leer sein.`);
    assert.equal(
      typeof offer.availability,
      'string',
      `${offerLabel}.availability muss eine Schema.org-URL sein.`,
    );

    const confirmedUrl = confirmedStoreLinks[platform.key];
    const expectedAvailability = confirmedUrl
      ? `${schemaOrg}InStock`
      : `${schemaOrg}OutOfStock`;
    assert.equal(
      offer.availability,
      expectedAvailability,
      `${offerLabel}.availability muss den bestätigten Store-Status abbilden.`,
    );

    if (!confirmedUrl) {
      assert.equal(
        Object.hasOwn(offer, 'url'),
        false,
        `${offerLabel} darf ohne Store-Freigabe keine Download-URL enthalten.`,
      );
      continue;
    }

    const officialUrl = getOfficialStoreUrl(confirmedUrl, platform.key);
    assert.equal(officialUrl, confirmedUrl, `${offerLabel} muss die kanonische offizielle Store-URL verwenden.`);
    assertAbsoluteHttpsUrl(offer.url, `${offerLabel}.url`);
    assert.equal(
      offer.url,
      officialUrl,
      `${offerLabel}.url muss der bestätigten offiziellen Store-URL entsprechen.`,
    );
  }
}
