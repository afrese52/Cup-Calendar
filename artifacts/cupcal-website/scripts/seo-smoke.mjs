import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from 'playwright';

import { createStaticServer } from '../server/serve.js';
import {
  EPIC_FAN_CONTENT_DISCLAIMER,
  HOME_PAGE_DESCRIPTION,
  HOME_PAGE_H1,
  HOME_PAGE_TITLE,
  ANDROID_RELEASE_DATE,
  ANDROID_RELEASE_DATE_COMPACT,
  confirmedStoreLinks,
  homePageDescription,
  SEO_DESCRIPTION_MAX_LENGTH,
  SEO_DESCRIPTION_MIN_LENGTH,
  seoTopicPages,
  SITE_ORIGIN,
} from '../src/content/seo-pages.ts';
import { deletionConfirmationPage, legalPages } from '../src/content/legal-pages.ts';
import { assertStoreLinksConfirmed } from './store-link-validation.mjs';
import { assertSoftwareApplicationSchema } from './schema-org-validation.mjs';
import { assertSocialTitlesMatch } from './social-title-validation.mjs';
import { assertSeoTitleLength } from './seo-title-validation.mjs';
import { assertNoBrokenInternalLinks } from './internal-link-validation.mjs';
import {
  assertPlatformAvailability,
  assertPlatformAvailabilityIfMentioned,
  assertPlatformAvailabilityInTextSources,
  extractTextAttributeSources,
} from './store-availability-validation.mjs';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const publicRoot = path.join(projectRoot, 'dist/public');
const builtIndexPath = path.join(publicRoot, 'index.html');
const socialImageDimensions = new Map();
const expectedSitemapUrls = [
  `${SITE_ORIGIN}/`,
  ...seoTopicPages.map((page) => `${SITE_ORIGIN}${page.path}`),
  ...legalPages.map((page) => `${SITE_ORIGIN}${page.path}`),
];
const confirmedStoreDownloadUrls = new Set(
  Object.values(confirmedStoreLinks)
    .filter((url) => url !== null)
    .map((url) => new URL(url).href),
);
const topicPagesByUrl = new Map(
  seoTopicPages.map((page) => [`${SITE_ORIGIN}${page.path}`, page]),
);
const legalPagesByUrl = new Map(
  legalPages.map((page) => [`${SITE_ORIGIN}${page.path}`, page]),
);

function readAttribute(tag, name) {
  const match = tag.match(new RegExp(`\\b${name}\\s*=\\s*(["'])(.*?)\\1`, 'i'));
  return match?.[2] ?? null;
}

function decodeHtml(value) {
  return value
    .replaceAll('&amp;', '&')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>');
}

function extractTitle(html) {
  return decodeHtml(html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.trim() ?? '');
}

function extractMetaDescription(html) {
  const tag = html.match(/<meta\b(?=[^>]*\bname=["']description["'])[^>]*>/i)?.[0];
  return tag ? decodeHtml(readAttribute(tag, 'content') ?? '') : '';
}

function assertMetaDescription(description, pathname) {
  assert.ok(description, `${pathname} hat keine Meta-Beschreibung.`);
  assert.ok(
    description.length >= SEO_DESCRIPTION_MIN_LENGTH
      && description.length <= SEO_DESCRIPTION_MAX_LENGTH,
    `${pathname} hat eine Meta-Beschreibung mit ${description.length} Zeichen; erlaubt sind ${SEO_DESCRIPTION_MIN_LENGTH} bis ${SEO_DESCRIPTION_MAX_LENGTH} Zeichen.`,
  );
}

function extractMetaContentByAttribute(html, attribute, value) {
  const tag = [...html.matchAll(/<meta\b[^>]*>/gi)]
    .map((match) => match[0])
    .find((candidate) => readAttribute(candidate, attribute)?.toLowerCase() === value);
  return tag ? decodeHtml(readAttribute(tag, 'content') ?? '') : '';
}

function countMetaTagsByAttribute(html, attribute, value) {
  return [...html.matchAll(/<meta\b[^>]*>/gi)]
    .map((match) => match[0])
    .filter((candidate) => readAttribute(candidate, attribute)?.toLowerCase() === value)
    .length;
}

function extractCanonical(html) {
  const tag = html.match(/<link\b(?=[^>]*\brel=["']canonical["'])[^>]*>/i)?.[0];
  return tag ? readAttribute(tag, 'href') : null;
}

function extractRobotsDirectives(html) {
  return [...html.matchAll(
    /<meta\b(?=[^>]*\bname=["'](?:robots|googlebot|googlebot-news)["'])[^>]*>/gi,
  )].map((match) => readAttribute(match[0], 'content') ?? '');
}

function extractStructuredData(html, pathname) {
  const scripts = [...html.matchAll(
    /<script\b(?=[^>]*\btype=["']application\/ld\+json["'])[^>]*>([\s\S]*?)<\/script>/gi,
  )];
  assert.ok(scripts.length > 0, `${pathname} enthält keine JSON-LD-Daten.`);

  return scripts.flatMap((script) => {
    let document;
    try {
      document = JSON.parse(script[1]);
    } catch (error) {
      assert.fail(`${pathname} enthält ungültiges JSON-LD: ${error.message}`);
    }
    assert.equal(document['@context'], 'https://schema.org', `${pathname} muss Schema.org verwenden.`);
    return Array.isArray(document['@graph']) ? document['@graph'] : [document];
  });
}

function schemaNodesOfType(nodes, type) {
  return nodes.filter((node) =>
    Array.isArray(node['@type'])
      ? node['@type'].includes(type)
      : node['@type'] === type,
  );
}

function extractHeadings(html) {
  return [...html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)].map((match) =>
    decodeHtml(match[1].replace(/<[^>]*>/g, '').trim()),
  );
}

function extractRenderedText(html) {
  return decodeHtml(
    html
      .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<[^>]*>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim(),
  );
}

function extractAnchorHrefs(html) {
  return [...html.matchAll(/<a\b[^>]*>/gi)]
    .map((match) => readAttribute(match[0], 'href'))
    .filter((href) => href !== null)
    .map(decodeHtml);
}

function extractAnchors(html) {
  return [...html.matchAll(/<a\b[^>]*>/gi)].map((match) => ({
    testId: readAttribute(match[0], 'data-testid'),
    href: readAttribute(match[0], 'href') === null
      ? null
      : decodeHtml(readAttribute(match[0], 'href')),
  }));
}

function assertPublishedReleaseStatus(
  html,
  pageLabel,
  {
    checkSearchDescription = false,
    androidAvailable = false,
    iosAvailable = false,
  } = {},
) {
  const text = extractRenderedText(html);
  assertPlatformAvailability(text, 'android', androidAvailable, pageLabel);
  assertPlatformAvailability(text, 'ios', iosAvailable, pageLabel);
  if (!androidAvailable) {
    assert.ok(
      text.includes(ANDROID_RELEASE_DATE),
      `${pageLabel} zeigt nicht den aktuellen Android-Termin ${ANDROID_RELEASE_DATE}.`,
    );
    assert.doesNotMatch(
      text,
      /30\.\s*November\s+2026|30\.11\.2026/i,
      `${pageLabel} enthält noch den abgelaufenen Android-Termin vom 30. November 2026.`,
    );
  }
  if (checkSearchDescription) {
    const description = extractMetaDescription(html);
    assertPlatformAvailability(description, 'android', androidAvailable, `${pageLabel}: Suchbeschreibung`);
    assertPlatformAvailability(description, 'ios', iosAvailable, `${pageLabel}: Suchbeschreibung`);
    if (!androidAvailable) {
      assert.ok(
        description.includes(`Android geplant am ${ANDROID_RELEASE_DATE_COMPACT}`),
        `${pageLabel}: Suchbeschreibung nennt nicht den aktuellen Android-Termin ${ANDROID_RELEASE_DATE_COMPACT}.`,
      );
      assert.doesNotMatch(
        description,
        /30\.\s*November\s+2026|30\.11\.2026/i,
        `${pageLabel}: Suchbeschreibung enthält noch den abgelaufenen Android-Termin vom 30. November 2026.`,
      );
    }
  }
}

function extractPlatformClaims(value, platform) {
  const platformPattern = platform === 'android' ? /\bandroid(?:-app)?\b/i : /\bios\b/i;
  return value
    .replace(/(\d)\.(?=\s+[A-ZÄÖÜ])/g, '$1')
    .split(/[.!?;]\s+/)
    .map((clause) => clause.trim())
    .filter((clause) => platformPattern.test(clause));
}

function assertBrowserPlatformAvailability(value, platform, available, label, onlyIfMentioned = false) {
  const claims = extractPlatformClaims(value, platform);
  if (onlyIfMentioned && claims.length === 0) return;
  try {
    assertPlatformAvailability(value, platform, available, label);
  } catch (error) {
    const conflictingClaim = claims.length > 0
      ? claims.map((claim) => `„${claim}“`).join('; ')
      : 'keine eindeutige Verfügbarkeitsaussage';
    assert.fail(`${error.message} Abweichende Aussage auf ${label}: ${conflictingClaim}.`);
  }
}

function extractSitemapUrls(xml) {
  return [...xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/gi)].map((match) =>
    decodeHtml(match[1].trim()),
  );
}

function assertContentType(response, expectedType, label) {
  const actualType = response.headers.get('content-type') ?? '';
  assert.ok(
    actualType.toLowerCase().includes(expectedType),
    `${label} liefert Content-Type "${actualType}" statt "${expectedType}".`,
  );
}

async function startLocalServer() {
  const server = createStaticServer({ root: publicRoot, basePath: '/' });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    server,
    baseUrl: `http://127.0.0.1:${server.address().port}`,
  };
}

async function closeServer(server) {
  if (!server?.listening) return;
  await new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

async function assertHydratedStoreAvailability(sitemapUrls, baseUrl) {
  let browser;
  try {
    let chromiumExecutable = process.env.CHROMIUM_BIN;
    if (!chromiumExecutable) {
      try {
        await access('/repl/tools/bin/chromium');
        chromiumExecutable = '/repl/tools/bin/chromium';
      } catch {
        // Outside Replit, use Playwright's managed Chromium installation.
      }
    }
    browser = await chromium.launch({
      headless: true,
      timeout: 20_000,
      args: ['--no-sandbox'],
      ...(chromiumExecutable
        ? { executablePath: chromiumExecutable }
        : {}),
    });
    const page = await browser.newPage();

    for (const sitemapUrl of sitemapUrls) {
      const pathname = new URL(sitemapUrl).pathname;
      const pageUrl = new URL(pathname, `${baseUrl.replace(/\/+$/, '')}/`).href;
      let response;
      try {
        response = await page.goto(pageUrl, { waitUntil: 'load', timeout: 30_000 });
      } catch (error) {
        assert.fail(`${pathname}: Browser-Seite konnte nicht vollständig geladen werden: ${error.message}`);
      }
      assert.equal(response?.status(), 200, `${pathname}: Browser-Aufruf lieferte keinen HTTP-200-Status.`);

      await page.locator('#root > *').first().waitFor({ state: 'attached', timeout: 10_000 })
        .catch((error) => {
          assert.fail(`${pathname}: React-App wurde im Browser nicht gerendert: ${error.message}`);
        });
      await page.waitForFunction(
        () => document.documentElement.dataset.cupcalHydrated === 'true',
        null,
        { timeout: 10_000 },
      ).catch((error) => {
        assert.fail(`${pathname}: React-Hydrierung wurde im Browser nicht abgeschlossen: ${error.message}`);
      });
      await page.evaluate(() => new Promise((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(resolve));
      }));

      const browserContent = await page.evaluate(() => {
        const description = (selector) =>
          document.querySelector(selector)?.getAttribute('content') ?? '';
        const structuredDescriptions = [...document.querySelectorAll(
          'script[type="application/ld+json"]',
        )].flatMap((script) => {
          const data = JSON.parse(script.textContent ?? 'null');
          const nodes = Array.isArray(data?.['@graph']) ? data['@graph'] : [data];
          return nodes
            .filter((node) => typeof node?.description === 'string')
            .map((node) => node.description);
        });
        const textAttributeSources = [...document.querySelectorAll('[alt], [title], [aria-label]')]
          .flatMap((element) => ['alt', 'title', 'aria-label']
            .filter((attribute) => element.hasAttribute(attribute))
            .map((attribute) => ({
              source: `${attribute} (<${element.tagName.toLowerCase()}>)`,
              value: element.getAttribute(attribute) ?? '',
            })));

        return {
          visibleText: document.body.innerText.replace(/\s+/g, ' ').trim(),
          textAttributeSources,
          metadata: [
            ['Seitentitel', document.title],
            ['Meta-Beschreibung', description('meta[name="description"]')],
            ['Open-Graph-Beschreibung', description('meta[property="og:description"]')],
            ['Twitter-Beschreibung', description('meta[name="twitter:description"]')],
            ...structuredDescriptions.map((value, index) => [
              `Schema.org-Beschreibung ${index + 1}`,
              value,
            ]),
          ],
        };
      }).catch((error) => {
        assert.fail(`${pathname}: Browser-Metadaten konnten nach dem Laden nicht gelesen werden: ${error.message}`);
      });

      const isHomePage = pathname === '/';
      const isCalendarAppPage = pathname === '/turnierkalender-app/';
      assertPlatformAvailabilityInTextSources(
        browserContent.textAttributeSources,
        'android',
        confirmedStoreLinks.android !== null,
        pathname,
      );
      assertPlatformAvailabilityInTextSources(
        browserContent.textAttributeSources,
        'ios',
        confirmedStoreLinks.ios !== null,
        pathname,
      );
      const visibleLabel = `${pathname}: Browser nach Hydration, sichtbarer Text`;
      if (isHomePage || isCalendarAppPage) {
        for (const platform of ['android', 'ios']) {
          assertBrowserPlatformAvailability(
            browserContent.visibleText,
            platform,
            confirmedStoreLinks[platform] !== null,
            visibleLabel,
          );
        }
      } else {
        for (const platform of ['android', 'ios']) {
          assertBrowserPlatformAvailability(
            browserContent.visibleText,
            platform,
            confirmedStoreLinks[platform] !== null,
            visibleLabel,
            true,
          );
        }
      }

      for (const [metadataLabel, value] of browserContent.metadata) {
        const label = `${pathname}: Browser nach Hydration, ${metadataLabel}`;
        if (isCalendarAppPage && metadataLabel === 'Meta-Beschreibung') {
          for (const platform of ['android', 'ios']) {
            assertBrowserPlatformAvailability(
              value,
              platform,
              confirmedStoreLinks[platform] !== null,
              label,
            );
          }
          continue;
        }
        for (const platform of ['android', 'ios']) {
          assertBrowserPlatformAvailability(
            value,
            platform,
            confirmedStoreLinks[platform] !== null,
            label,
            true,
          );
        }
      }

      console.log(`Store-Angaben nach Browser-Hydration geprüft: ${pathname}`);
    }
  } finally {
    await browser?.close();
  }
}

async function fetchSeoResource(url, options = {}) {
  const headers = new Headers(options.headers ?? {});
  if (!['127.0.0.1', 'localhost', '::1'].includes(new URL(url).hostname)) {
    headers.set('connection', 'close');
  }
  return fetch(url, { ...options, headers });
}

async function assertSocialPreviewMetadata(html, pageUrl, description, baseUrl) {
  const pathname = new URL(pageUrl).pathname;
  const requiredTags = [
    ['property', 'og:title'],
    ['name', 'twitter:title'],
    ['property', 'og:description'],
    ['name', 'twitter:description'],
    ['property', 'og:url'],
    ['property', 'og:type'],
    ['property', 'og:site_name'],
    ['property', 'og:image'],
    ['property', 'og:image:width'],
    ['property', 'og:image:height'],
    ['property', 'og:image:alt'],
    ['name', 'twitter:card'],
    ['name', 'twitter:image'],
    ['name', 'twitter:image:alt'],
  ];
  for (const [attribute, value] of requiredTags) {
    assert.equal(
      countMetaTagsByAttribute(html, attribute, value),
      1,
      `${pathname} muss genau ein Meta-Tag für ${value} enthalten.`,
    );
  }

  const ogDescription = extractMetaContentByAttribute(html, 'property', 'og:description');
  const twitterDescription = extractMetaContentByAttribute(html, 'name', 'twitter:description');
  const ogUrl = extractMetaContentByAttribute(html, 'property', 'og:url');

  assert.equal(ogDescription, description, `${pathname} Open-Graph-Beschreibung weicht von der Seite ab.`);
  assert.equal(twitterDescription, description, `${pathname} Twitter-Beschreibung weicht von der Seite ab.`);
  assert.equal(ogUrl, pageUrl, `${pathname} Open-Graph-URL muss der Canonical-Seite entsprechen.`);
  assert.equal(
    extractMetaContentByAttribute(html, 'property', 'og:type'),
    'website',
    `${pathname} Open-Graph-Typ muss website sein.`,
  );
  assert.equal(
    extractMetaContentByAttribute(html, 'property', 'og:site_name'),
    'CupCal',
    `${pathname} Open-Graph-Seitenname muss CupCal sein.`,
  );
  assert.equal(
    extractMetaContentByAttribute(html, 'name', 'twitter:card'),
    'summary_large_image',
    `${pathname} braucht eine große Twitter-Bildkarte.`,
  );

  const ogImageValue = extractMetaContentByAttribute(html, 'property', 'og:image');
  const twitterImageValue = extractMetaContentByAttribute(html, 'name', 'twitter:image');
  assert.ok(ogImageValue, `${pathname} hat kein Open-Graph-Vorschaubild.`);
  assert.equal(
    twitterImageValue,
    ogImageValue,
    `${pathname} Open-Graph- und Twitter-Vorschaubilder müssen übereinstimmen.`,
  );

  let ogImageUrl;
  try {
    ogImageUrl = new URL(ogImageValue);
  } catch (error) {
    assert.fail(`${pathname} Open-Graph-Vorschaubild ist keine gültige URL: ${error.message}`);
  }
  assert.equal(ogImageUrl.protocol, 'https:', `${pathname} Vorschaubild muss über HTTPS geladen werden.`);
  assert.equal(
    ogImageUrl.origin,
    new URL(pageUrl).origin,
    `${pathname} Vorschaubild muss von derselben Website stammen.`,
  );
  assert.equal(ogImageUrl.search, '', `${pathname} Vorschaubild darf keine Suchparameter enthalten.`);
  assert.equal(ogImageUrl.hash, '', `${pathname} Vorschaubild darf kein URL-Fragment enthalten.`);

  const imageAlt = extractMetaContentByAttribute(html, 'property', 'og:image:alt');
  const twitterImageAlt = extractMetaContentByAttribute(html, 'name', 'twitter:image:alt');
  assert.ok(
    imageAlt.trim().length >= 20 && /cupcal|turnierkalender/i.test(imageAlt),
    `${pathname} braucht einen aussagekräftigen Open-Graph-Alternativtext.`,
  );
  assert.equal(
    twitterImageAlt,
    imageAlt,
    `${pathname} Open-Graph- und Twitter-Alternativtexte müssen übereinstimmen.`,
  );

  const declaredWidth = Number(extractMetaContentByAttribute(html, 'property', 'og:image:width'));
  const declaredHeight = Number(extractMetaContentByAttribute(html, 'property', 'og:image:height'));
  assert.ok(declaredWidth > 0, `${pathname} braucht eine positive Open-Graph-Bildbreite.`);
  assert.ok(declaredHeight > 0, `${pathname} braucht eine positive Open-Graph-Bildhöhe.`);

  let dimensions = socialImageDimensions.get(ogImageValue);
  if (!dimensions) {
    let imageResponse;
    try {
      imageResponse = await fetchSeoResource(`${baseUrl}${ogImageUrl.pathname}`);
    } catch (error) {
      assert.fail(`${pathname} Open-Graph-Vorschaubild konnte nicht abgerufen werden: ${error.message}`);
    }
    assert.equal(imageResponse.status, 200, `${pathname} Vorschaubild muss erreichbar sein.`);
    assertContentType(imageResponse, 'image/png', `${pathname} Open-Graph-Vorschaubild`);
    let imageBytes;
    try {
      imageBytes = Buffer.from(await imageResponse.arrayBuffer());
    } catch (error) {
      assert.fail(`${pathname} Open-Graph-Vorschaubild konnte nicht vollständig gelesen werden: ${error.message}`);
    }
    assert.equal(
      imageBytes.subarray(0, 8).toString('hex'),
      '89504e470d0a1a0a',
      `${pathname} Vorschaubild muss eine gültige PNG-Datei sein.`,
    );
    assert.ok(imageBytes.length >= 24, `${pathname} Vorschaubild enthält keinen vollständigen PNG-Kopf.`);
    dimensions = {
      width: imageBytes.readUInt32BE(16),
      height: imageBytes.readUInt32BE(20),
    };
    socialImageDimensions.set(ogImageValue, dimensions);
  }

  assert.equal(
    declaredWidth,
    dimensions.width,
    `${pathname} angegebene Open-Graph-Bildbreite stimmt nicht mit der PNG-Datei überein.`,
  );
  assert.equal(
    declaredHeight,
    dimensions.height,
    `${pathname} angegebene Open-Graph-Bildhöhe stimmt nicht mit der PNG-Datei überein.`,
  );
}

async function runSmokeTest() {
  await readFile(builtIndexPath).catch(() => {
    throw new Error('Kein Produktionsbuild gefunden. Führe zuerst „pnpm run build“ aus.');
  });

  const configuredBaseUrl =
    process.env.SEO_SMOKE_BASE_URL ??
    (process.argv.includes('--live') ? SITE_ORIGIN : undefined);
  const remoteUrl = configuredBaseUrl ? new URL(configuredBaseUrl) : null;
  if (remoteUrl) {
    assert.ok(
      remoteUrl.protocol === 'http:' || remoteUrl.protocol === 'https:',
      'SEO_SMOKE_BASE_URL muss eine HTTP- oder HTTPS-Adresse sein.',
    );
    assert.equal(remoteUrl.username, '', 'SEO_SMOKE_BASE_URL darf keine Zugangsdaten enthalten.');
    assert.equal(remoteUrl.password, '', 'SEO_SMOKE_BASE_URL darf keine Zugangsdaten enthalten.');
    assert.ok(
      remoteUrl.pathname === '/' && !remoteUrl.search && !remoteUrl.hash,
      'SEO_SMOKE_BASE_URL muss auf die Domainwurzel zeigen.',
    );
  }

  let server;
  let baseUrl = configuredBaseUrl?.replace(/\/+$/, '');
  try {
    if (!baseUrl) {
      const local = await startLocalServer();
      server = local.server;
      baseUrl = local.baseUrl;
    }

    const sitemapResponse = await fetchSeoResource(`${baseUrl}/sitemap.xml`);
    assert.equal(sitemapResponse.status, 200, 'sitemap.xml muss mit HTTP 200 antworten.');
    assertContentType(sitemapResponse, 'xml', 'sitemap.xml');
    const sitemapXml = await sitemapResponse.text();
    assert.match(sitemapXml, /<urlset\b/i, 'sitemap.xml muss ein gültiges URL-Set enthalten.');

    const sitemapUrls = extractSitemapUrls(sitemapXml);
    assert.ok(sitemapUrls.length >= expectedSitemapUrls.length, 'Die Sitemap enthält zu wenige URLs.');
    assert.equal(new Set(sitemapUrls).size, sitemapUrls.length, 'Die Sitemap enthält doppelte URLs.');
    for (const expectedUrl of expectedSitemapUrls) {
      assert.ok(sitemapUrls.includes(expectedUrl), `Die Sitemap enthält ${expectedUrl} nicht.`);
    }

    const sitemapOrigin = new URL(sitemapUrls[0]).origin;
    const homepageUrl = `${sitemapOrigin}/`;
    assert.ok(sitemapUrls.includes(homepageUrl), 'Die Sitemap muss die Domainwurzel enthalten.');
    for (const sitemapUrl of sitemapUrls) {
      const parsedUrl = new URL(sitemapUrl);
      assert.equal(parsedUrl.origin, sitemapOrigin, `Fremde Domain in der Sitemap: ${sitemapUrl}`);
      assert.equal(parsedUrl.search, '', `Suchparameter in Canonical-Sitemap-URL: ${sitemapUrl}`);
      assert.equal(parsedUrl.hash, '', `Fragment in Sitemap-URL: ${sitemapUrl}`);
    }
    if (remoteUrl) {
      assert.equal(remoteUrl.origin, sitemapOrigin, 'Die Live-Adresse stimmt nicht mit der Sitemap-Domain überein.');
    }

    const homepageResponse = await fetchSeoResource(`${baseUrl}/`, { redirect: 'manual' });
    assert.equal(homepageResponse.status, 200, 'Die Startseite muss direkt an der Domainwurzel HTTP 200 liefern.');
    assert.equal(
      new URL(homepageResponse.url).pathname,
      '/',
      'Die Startseite darf nicht auf einen zusätzlichen Pfad umleiten.',
    );
    assertContentType(homepageResponse, 'text/html', 'Die Startseite');
    const homepageHtml = await homepageResponse.text();
    assertMetaDescription(extractMetaDescription(homepageHtml), '/');
    assert.equal(extractCanonical(homepageHtml), homepageUrl, 'Die Canonical-URL der Startseite muss der Domainwurzel entsprechen.');
    if (remoteUrl) {
      assertPublishedReleaseStatus(homepageHtml, 'Die Startseite', {
        androidAvailable: confirmedStoreLinks.android !== null,
        iosAvailable: confirmedStoreLinks.ios !== null,
      });
    } else {
      assert.equal(
        extractMetaDescription(homepageHtml),
        homePageDescription,
        'Die lokale Meta-Beschreibung muss zum bestätigten Store-Status passen.',
      );
    }
    assert.doesNotMatch(
      extractRobotsDirectives(homepageHtml).join(' '),
      /\b(?:noindex|none)\b/i,
      'Die Startseite darf nicht über Robots-Meta-Tags gesperrt sein.',
    );
    assert.doesNotMatch(
      homepageResponse.headers.get('x-robots-tag') ?? '',
      /\b(?:noindex|none)\b/i,
      'Die Startseite darf nicht über den X-Robots-Tag gesperrt sein.',
    );

    const robotsResponse = await fetchSeoResource(`${baseUrl}/robots.txt`);
    assert.equal(robotsResponse.status, 200, 'robots.txt muss mit HTTP 200 antworten.');
    assertContentType(robotsResponse, 'text/plain', 'robots.txt');
    const robotsTxt = await robotsResponse.text();
    assert.match(robotsTxt, /^User-agent:\s*\*\s*$/im, 'robots.txt muss allgemeine Crawler-Regeln enthalten.');
    assert.match(robotsTxt, /^Allow:\s*\/\s*$/im, 'robots.txt muss das Crawlen erlauben.');
    const sitemapDirectives = robotsTxt
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => /^Sitemap:/i.test(line))
      .map((line) => line.replace(/^Sitemap:\s*/i, ''));
    assert.deepEqual(
      sitemapDirectives,
      [`${sitemapOrigin}/sitemap.xml`],
      'robots.txt muss genau eine Sitemap auf derselben veröffentlichten Domain angeben.',
    );

    const observedTitles = new Set();
    const observedDescriptions = new Set();
    const observedCanonicals = new Set();
    const storeLinkTargets = [];
    const structuredDataTargets = [];
    let calendarAppAnchors = [];
    let homepageAnchors = [];
    const pageAnchorsByPath = new Map();
    let organizationLogoChecked = false;
    let homeReleaseStatusChecked = false;
    let calendarAppReleaseStatusChecked = false;

    for (const sitemapUrl of sitemapUrls) {
      const sitemapPageUrl = new URL(sitemapUrl);
      const response = await fetchSeoResource(`${baseUrl}${sitemapPageUrl.pathname}`);
      assert.equal(response.status, 200, `${sitemapPageUrl.pathname} muss mit HTTP 200 antworten.`);
      assertContentType(response, 'text/html', sitemapPageUrl.pathname);
      const html = await response.text();
      const isHomePage = sitemapPageUrl.pathname === '/';
      const isCalendarAppPage = sitemapPageUrl.pathname === '/turnierkalender-app/';
      const textAttributeSources = extractTextAttributeSources(html);
      for (const platform of ['android', 'ios']) {
        assertPlatformAvailabilityInTextSources(
          textAttributeSources,
          platform,
          confirmedStoreLinks[platform] !== null,
          sitemapPageUrl.pathname,
        );
      }
      assert.ok(
        html.includes(EPIC_FAN_CONTENT_DISCLAIMER),
        `${sitemapPageUrl.pathname} muss den vorgeschriebenen Epic-Fan-Content-Hinweis enthalten.`,
      );
      const anchors = extractAnchors(html);
      pageAnchorsByPath.set(sitemapPageUrl.pathname, anchors);
      if (isHomePage || isCalendarAppPage) {
        assertPublishedReleaseStatus(
          html,
          isHomePage ? 'Die Startseite' : 'Die Kalender-App-Themenseite',
          {
            checkSearchDescription: isCalendarAppPage,
            androidAvailable: confirmedStoreLinks.android !== null,
            iosAvailable: confirmedStoreLinks.ios !== null,
          },
        );
        if (isHomePage) homeReleaseStatusChecked = true;
        if (isHomePage) homepageAnchors = anchors;
        if (isCalendarAppPage) {
          calendarAppReleaseStatusChecked = true;
          calendarAppAnchors = anchors;
        }
      }

      for (const href of extractAnchorHrefs(html)) {
        storeLinkTargets.push({ pagePath: sitemapPageUrl.pathname, href });
      }

      const title = extractTitle(html);
      assert.ok(title, `${sitemapPageUrl.pathname} hat keinen Seitentitel.`);
      assertSeoTitleLength(title, sitemapPageUrl.pathname);
      assertSocialTitlesMatch(
        sitemapPageUrl.pathname,
        title,
        extractMetaContentByAttribute(html, 'property', 'og:title'),
        extractMetaContentByAttribute(html, 'name', 'twitter:title'),
      );
      if (isHomePage) {
        assert.equal(title, HOME_PAGE_TITLE, 'Der Seitentitel der Startseite muss den inoffiziellen Fortnite-Kalender nennen.');
        assert.equal(extractMetaDescription(html), HOME_PAGE_DESCRIPTION);
        assert.equal(extractHeadings(html)[0], HOME_PAGE_H1);
        assert.match(
          extractRenderedText(html),
          /Die Kalenderansicht zeigt derzeit Beispieldaten; Live-Turniertermine sind noch nicht angebunden\./,
          'Die Startseite muss klar sagen, dass sie noch keine Live-Turnierdaten enthält.',
        );
      }
      assert.ok(!observedTitles.has(title), `Doppelter Seitentitel: ${title}`);
      observedTitles.add(title);

      const description = extractMetaDescription(html);
      assertMetaDescription(description, sitemapPageUrl.pathname);
      assert.ok(!observedDescriptions.has(description), `Doppelte Meta-Beschreibung: ${sitemapPageUrl.pathname}`);
      observedDescriptions.add(description);
      assert.equal(
        extractMetaContentByAttribute(html, 'property', 'og:description'),
        description,
        `Open-Graph-Beschreibung weicht auf ${sitemapPageUrl.pathname} von der Meta-Beschreibung ab.`,
      );
      assert.equal(
        extractMetaContentByAttribute(html, 'name', 'twitter:description'),
        description,
        `Twitter-Beschreibung weicht auf ${sitemapPageUrl.pathname} von der Meta-Beschreibung ab.`,
      );
      await assertSocialPreviewMetadata(html, sitemapUrl, description, baseUrl);
      assert.doesNotMatch(
        extractRobotsDirectives(html).join(' '),
        /\b(?:noindex|none)\b/i,
        `${sitemapPageUrl.pathname} darf nicht über Robots-Meta-Tags gesperrt sein.`,
      );
      assert.doesNotMatch(
        response.headers.get('x-robots-tag') ?? '',
        /\b(?:noindex|none)\b/i,
        `${sitemapPageUrl.pathname} darf nicht über den X-Robots-Tag gesperrt sein.`,
      );

      const canonical = extractCanonical(html);
      assert.equal(canonical, sitemapUrl, `Falsche Canonical-URL auf ${sitemapPageUrl.pathname}.`);
      assert.ok(!observedCanonicals.has(canonical), `Doppelte Canonical-URL: ${canonical}`);
      observedCanonicals.add(canonical);

      const headings = extractHeadings(html);
      assert.equal(headings.length, 1, `${sitemapPageUrl.pathname} muss genau eine H1 enthalten.`);

      const schemaNodes = extractStructuredData(html, sitemapPageUrl.pathname);
      structuredDataTargets.push({
        pagePath: sitemapPageUrl.pathname,
        data: schemaNodes,
      });
      const availabilitySources = [
        {
          label: `${sitemapPageUrl.pathname}: Seiteninhalt`,
          value: extractRenderedText(html),
        },
        {
          label: `${sitemapPageUrl.pathname}: Meta-Beschreibung`,
          value: description,
        },
        ...schemaNodes
          .filter((node) => typeof node.description === 'string')
          .map((node) => ({
            label: `${sitemapPageUrl.pathname}: Schema.org-Beschreibung (${Array.isArray(node['@type']) ? node['@type'].join(', ') : node['@type'] ?? 'Daten'})`,
            value: node.description,
          })),
      ];
      for (const { label, value } of availabilitySources) {
        for (const platform of ['android', 'ios']) {
          assertPlatformAvailabilityIfMentioned(
            value,
            platform,
            confirmedStoreLinks[platform] !== null,
            label,
          );
        }
      }
      const schemaIds = schemaNodes
        .map((node) => node['@id'])
        .filter((id) => typeof id === 'string');
      assert.equal(new Set(schemaIds).size, schemaIds.length, `${sitemapPageUrl.pathname} enthält doppelte Schema-IDs.`);

      const topicPage = topicPagesByUrl.get(sitemapUrl);
      const legalPage = legalPagesByUrl.get(sitemapUrl);
      if (isHomePage || isCalendarAppPage) {
        const [application] = schemaNodesOfType(schemaNodes, 'SoftwareApplication');
        assert.ok(application, `${sitemapPageUrl.pathname} enthält keine SoftwareApplication-Angabe.`);
        assert.equal(
          application['@id'],
          `${SITE_ORIGIN}/#cupcal-app`,
          `${sitemapPageUrl.pathname} hat keine stabile CupCal-App-Schema-ID.`,
        );
        assert.equal(application.name, 'CupCal', `${sitemapPageUrl.pathname} hat einen falschen App-Namen.`);
        assert.equal(
          application.applicationCategory,
          'UtilitiesApplication',
          `${sitemapPageUrl.pathname} hat eine falsche App-Kategorie.`,
        );
        assert.deepEqual(
          application.operatingSystem,
          ['Android', 'iOS'],
          `${sitemapPageUrl.pathname} nennt nicht beide unterstützten Betriebssysteme.`,
        );
        assertSoftwareApplicationSchema(application, {
          pagePath: sitemapPageUrl.pathname,
          confirmedStoreLinks,
        });
        const expectedDescription = isHomePage ? homePageDescription : topicPage?.description;
        if (remoteUrl && !isHomePage) {
          assertPlatformAvailability(
            application.description ?? '',
            'android',
            confirmedStoreLinks.android !== null,
            `${sitemapPageUrl.pathname}: SoftwareApplication-Beschreibung`,
          );
          assertPlatformAvailability(
            application.description ?? '',
            'ios',
            confirmedStoreLinks.ios !== null,
            `${sitemapPageUrl.pathname}: SoftwareApplication-Beschreibung`,
          );
        } else {
          assert.equal(
            application.description,
            expectedDescription,
            `${sitemapPageUrl.pathname} hat eine vom Store-Status abweichende App-Beschreibung.`,
          );
        }
        for (const [platform, name] of [
          ['android', 'CupCal für Android'],
          ['ios', 'CupCal für iOS'],
        ]) {
          const offer = application.offers?.find((candidate) => candidate.name === name);
          const confirmedUrl = confirmedStoreLinks[platform];
          assert.ok(offer, `${sitemapPageUrl.pathname} enthält kein strukturiertes ${platform}-Angebot.`);
          assert.equal(
            offer.availability,
            confirmedUrl ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
            `${sitemapPageUrl.pathname} kennzeichnet ${platform} nicht gemäß der Store-Freigabe.`,
          );
          assert.equal(
            offer.url ?? null,
            confirmedUrl ? new URL(confirmedUrl).href : null,
            `${sitemapPageUrl.pathname} verlinkt ${platform} ohne bestätigte Store-URL oder lässt den bestätigten Link aus.`,
          );
        }
      }
      if (topicPage) {
        assert.equal(title, topicPage.title, `Seitentitel weicht von der SEO-Definition für ${sitemapPageUrl.pathname} ab.`);
        if (remoteUrl && isCalendarAppPage) {
          assertPlatformAvailability(
            description,
            'android',
            confirmedStoreLinks.android !== null,
            `${sitemapPageUrl.pathname}: Meta-Beschreibung`,
          );
          assertPlatformAvailability(
            description,
            'ios',
            confirmedStoreLinks.ios !== null,
            `${sitemapPageUrl.pathname}: Meta-Beschreibung`,
          );
        } else {
          assert.equal(description, topicPage.description, `Meta-Beschreibung weicht für ${sitemapPageUrl.pathname} ab.`);
        }
        assert.equal(headings[0], topicPage.h1, `H1 weicht von der SEO-Definition für ${sitemapPageUrl.pathname} ab.`);

        const [webPage] = schemaNodesOfType(schemaNodes, 'WebPage');
        const [breadcrumb] = schemaNodesOfType(schemaNodes, 'BreadcrumbList');
        assert.ok(webPage, `${sitemapPageUrl.pathname} enthält keine WebPage-Angabe.`);
        assert.equal(webPage.url, sitemapUrl, `${sitemapPageUrl.pathname} hat eine falsche WebPage-URL.`);
        assert.equal(webPage.name, title, `${sitemapPageUrl.pathname} hat einen abweichenden Schema-Titel.`);
        assert.equal(webPage.description, description, `${sitemapPageUrl.pathname} hat eine abweichende Schema-Beschreibung.`);
        assert.ok(breadcrumb, `${sitemapPageUrl.pathname} enthält keine Breadcrumb-Angabe.`);
        assert.deepEqual(
          breadcrumb.itemListElement?.map((item) => [item.position, item.name, item.item]),
          [
            [1, 'Startseite', `${sitemapOrigin}/`],
            [2, topicPage.eyebrow, sitemapUrl],
          ],
          `${sitemapPageUrl.pathname} hat eine ungültige Breadcrumb-Reihenfolge.`,
        );
      } else if (legalPage) {
        assert.equal(title, legalPage.title, `Seitentitel weicht für ${sitemapPageUrl.pathname} ab.`);
        assert.equal(headings[0], legalPage.h1, `H1 weicht für ${sitemapPageUrl.pathname} ab.`);
        const webPages = schemaNodesOfType(schemaNodes, 'WebPage');
        assert.equal(
          webPages.length,
          1,
          `${sitemapPageUrl.pathname} muss genau eine WebPage-Angabe enthalten.`,
        );
        const [webPage] = webPages;
        assert.equal(
          webPage.url,
          sitemapUrl,
          `${sitemapPageUrl.pathname} hat eine abweichende WebPage-URL.`,
        );
        assert.equal(
          webPage.name,
          title,
          `${sitemapPageUrl.pathname} hat einen abweichenden WebPage-Titel.`,
        );
        assert.equal(
          webPage.description,
          description,
          `${sitemapPageUrl.pathname} hat eine abweichende WebPage-Beschreibung.`,
        );
        const renderedText = extractRenderedText(html);
        if (legalPage.slug === 'datenschutz') {
          for (const requiredText of [
            'Andreas Frese',
            'Am Tonberg 4',
            'info@af-software.app',
            'Frankfurt, EU',
            '30 Tage',
            'sieben Tagen',
            'Google Fonts',
            'Deutschland',
            'Replit',
            '27. November 2026',
            'i.replit.com/script.js',
            'Autoscale-Bereitstellung',
            'Europe EU',
            'window.umami',
          ]) {
            assert.ok(
              renderedText.includes(requiredText),
              `Die Datenschutzerklärung enthält die bestätigte Angabe nicht: ${requiredText}`,
            );
          }
        } else {
          assert.ok(
            html.includes('id="deletion-email"') && html.includes('id="deletion-password"'),
            'Die Kontolöschseite enthält kein Browserformular zur Anmeldung.',
          );
          assert.match(renderedText, /Löschbestätigungslink anfordern/);
          assert.match(renderedText, /Bestätigungslink aus der E-Mail öffnest/i);
          assert.match(renderedText, /30 Minuten/);
          assert.ok(renderedText.includes('info@af-software.app'));
        }
      } else if (sitemapUrl === `${sitemapOrigin}/`) {
        const [organization] = schemaNodesOfType(schemaNodes, 'Organization');
        const [website] = schemaNodesOfType(schemaNodes, 'WebSite');
        assert.ok(organization, 'Die Startseite enthält keine Organization-Angabe.');
        assert.ok(website, 'Die Startseite enthält keine WebSite-Angabe.');
        assert.equal(organization.name, 'CupCal', 'Der Markenname der Organization muss CupCal sein.');
        assert.equal(organization.url, `${sitemapOrigin}/`, 'Die Organization muss auf die CupCal-Startseite verweisen.');
        assert.equal(
          organization.description,
          'Unabhängiges Community-Projekt für einen Kalender mit Cups, Ligen, Qualifikationen und Trainingsrunden.',
          'Die Organization-Beschreibung muss den bestätigten Projektumfang wiedergeben.',
        );
        assert.equal(website.name, 'CupCal', 'Der Google-Seitenname muss mit dem sichtbaren Markennamen übereinstimmen.');
        assert.equal(website.url, `${sitemapOrigin}/`, 'Die WebSite muss auf die CupCal-Startseite verweisen.');
        assert.equal(
          website.description,
          homePageDescription,
          'Die strukturierte WebSite-Beschreibung muss dem aktuellen Startseitentext entsprechen.',
        );
        assert.equal(website.publisher?.['@id'], organization['@id'], 'Die WebSite muss CupCal als Herausgeber referenzieren.');
        assert.equal(
          organization.logo,
          `${sitemapOrigin}/cupcal-app-icon.png`,
          'Das Organization-Logo muss auf das App-Symbol verweisen.',
        );
        const logoResponse = await fetchSeoResource(`${baseUrl}/cupcal-app-icon.png`);
        assert.equal(logoResponse.status, 200, 'Das strukturierte Organization-Logo muss erreichbar sein.');
        assertContentType(logoResponse, 'image/png', 'Das Organization-Logo');
        organizationLogoChecked = true;
      }

      console.log(`SEO geprüft: ${sitemapPageUrl.pathname} (HTTP 200)`);
    }

    for (const topicPage of seoTopicPages) {
      const targetUrl = new URL(topicPage.path, sitemapOrigin);
      for (const sourcePath of topicPage.internalLinkSourcePaths) {
        const sourceAnchors = pageAnchorsByPath.get(sourcePath) ?? [];
        const hasInternalLink = sourceAnchors.some(({ href }) => {
          if (!href) return false;
          try {
            const linkedUrl = new URL(href, new URL(sourcePath, sitemapOrigin));
            return linkedUrl.origin === targetUrl.origin
              && linkedUrl.pathname === targetUrl.pathname;
          } catch {
            return false;
          }
        });
        assert.ok(
          hasInternalLink,
          `Fehlender interner SEO-Link: ${sourcePath} -> ${topicPage.path}.`,
        );
      }
    }

    const knownWebsiteRoutes = [
      '/',
      ...seoTopicPages.map((page) => page.path),
      ...legalPages.map((page) => page.path),
      deletionConfirmationPage.path,
    ];
    const indexableSourcePaths = new Set(expectedSitemapUrls.map((url) => new URL(url).pathname));
    assertNoBrokenInternalLinks({
      siteOrigin: sitemapOrigin,
      knownRoutes: knownWebsiteRoutes,
      pages: [...pageAnchorsByPath]
        .filter(([sourcePath]) => indexableSourcePaths.has(sourcePath))
        .map(([sourcePath, anchors]) => ({
          sourcePath,
          hrefs: anchors.flatMap(({ href }) => href ? [href] : []),
        })),
    });
    console.log(
      `Interne Links auf ${indexableSourcePaths.size} indexierbaren Seiten gegen ${knownWebsiteRoutes.length} bekannte Website-Routen geprüft.`,
    );

    const confirmationPath = deletionConfirmationPage.path;
    const confirmationResponse = await fetchSeoResource(`${baseUrl}${confirmationPath}`);
    assert.equal(confirmationResponse.status, 200, 'Die Kontolösch-Bestätigungsroute muss öffentlich erreichbar sein.');
    assertContentType(confirmationResponse, 'text/html', confirmationPath);
    const confirmationHtml = await confirmationResponse.text();
    assert.equal(extractTitle(confirmationHtml), deletionConfirmationPage.title);
    assert.match(
      extractRobotsDirectives(confirmationHtml).join(' '),
      /\bnoindex\b/i,
      'Die tokenhaltige Bestätigungsseite muss von Suchmaschinen ausgeschlossen sein.',
    );
    assert.equal(
      extractHeadings(confirmationHtml)[0],
      deletionConfirmationPage.h1,
      'Die Bestätigungsroute muss ihre eigene H1 enthalten.',
    );
    assert.ok(
      !extractSitemapUrls(await (await fetchSeoResource(`${baseUrl}/sitemap.xml`)).text())
        .includes(`${SITE_ORIGIN}${confirmationPath}`),
      'Die tokenhaltige Bestätigungsroute darf nicht in der Sitemap stehen.',
    );
    console.log(`Löschbestätigungsroute geprüft: ${confirmationPath} (HTTP 200, noindex).`);
    assert.ok(organizationLogoChecked, 'Die Organization- und WebSite-Daten der Startseite wurden nicht geprüft.');
    assert.ok(homeReleaseStatusChecked, 'Die Veröffentlichungsangaben der Startseite wurden nicht geprüft.');
    assert.ok(
      calendarAppReleaseStatusChecked,
      'Die Veröffentlichungsangaben der Kalender-App-Themenseite wurden nicht geprüft.',
    );
    for (const [platform, testIds] of [
      ['android', ['link-google-play', 'link-topic-google-play']],
      ['ios', ['link-app-store', 'link-topic-app-store']],
    ]) {
      const confirmedUrl = confirmedStoreLinks[platform]
        ? new URL(confirmedStoreLinks[platform]).href
        : null;
      const pages = [
        ['Startseite', homepageAnchors, testIds[0]],
        ['Kalender-App-Themenseite', calendarAppAnchors, testIds[1]],
      ];
      for (const [pageLabel, anchors, testId] of pages) {
        const button = anchors.find((anchor) => anchor.testId === testId);
        if (confirmedUrl) {
          assert.ok(
            button,
            `${pageLabel} zeigt keinen Button für den bestätigten ${platform}-Store.`,
          );
          assert.equal(
            new URL(button.href, baseUrl).href,
            confirmedUrl,
            `${pageLabel} führt der ${platform}-Button nicht exakt zum bestätigten Listing.`,
          );
          assert.equal(
            new URL(button.href, baseUrl).protocol,
            'https:',
            `${pageLabel} verlinkt den ${platform}-Store nicht per HTTPS.`,
          );
        } else {
          assert.equal(
            button,
            undefined,
            `${pageLabel} zeigt einen ${platform}-Store-Button ohne bestätigte Listing-URL.`,
          );
        }
      }
    }
    for (const storeUrl of confirmedStoreDownloadUrls) {
      assert.ok(
        homepageAnchors.some((anchor) => anchor.href === storeUrl)
          || calendarAppAnchors.some((anchor) => anchor.href === storeUrl),
        `Keine der geprüften Seiten verlinkt die bestätigte Store-Seite: ${storeUrl}`,
      );
    }
    assertStoreLinksConfirmed(storeLinkTargets, {
      baseUrl,
      confirmedStoreLinks: Object.values(confirmedStoreLinks),
      structuredData: structuredDataTargets,
    });
    await assertHydratedStoreAvailability(sitemapUrls, baseUrl);

    const notFoundResponse = await fetchSeoResource(`${baseUrl}/__cupcal-seo-smoke-test-not-found__/`);
    assert.equal(notFoundResponse.status, 404, 'Eine unbekannte HTML-Route muss mit echtem HTTP 404 antworten.');
    assertContentType(notFoundResponse, 'text/html', 'Die 404-Seite');
    assert.ok((await notFoundResponse.text()).length > 0, 'Die 404-Seite darf nicht leer sein.');

    console.log(`Sitemap, robots.txt und echte 404 geprüft; ${sitemapUrls.length} URLs insgesamt.`);
    console.log(
      configuredBaseUrl
        ? `Live-SEO-Rauchtest bestanden: ${configuredBaseUrl}`
        : 'Lokaler Produktions-SEO-Rauchtest bestanden.',
    );
  } finally {
    await closeServer(server);
  }
}

runSmokeTest().catch((error) => {
  console.error(`SEO-Rauchtest fehlgeschlagen: ${error.message}`);
  process.exitCode = 1;
});
