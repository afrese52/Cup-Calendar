const storeDomains = ['play.google.com', 'apps.apple.com', 'itunes.apple.com'];

function normalizeConfirmedLinks(confirmedStoreLinks) {
  return new Set(
    confirmedStoreLinks
      .filter((url) => url !== null)
      .map((url) => new URL(url).href),
  );
}

export function assertStoreLinksConfirmed(
  storeLinks,
  { baseUrl, confirmedStoreLinks, structuredData = [] },
) {
  const confirmedUrls = normalizeConfirmedLinks(confirmedStoreLinks);
  const unconfirmedTargets = [];

  const targets = [
    ...storeLinks.map(({ pagePath, href }) => ({
      pagePath,
      href,
      source: 'Link',
    })),
  ];

  function collectStructuredDataUrls(value, pagePath, propertyPath = '$') {
    if (typeof value === 'string') {
      targets.push({
        pagePath,
        href: value,
        source: `strukturierte Daten (${propertyPath})`,
      });
      return;
    }

    if (Array.isArray(value)) {
      value.forEach((item, index) =>
        collectStructuredDataUrls(item, pagePath, `${propertyPath}[${index}]`),
      );
      return;
    }

    if (value && typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) {
        collectStructuredDataUrls(child, pagePath, `${propertyPath}.${key}`);
      }
    }
  }

  for (const { pagePath, data } of structuredData) {
    collectStructuredDataUrls(data, pagePath);
  }

  for (const { pagePath, href, source } of targets) {
    let targetUrl;
    try {
      targetUrl = new URL(href, baseUrl);
    } catch {
      continue;
    }

    const isStoreTarget = storeDomains.some((domain) =>
      targetUrl.hostname === domain || targetUrl.hostname.endsWith(`.${domain}`),
    );
    if (isStoreTarget && !confirmedUrls.has(targetUrl.href)) {
      unconfirmedTargets.push(`${pagePath} (${source}) → ${targetUrl.href}`);
    }
  }

  if (unconfirmedTargets.length > 0) {
    throw new Error(
      `Nicht bestätigte Store-Adressen dürfen nicht als Download-Ziel verlinkt sein oder in strukturierten Seitendaten enthalten sein:\n${unconfirmedTargets.join('\n')}`,
    );
  }
}
