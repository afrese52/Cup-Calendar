import assert from 'node:assert/strict';
import { after, afterEach, before, test } from 'node:test';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import react from '@vitejs/plugin-react';
import { chromium } from 'playwright';
import tailwindcss from '@tailwindcss/vite';
import { createServer } from 'vite';

const websiteRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let dom;
let root;
let vite;
let browserVite;
let browser;
let browserOrigin;
let App;
let trackedEvents;
let autoIntersect = true;
let activeObserver;
class TestIntersectionObserver {
  constructor(callback) {
    this.callback = callback;
    activeObserver = this;
  }

  observe(target) {
    if (autoIntersect) this.trigger(target);
  }

  trigger(target, { isIntersecting = true, intersectionRatio = 1 } = {}) {
    this.callback([{ isIntersecting, intersectionRatio, target }]);
  }

  unobserve() {}

  disconnect() {}
}
const availabilityCtas = [
  { testId: 'button-download-status', placement: 'header' },
  { testId: 'button-availability', placement: 'hero' },
  { testId: 'link-offline-info', placement: 'offline_band' },
];
const homeNavigationLinks = [
  { testId: 'link-home', href: '/', destination: 'home', placement: 'brand' },
  { testId: 'link-funktionen', href: '#funktionen', destination: 'features', placement: 'main_nav' },
  { testId: 'link-vorschau', href: '#vorschau', destination: 'preview', placement: 'main_nav' },
  {
    testId: 'link-turnierkalender-app',
    href: '/turnierkalender-app/',
    destination: 'turnierkalender-app',
    placement: 'main_nav',
  },
  {
    testId: 'link-verfuegbarkeit',
    href: '#verfuegbarkeit',
    destination: 'availability',
    placement: 'main_nav',
  },
];

before(async () => {
  dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'https://cupcal.test/',
  });

  Object.defineProperties(globalThis, {
    window: { configurable: true, value: dom.window },
    document: { configurable: true, value: dom.window.document },
    navigator: { configurable: true, value: dom.window.navigator },
    HTMLElement: { configurable: true, value: dom.window.HTMLElement },
    IntersectionObserver: { configurable: true, value: TestIntersectionObserver },
    IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
  });

  trackedEvents = [];
  dom.window.umami = {
    track: (...args) => trackedEvents.push(args),
  };

  vite = await createServer({
    configFile: false,
    appType: 'custom',
    root: websiteRoot,
    plugins: [react()],
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true },
    logLevel: 'error',
  });
  ({ default: App } = await vite.ssrLoadModule('/src/App.tsx'));

  browserVite = await createServer({
    configFile: false,
    appType: 'spa',
    root: websiteRoot,
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: {
        '@': path.resolve(websiteRoot, 'src'),
        '@assets': path.resolve(websiteRoot, '..', '..', 'attached_assets'),
      },
      dedupe: ['react', 'react-dom'],
    },
    server: {
      host: '127.0.0.1',
      port: 0,
      strictPort: false,
      allowedHosts: true,
    },
    logLevel: 'error',
  });
  await browserVite.listen();
  browserOrigin = browserVite.resolvedUrls.local[0];

  root = createRoot(dom.window.document.getElementById('root'));
  await act(async () => {
    root.render(createElement(App, { pathname: '/' }));
  });
});

async function renderApp(pathname, clearEvents = true) {
  if (clearEvents) trackedEvents.length = 0;
  await act(async () => {
    root.render(createElement(App, { pathname }));
  });
}

async function reloadApp(pathname) {
  await act(async () => {
    root.unmount();
  });
  root = createRoot(dom.window.document.getElementById('root'));
  await act(async () => {
    root.render(createElement(App, { pathname }));
  });
}

async function click(testId) {
  const element = dom.window.document.querySelector(`[data-testid="${testId}"]`);
  assert.ok(element, `Element mit data-testid="${testId}" muss vorhanden sein`);
  await act(async () => element.click());
}

async function viewAvailabilitySection() {
  const section = dom.window.document.querySelector('[data-analytics-section="availability"]');
  assert.ok(section, 'Der Verfügbarkeitsbereich muss vorhanden sein');
  await act(async () => activeObserver.trigger(section));
}

afterEach(() => {
  autoIntersect = true;
});

after(async () => {
  if (root) {
    await act(async () => root.unmount());
  }
  await browser?.close();
  await browserVite?.close();
  await vite?.close();
  dom?.window.close();
});

for (const { testId, placement } of availabilityCtas) {
  test(`Status-CTA in ${placement} meldet das richtige Analytics-Ereignis`, async () => {
    trackedEvents.length = 0;
    dom.window.sessionStorage.clear();
    const cta = dom.window.document.querySelector(`[data-testid="${testId}"]`);

    assert.ok(cta, `CTA mit data-testid="${testId}" muss auf der Startseite vorhanden sein`);
    await act(async () => cta.click());

    assert.deepEqual(trackedEvents, [
      ['availability_cta_click', { placement, destination: 'availability_status' }],
    ]);
  });
}

test('Status-CTA bleibt bei blockiertem Sitzungsspeicher klickbar und wird gemessen', async () => {
  await renderApp('/');
  const cta = dom.window.document.querySelector('[data-testid="button-download-status"]');
  const originalSetItem = Object.getOwnPropertyDescriptor(dom.window.Storage.prototype, 'setItem');
  const uncaughtErrors = [];
  let clickReachedDocument = false;
  let navigationWasPreventedBeforeTestCleanup;
  const onWindowError = (event) => {
    uncaughtErrors.push(event.error ?? event.message);
    event.preventDefault();
  };

  assert.ok(cta, 'Der Status-CTA muss auf der Startseite vorhanden sein');
  dom.window.sessionStorage.clear();
  trackedEvents.length = 0;
  dom.window.addEventListener('error', onWindowError);
  dom.window.document.addEventListener('click', (event) => {
    if (event.target !== cta) return;
    clickReachedDocument = true;
    navigationWasPreventedBeforeTestCleanup = event.defaultPrevented;
    event.preventDefault();
  }, { once: true });
  Object.defineProperty(dom.window.Storage.prototype, 'setItem', {
    configurable: true,
    value() {
      throw new Error('Sitzungsspeicher ist blockiert');
    },
  });

  try {
    await assert.doesNotReject(
      async () => act(async () => cta.click()),
      'Der Status-CTA darf trotz blockiertem Sitzungsspeicher keinen Fehler auslösen',
    );
  } finally {
    Object.defineProperty(dom.window.Storage.prototype, 'setItem', originalSetItem);
    dom.window.removeEventListener('error', onWindowError);
  }

  assert.equal(clickReachedDocument, true, 'Der CTA-Klick muss den normalen Browserablauf erreichen');
  assert.equal(
    navigationWasPreventedBeforeTestCleanup,
    false,
    'Analytics darf die normale Navigation nicht abbrechen',
  );
  assert.deepEqual(trackedEvents, [
    ['availability_cta_click', { placement: 'header', destination: 'availability_status' }],
  ]);
  assert.deepEqual(uncaughtErrors, [], 'Der Speicherfehler darf keinen ungefangenen Browserfehler erzeugen');
});

test('Brand-Link und Hauptnavigation melden Ereignis, Ziel und Platzierung', async () => {
  await renderApp('/');

  for (const { testId, href, destination, placement } of homeNavigationLinks) {
    const link = dom.window.document.querySelector(`[data-testid="${testId}"]`);
    assert.ok(link, `${testId} muss auf der Startseite vorhanden sein`);
    assert.equal(link.getAttribute('href'), href, `${testId} muss zum erwarteten Ziel führen`);

    trackedEvents.length = 0;
    link.addEventListener('click', (event) => event.preventDefault(), { once: true });
    await act(async () => link.click());

    assert.deepEqual(
      trackedEvents,
      [['site_navigation_click', { destination, placement }]],
      `${testId} muss genau das erwartete Navigationsevent senden`,
    );
  }
});

test('Trackerfehler unterbricht Brand- und Themenlinks nicht', async () => {
  const { seoTopicPages } = await vite.ssrLoadModule('/src/content/seo-pages.ts');
  await renderApp('/');

  const links = [
    { testId: 'link-home', href: '/' },
    { testId: `link-topic-${seoTopicPages[0].slug}`, href: seoTopicPages[0].path },
  ];
  const originalUmami = dom.window.umami;
  const uncaughtErrors = [];
  let trackerCalls = 0;
  const onWindowError = (event) => {
    uncaughtErrors.push(event.error ?? event.message);
    event.preventDefault();
  };
  dom.window.addEventListener('error', onWindowError);
  dom.window.umami = {
    track() {
      trackerCalls += 1;
      throw new Error('Analytics ist nicht erreichbar');
    },
  };

  try {
    for (const { testId, href } of links) {
      const link = dom.window.document.querySelector(`[data-testid="${testId}"]`);
      assert.ok(link, `${testId} muss vorhanden sein`);
      assert.equal(link.getAttribute('href'), href);

      let clickReachedDocument = false;
      let navigationWasPreventedBeforeTestCleanup;
      dom.window.document.addEventListener('click', (event) => {
        if (event.target !== link) return;
        clickReachedDocument = true;
        navigationWasPreventedBeforeTestCleanup = event.defaultPrevented;
        event.preventDefault();
      }, { once: true });

      await assert.doesNotReject(
        async () => act(async () => link.click()),
        `${testId} muss trotz Trackerfehler klickbar bleiben`,
      );
      assert.equal(clickReachedDocument, true, `${testId} muss den normalen Klickablauf erreichen`);
      assert.equal(
        navigationWasPreventedBeforeTestCleanup,
        false,
        `Der Tracker darf die Navigation von ${testId} nicht abbrechen`,
      );
    }
  } finally {
    dom.window.umami = originalUmami;
    dom.window.removeEventListener('error', onWindowError);
  }

  assert.equal(trackerCalls, links.length, 'Jeder Linkklick muss den fehlerhaften Tracker einmal aufrufen');
  assert.deepEqual(uncaughtErrors, [], 'Trackerfehler dürfen keine ungefangenen Browserfehler erzeugen');
});

test('Store-Öffnungen melden Plattform und Platzierung getrennt vom Statusklick', async () => {
  const { trackStoreOpenClick } = await vite.ssrLoadModule('/src/lib/analytics.ts');

  for (const [platform, placement] of [
    ['android', 'header'],
    ['ios', 'calendar_app_topic'],
  ]) {
    trackedEvents.length = 0;
    trackStoreOpenClick(platform, placement);

    assert.deepEqual(trackedEvents, [
      ['availability_cta_click', { placement, destination: 'store', platform }],
      ['store_open_click', { platform, placement }],
    ]);
  }
});

test('Bestätigte Store-Links nennen Plattform, Store und neuen Tab verständlich', async () => {
  const { confirmedStoreLinks, seoTopicPages } = await vite.ssrLoadModule('/src/content/seo-pages.ts');
  const originalLinks = { ...confirmedStoreLinks };
  const androidUrl = 'https://play.google.com/store/apps/details?id=de.cup.calendar';
  const iosUrl = 'https://apps.apple.com/app/cupcal/id1234567890';

  try {
    confirmedStoreLinks.android = androidUrl;
    confirmedStoreLinks.ios = null;
    await renderApp('/');

    for (const testId of ['button-download-status', 'button-availability', 'link-google-play']) {
      const link = dom.window.document.querySelector(`[data-testid="${testId}"]`);
      assert.ok(link, `${testId} muss bei bestätigtem Android-Link vorhanden sein`);
      assert.equal(link.getAttribute('href'), androidUrl);
      assert.equal(link.getAttribute('target'), '_blank');
      assert.equal(link.getAttribute('rel'), 'noopener noreferrer');
      assert.match(
        link.getAttribute('aria-label') ?? '',
        /Android.*Google Play.*öffnet in neuem Tab/,
        `${testId} muss Android, Google Play und den neuen Tab ansagen`,
      );
    }

    await renderApp(seoTopicPages.find((page) => page.slug === 'turnierkalender-app').path);
    const topicAndroidLink = dom.window.document.querySelector('[data-testid="link-topic-google-play"]');
    assert.ok(topicAndroidLink, 'Die Kalender-App-Themenseite muss den bestätigten Android-Link zeigen');
    assert.equal(topicAndroidLink.getAttribute('href'), androidUrl);
    assert.equal(topicAndroidLink.getAttribute('target'), '_blank');
    assert.equal(topicAndroidLink.getAttribute('rel'), 'noopener noreferrer');
    assert.match(topicAndroidLink.getAttribute('aria-label') ?? '', /Android.*Google Play.*öffnet in neuem Tab/);
    assert.equal(
      dom.window.document.querySelector('[data-testid="link-topic-app-store"]'),
      null,
      'Ohne bestätigten iOS-Link darf es keinen App-Store-Downloadlink geben',
    );

    confirmedStoreLinks.ios = iosUrl;
    await renderApp(seoTopicPages.find((page) => page.slug === 'turnierkalender-app').path);
    const topicIosLink = dom.window.document.querySelector('[data-testid="link-topic-app-store"]');
    assert.ok(topicIosLink, 'Ein bestätigter iOS-Link muss auf der Themenseite erscheinen');
    assert.match(topicIosLink.getAttribute('aria-label') ?? '', /iOS.*Apple App Store.*öffnet in neuem Tab/);
  } finally {
    confirmedStoreLinks.android = originalLinks.android;
    confirmedStoreLinks.ios = originalLinks.ios;
    await renderApp('/');
  }
});

test('Nicht bestätigtes iOS erscheint als Verfügbarkeitsstatus, nicht als Download', async () => {
  const { confirmedStoreLinks, seoTopicPages } = await vite.ssrLoadModule('/src/content/seo-pages.ts');
  const originalLinks = { ...confirmedStoreLinks };

  try {
    confirmedStoreLinks.android = null;
    confirmedStoreLinks.ios = null;
    await renderApp('/');

    const iosStatus = dom.window.document.querySelector('[data-testid="status-ios"]');
    assert.ok(iosStatus, 'Der iOS-Verfügbarkeitsstatus muss auf der Startseite vorhanden sein');
    assert.match(iosStatus.textContent, /iOS · noch nicht verfügbar/);
    assert.equal(iosStatus.querySelector('a'), null, 'Nicht verfügbares iOS darf keinen Downloadlink zeigen');
    assert.doesNotMatch(iosStatus.textContent, /Download|laden/i);
    assert.equal(
      dom.window.document.querySelector('[data-testid="link-app-store"]'),
      null,
      'Ohne bestätigten iOS-Link darf es auf der Startseite keinen App-Store-Link geben',
    );

    const calendarPage = seoTopicPages.find((page) => page.slug === 'turnierkalender-app');
    await renderApp(calendarPage.path);
    assert.equal(
      dom.window.document.querySelector('.topic-store-ctas'),
      null,
      'Ohne bestätigte Store-Links darf die Themenseite keine Download-Schaltflächen anzeigen',
    );
  } finally {
    confirmedStoreLinks.android = originalLinks.android;
    confirmedStoreLinks.ios = originalLinks.ios;
    await renderApp('/');
  }
});

test('Wiederholte Bereichsansichten zählen nur einmal und bleiben ohne CTA-Zuordnung', async () => {
  autoIntersect = false;
  dom.window.sessionStorage.clear();
  await renderApp('/vor-dem-klick/');

  await viewAvailabilitySection();
  await viewAvailabilitySection();
  await click('button-download-status');
  await renderApp('/nach-dem-klick/', false);
  await viewAvailabilitySection();

  assert.deepEqual(
    trackedEvents.filter(([name]) => name === 'content_section_view'),
    [
      ['content_section_view', { section: 'availability', page: '/vor-dem-klick/' }],
      ['content_section_view', { section: 'availability', page: '/nach-dem-klick/', cta_placement: 'header' }],
    ],
  );

  autoIntersect = true;
});

test('CTA-Platzierung bleibt nach einem Neuladen im selben Tab zugeordnet', async () => {
  autoIntersect = false;
  dom.window.sessionStorage.clear();
  await renderApp('/');

  await click('button-availability');
  assert.equal(
    dom.window.sessionStorage.getItem('cupcal:availability-cta-placement'),
    'hero',
    'Der CTA-Klick muss seine Platzierung in der Browser-Sitzung speichern',
  );

  trackedEvents.length = 0;
  await reloadApp('/');
  await viewAvailabilitySection();

  assert.deepEqual(
    trackedEvents.filter(([name]) => name === 'content_section_view'),
    [
      ['content_section_view', { section: 'availability', page: '/', cta_placement: 'hero' }],
    ],
    'Die neu erstellte App muss die CTA-Platzierung aus derselben Browser-Sitzung lesen',
  );

  autoIntersect = true;
});

test('Neuladen ohne vorherigen CTA lässt die Verfügbarkeitsansicht unverknüpft', async () => {
  autoIntersect = false;
  dom.window.sessionStorage.clear();
  await renderApp('/');
  trackedEvents.length = 0;

  await reloadApp('/');
  await viewAvailabilitySection();

  assert.deepEqual(
    trackedEvents.filter(([name]) => name === 'content_section_view'),
    [
      ['content_section_view', { section: 'availability', page: '/' }],
    ],
    'Ohne gespeicherten CTA darf das Ansichtsereignis keine CTA-Platzierung enthalten',
  );

  autoIntersect = true;
});

test('Nicht sichtbare und weniger als halb sichtbare Bereiche werden nicht gezählt', async () => {
  autoIntersect = false;
  await renderApp('/');

  const notIntersectingSection = dom.window.document.querySelector(
    '[data-analytics-section="features"]',
  );
  const belowThresholdSection = dom.window.document.querySelector(
    '[data-analytics-section="faq"]',
  );
  assert.ok(notIntersectingSection, 'Der Funktionsbereich muss vorhanden sein');
  assert.ok(belowThresholdSection, 'Der FAQ-Bereich muss vorhanden sein');

  await act(async () => {
    activeObserver.trigger(notIntersectingSection, {
      isIntersecting: false,
      intersectionRatio: 0,
    });
    activeObserver.trigger(belowThresholdSection, {
      isIntersecting: true,
      intersectionRatio: 0.49,
    });
  });

  assert.deepEqual(
    trackedEvents.filter(([name]) => name === 'content_section_view'),
    [],
    'Unsichtbare Bereiche und Werte unter dem 50-Prozent-Schwellenwert dürfen keine Ansichten erzeugen',
  );
  autoIntersect = true;
});

test('Bei mehreren Statusklicks wird die zuletzt angeklickte Platzierung zugeordnet', async () => {
  autoIntersect = false;
  dom.window.sessionStorage.clear();
  await renderApp('/mehrere-klicks/');

  await click('button-availability');
  await click('link-offline-info');
  await viewAvailabilitySection();

  assert.deepEqual(
    trackedEvents.filter(([name]) => name === 'content_section_view'),
    [
      ['content_section_view', { section: 'availability', page: '/mehrere-klicks/', cta_placement: 'offline_band' }],
    ],
  );

  autoIntersect = true;
});

test('Inhaltsereignisse aller CupCal-Themenseiten enthalten Seite und Bereich', async () => {
  const { seoTopicPages } = await vite.ssrLoadModule('/src/content/seo-pages.ts');
  assert.ok(seoTopicPages.length > 0, 'Mindestens eine CupCal-Themenseite muss geprüft werden');

  for (const page of seoTopicPages) {
    await renderApp(page.path);

    const contentEvents = trackedEvents.filter(([name]) => name === 'content_section_view');
    assert.deepEqual(
      contentEvents,
      [
        ['content_section_view', { section: 'topic_article', page: page.path }],
        ['content_section_view', { section: 'related_topics', page: page.path }],
      ],
      `Jeder Inhaltsbereich auf ${page.path} muss mit page und section gesendet werden`,
    );
  }
});

test('Startseite verlinkt alle Themenseiten und erfasst Ziel sowie Platzierung', async () => {
  const { seoTopicPages } = await vite.ssrLoadModule('/src/content/seo-pages.ts');
  await renderApp('/');
  const accessibleNames = [];
  const topicDirectory = dom.window.document.querySelector('.topic-directory');
  const topicFooter = dom.window.document.querySelector('.topic-footer-links');

  assert.ok(topicDirectory, 'Der Themenbereich der Startseite muss vorhanden sein');
  assert.ok(topicFooter, 'Die Themenlinks im Footer müssen vorhanden sein');
  assert.equal(topicFooter.getAttribute('aria-label'), 'Weitere CupCal-Themen');

  for (const page of seoTopicPages) {
    const directoryLink = dom.window.document.querySelector(`[data-testid="link-topic-${page.slug}"]`);
    assert.ok(directoryLink, `Themenseite ${page.slug} muss im Themenbereich der Startseite verlinkt sein`);
    assert.equal(directoryLink.getAttribute('href'), page.path);
    assert.equal(directoryLink.tagName, 'A', `Themenseite ${page.slug} muss ein echter Link sein`);
    assert.equal(directoryLink.tabIndex, 0, `Themenseite ${page.slug} muss per Tastatur erreichbar sein`);
    assert.ok(directoryLink.textContent.trim(), `Themenseite ${page.slug} braucht sichtbaren Linktext`);
    const expectedCardName = `${page.eyebrow}: ${page.h1}`;
    assert.equal(
      directoryLink.getAttribute('aria-label'),
      expectedCardName,
      `Der Kartenname für ${page.slug} muss Bezeichnung und vollständige Überschrift enthalten`,
    );
    assert.ok(
      directoryLink.textContent.includes(page.h1),
      `Die vollständige Überschrift für ${page.slug} muss auch sichtbar bleiben`,
    );
    accessibleNames.push(expectedCardName);

    trackedEvents.length = 0;
    directoryLink.addEventListener('click', (event) => event.preventDefault(), { once: true });
    await act(async () => directoryLink.click());
    assert.deepEqual(trackedEvents, [
      ['site_navigation_click', { destination: page.slug, placement: 'home_topic_directory' }],
    ]);

    const footerLink = dom.window.document.querySelector(`[data-testid="link-footer-${page.slug}"]`);
    assert.ok(footerLink, `Themenseite ${page.slug} muss auch im Footer verlinkt sein`);
    assert.equal(footerLink.getAttribute('href'), page.path);
    assert.equal(footerLink.tagName, 'A', `Footerlink ${page.slug} muss ein echter Link sein`);
    assert.equal(footerLink.tabIndex, 0, `Footerlink ${page.slug} muss per Tastatur erreichbar sein`);
    assert.equal(
      footerLink.textContent.trim(),
      page.eyebrow,
      `Footerlink ${page.slug} muss einen vollständigen, verständlichen Namen haben`,
    );
    accessibleNames.push(footerLink.textContent.trim());

    trackedEvents.length = 0;
    footerLink.addEventListener('click', (event) => event.preventDefault(), { once: true });
    await act(async () => footerLink.click());
    assert.deepEqual(trackedEvents, [
      ['site_navigation_click', { destination: page.slug, placement: 'footer' }],
    ]);
  }

  assert.deepEqual(
    [...topicDirectory.querySelectorAll('a')].map((link) => link.getAttribute('href')),
    seoTopicPages.map((page) => page.path),
    'Die Startseiten-Themenlinks müssen in der Reihenfolge der Themenziele stehen',
  );
  assert.deepEqual(
    [...topicFooter.querySelectorAll('a')].map((link) => link.getAttribute('href')),
    seoTopicPages.map((page) => page.path),
    'Die Footer-Themenlinks müssen in derselben verständlichen Reihenfolge stehen',
  );
  assert.ok(accessibleNames.every((name) => name.length > 0), 'Kein Themenlink darf einen leeren Namen haben');
  assert.equal(
    new Set(accessibleNames).size,
    accessibleNames.length,
    'Alle Themenlinks auf Startseite und im Footer müssen unterscheidbare Namen haben',
  );
  dom.window.sessionStorage.clear();
});

test('Themenseitenbesuche ordnen den tatsächlichen Einstieg der Startseite zu', async () => {
  const { seoTopicPages } = await vite.ssrLoadModule('/src/content/seo-pages.ts');

  for (const page of seoTopicPages) {
    for (const placement of ['home_topic_directory', 'footer']) {
      dom.window.sessionStorage.clear();
      trackedEvents.length = 0;
      await renderApp('/');

      const homepageLink = placement === 'footer'
        ? `[data-testid="link-footer-${page.slug}"]`
        : `[data-testid="link-topic-${page.slug}"]`;
      const link = dom.window.document.querySelector(homepageLink);
      assert.ok(link, `Einstieg ${placement} für ${page.slug} muss vorhanden sein`);
      link.addEventListener('click', (event) => event.preventDefault(), { once: true });
      await act(async () => link.click());
      await renderApp(page.path, false);

      assert.deepEqual(
        trackedEvents.filter(([name]) => name === 'topic_page_entry'),
        [['topic_page_entry', { destination: page.slug, placement }]],
        `Der Besuch auf ${page.path} muss dem Einstieg ${placement} zugeordnet werden`,
      );
      assert.equal(dom.window.sessionStorage.length, 0, 'Die verbrauchte Zuordnung darf nicht erneut zählen');
    }
  }
});

test('Abgelaufene Einstiegszuordnungen werden nicht als Besuch gezählt', async () => {
  const { seoTopicPages } = await vite.ssrLoadModule('/src/content/seo-pages.ts');
  const page = seoTopicPages[0];

  dom.window.sessionStorage.clear();
  dom.window.sessionStorage.setItem(
    'cupcal:topic-entry-attribution',
    JSON.stringify({
      destination: page.slug,
      placement: 'footer',
      clickedAt: Date.now() - 5 * 60 * 1000 - 1,
    }),
  );
  trackedEvents.length = 0;

  await renderApp(page.path);

  assert.equal(trackedEvents.some(([name]) => name === 'topic_page_entry'), false);
  assert.equal(dom.window.sessionStorage.length, 0, 'Die abgelaufene Zuordnung muss verworfen werden');
});

test('Einstiegszuordnungen mit Zeitstempel aus der Zukunft werden verworfen', async () => {
  const { seoTopicPages } = await vite.ssrLoadModule('/src/content/seo-pages.ts');
  const page = seoTopicPages[0];

  dom.window.sessionStorage.clear();
  dom.window.sessionStorage.setItem(
    'cupcal:topic-entry-attribution',
    JSON.stringify({
      destination: page.slug,
      placement: 'footer',
      clickedAt: Date.now() + 60 * 1000,
    }),
  );
  trackedEvents.length = 0;

  await reloadApp(page.path);

  assert.equal(trackedEvents.some(([name]) => name === 'topic_page_entry'), false);
  assert.equal(dom.window.sessionStorage.length, 0, 'Die ungültige Zuordnung muss verworfen werden');
});

test('Beschädigte und unvollständige Einstiegsdaten beeinträchtigen keine Themenseite', async () => {
  const { seoTopicPages } = await vite.ssrLoadModule('/src/content/seo-pages.ts');
  const page = seoTopicPages[0];
  const invalidAttributions = [
    '{ungültiges JSON',
    JSON.stringify({ destination: page.slug, clickedAt: Date.now() }),
    JSON.stringify({ destination: page.slug, placement: '  ', clickedAt: Date.now() }),
  ];

  for (const attribution of invalidAttributions) {
    dom.window.sessionStorage.clear();
    dom.window.sessionStorage.setItem('cupcal:topic-entry-attribution', attribution);
    trackedEvents.length = 0;

    await reloadApp(page.path);

    assert.equal(
      trackedEvents.some(([name]) => name === 'topic_page_entry'),
      false,
      'Beschädigte Einstiegsdaten dürfen keinen Themenseitenbesuch zuordnen',
    );
    assert.deepEqual(
      trackedEvents.filter(([name]) => name === 'content_section_view'),
      [
        ['content_section_view', { section: 'topic_article', page: page.path }],
        ['content_section_view', { section: 'related_topics', page: page.path }],
      ],
      'Die normale Erfassung sichtbarer Seitenbereiche muss aktiv bleiben',
    );
    assert.equal(dom.window.sessionStorage.length, 0, 'Ungültige Einstiegsdaten müssen verworfen werden');
  }
});

test('Blockierter Sitzungsspeicher erhält Navigation und Klickmessung', async () => {
  const { seoTopicPages } = await vite.ssrLoadModule('/src/content/seo-pages.ts');
  const page = seoTopicPages[0];
  await renderApp('/');
  const linkSelector = `[data-testid="link-topic-${page.slug}"]`;
  const link = dom.window.document.querySelector(linkSelector);
  const originalSetItem = Object.getOwnPropertyDescriptor(dom.window.Storage.prototype, 'setItem');
  let navigationWasPreventedByAnalytics;

  assert.ok(link, `Der Link zu ${page.path} muss auf der Startseite vorhanden sein`);
  dom.window.sessionStorage.clear();
  trackedEvents.length = 0;
  dom.window.document.addEventListener('click', (event) => {
    navigationWasPreventedByAnalytics = event.defaultPrevented;
    event.preventDefault();
  }, { once: true });
  Object.defineProperty(dom.window.Storage.prototype, 'setItem', {
    configurable: true,
    value() {
      throw new Error('Sitzungsspeicher ist blockiert');
    },
  });

  try {
    await act(async () => link.click());
  } finally {
    Object.defineProperty(dom.window.Storage.prototype, 'setItem', originalSetItem);
  }

  assert.equal(
    navigationWasPreventedByAnalytics,
    false,
    'Der Analytics-Fehler darf die Navigation nicht abbrechen',
  );
  assert.equal(link.getAttribute('href'), page.path);
  assert.deepEqual(trackedEvents, [
    ['site_navigation_click', { destination: page.slug, placement: 'home_topic_directory' }],
  ]);
});

test('Blockierter Sitzungsspeicher beim Seitenaufruf unterbricht die Seitenerfassung nicht', async () => {
  const { seoTopicPages } = await vite.ssrLoadModule('/src/content/seo-pages.ts');
  const page = seoTopicPages[0];
  const originalGetItem = Object.getOwnPropertyDescriptor(dom.window.Storage.prototype, 'getItem');

  await renderApp('/');
  dom.window.sessionStorage.clear();
  trackedEvents.length = 0;
  Object.defineProperty(dom.window.Storage.prototype, 'getItem', {
    configurable: true,
    value() {
      throw new Error('Sitzungsspeicher ist blockiert');
    },
  });

  try {
    await renderApp(page.path);
  } finally {
    Object.defineProperty(dom.window.Storage.prototype, 'getItem', originalGetItem);
  }

  assert.equal(trackedEvents.some(([name]) => name === 'topic_page_entry'), false);
  assert.deepEqual(
    trackedEvents.filter(([name]) => name === 'content_section_view'),
    [
      ['content_section_view', { section: 'topic_article', page: page.path }],
      ['content_section_view', { section: 'related_topics', page: page.path }],
    ],
    'Die normalen Seitenereignisse müssen trotz Speicherfehler erfasst werden',
  );
});

test('Themenseitenbesuche ordnen Navigation und verwandte Artikel dem Ziel zu', async () => {
  const { seoTopicPages } = await vite.ssrLoadModule('/src/content/seo-pages.ts');
  assert.ok(seoTopicPages.length > 1, 'Mindestens zwei Themenseiten müssen vorhanden sein');

  for (const sourcePage of seoTopicPages) {
    for (const destinationPage of seoTopicPages) {
      const linkCases = [
        { testId: `link-topic-nav-${destinationPage.slug}`, placement: 'topic_nav' },
      ];
      if (destinationPage.slug !== sourcePage.slug) {
        linkCases.push({ testId: `link-related-${destinationPage.slug}`, placement: 'related_topic' });
      }

      for (const { testId, placement } of linkCases) {
        dom.window.sessionStorage.clear();
        trackedEvents.length = 0;
        await renderApp(sourcePage.path);

        const link = dom.window.document.querySelector(`[data-testid="${testId}"]`);
        assert.ok(link, `Der Einstieg ${placement} muss auf ${sourcePage.path} vorhanden sein`);
        link.addEventListener('click', (event) => event.preventDefault(), { once: true });
        await act(async () => link.click());

        const storedAttribution = JSON.parse(
          dom.window.sessionStorage.getItem('cupcal:topic-entry-attribution'),
        );
        assert.deepEqual(
          {
            destination: storedAttribution?.destination,
            placement: storedAttribution?.placement,
          },
          { destination: destinationPage.slug, placement },
          `Der Klick auf ${testId} muss Ziel und Platzierung für den nächsten Aufruf speichern`,
        );
        assert.equal(typeof storedAttribution?.clickedAt, 'number');
        if (sourcePage.slug === destinationPage.slug) {
          await reloadApp(destinationPage.path);
        } else {
          await renderApp(destinationPage.path, false);
        }

        assert.deepEqual(
          trackedEvents.filter(([name]) => name === 'topic_page_entry'),
          [['topic_page_entry', { destination: destinationPage.slug, placement }]],
          `Der Besuch auf ${destinationPage.path} muss dem Einstieg ${placement} zugeordnet werden`,
        );
        assert.equal(dom.window.sessionStorage.length, 0, 'Die Einstiegszuordnung darf nur einmal zählen');
        if (sourcePage.slug === destinationPage.slug) {
          await reloadApp(destinationPage.path);
          assert.equal(
            trackedEvents.filter(([name]) => name === 'topic_page_entry').length,
            1,
            'Ein weiterer Aufruf derselben Themenseite darf keinen zweiten Einstieg erzeugen',
          );
        }
      }
    }
  }
});

test('Echte Dokumentnavigation ordnet Themen-Navigation und verwandte Artikel korrekt zu', async () => {
  const { seoTopicPages } = await vite.ssrLoadModule('/src/content/seo-pages.ts');
  assert.ok(seoTopicPages.length > 1, 'Mindestens zwei Themenseiten müssen vorhanden sein');

  browser = await chromium.launch({
    headless: true,
    ...(existsSync('/repl/tools/bin/chromium')
      ? { executablePath: '/repl/tools/bin/chromium' }
      : {}),
  });
  const context = await browser.newContext();
  const page = await context.newPage();
  const browserErrors = [];
  page.on('console', (message) => {
    if (message.type() === 'error') browserErrors.push(message.text());
  });
  page.on('pageerror', (error) => browserErrors.push(error.message));
  await page.addInitScript(() => {
    window.__cupcalDocumentToken = `${Date.now()}-${Math.random()}`;
    window.umami = {
      track(name, data) {
        const key = 'cupcal:test-analytics-events';
        const events = JSON.parse(localStorage.getItem(key) ?? '[]');
        events.push([name, data]);
        localStorage.setItem(key, JSON.stringify(events));
      },
    };
  });

  try {
    for (const sourcePage of seoTopicPages) {
      for (const destinationPage of seoTopicPages) {
        const linkCases = [
          { testId: `link-topic-nav-${destinationPage.slug}`, placement: 'topic_nav' },
        ];
        if (destinationPage.slug !== sourcePage.slug) {
          linkCases.push({ testId: `link-related-${destinationPage.slug}`, placement: 'related_topic' });
        }

        for (const { testId, placement } of linkCases) {
          const sourceResponse = await page.goto(
            new URL(sourcePage.path, browserOrigin).href,
            { waitUntil: 'domcontentloaded' },
          );
          await page.evaluate(() => localStorage.removeItem('cupcal:test-analytics-events'));

          const link = page.locator(`[data-testid="${testId}"]`);
          try {
            await link.waitFor({ state: 'visible', timeout: 10000 });
          } catch (error) {
            throw new Error(
              `Link ${testId} fehlt auf ${page.url()} (HTTP ${sourceResponse?.status()}); `
                + `Seite: ${await page.content()}; Browserfehler: ${browserErrors.join(' | ')}`,
              { cause: error },
            );
          }
          assert.equal(await link.getAttribute('href'), destinationPage.path);

          const sourceDocumentToken = await page.evaluate(() => window.__cupcalDocumentToken);
          if (sourcePage.slug === destinationPage.slug) {
            await Promise.all([
              page.waitForNavigation({ waitUntil: 'domcontentloaded' }),
              link.click(),
            ]);
          } else {
            await Promise.all([
              page.waitForURL(new URL(destinationPage.path, browserOrigin).href),
              link.click(),
            ]);
          }

          const destinationDocumentToken = await page.evaluate(() => window.__cupcalDocumentToken);
          assert.notEqual(
            destinationDocumentToken,
            sourceDocumentToken,
            'Der Link muss ein neues Dokument laden und darf keine Routen-Simulation sein',
          );
          assert.equal(
            await page.evaluate(() => performance.getEntriesByType('navigation')[0]?.type),
            'navigate',
            'Der Zieleintrag muss aus einer vollständigen Dokumentnavigation stammen',
          );

          const events = await page.evaluate(
            () => JSON.parse(localStorage.getItem('cupcal:test-analytics-events') ?? '[]'),
          );
          assert.deepEqual(
            events.filter(([name]) => name === 'site_navigation_click'),
            [['site_navigation_click', { destination: destinationPage.slug, placement }]],
            `Der Klick auf ${testId} muss Ziel und Platzierung korrekt melden`,
          );
          assert.deepEqual(
            events.filter(([name]) => name === 'topic_page_entry'),
            [['topic_page_entry', { destination: destinationPage.slug, placement }]],
            `Der echte Seitenwechsel zu ${destinationPage.path} muss ${placement} zuordnen`,
          );
        }
      }
    }
  } finally {
    await context.close();
  }
});

test('Direkte und nicht passende Themenseitenbesuche erhalten keine Einstiegszuordnung', async () => {
  const { seoTopicPages } = await vite.ssrLoadModule('/src/content/seo-pages.ts');
  assert.ok(seoTopicPages.length > 1, 'Mindestens zwei Themenseiten müssen vorhanden sein');

  dom.window.sessionStorage.clear();
  trackedEvents.length = 0;
  await renderApp(seoTopicPages[0].path);
  assert.equal(trackedEvents.some(([name]) => name === 'topic_page_entry'), false);

  dom.window.sessionStorage.setItem(
    'cupcal:topic-entry-attribution',
    JSON.stringify({
      destination: seoTopicPages[0].slug,
      placement: 'footer',
      clickedAt: Date.now(),
    }),
  );
  trackedEvents.length = 0;
  await renderApp(seoTopicPages[1].path);
  assert.equal(trackedEvents.some(([name]) => name === 'topic_page_entry'), false);
  assert.equal(dom.window.sessionStorage.length, 0, 'Eine nicht passende alte Zuordnung muss verworfen werden');
});

test('Web-Vitals senden pro Seitenaktivierung nur Messwerte ohne Besucherdetails', async () => {
  const { startWebVitalsTracking } = await vite.ssrLoadModule('/src/lib/analytics.ts');
  let reportLCP;
  let reportCLS;
  let reportINP;
  let registrations = 0;
  const registerers = {
    onLCP: (callback) => {
      registrations += 1;
      reportLCP = callback;
    },
    onCLS: (callback) => {
      registrations += 1;
      reportCLS = callback;
    },
    onINP: (callback) => {
      registrations += 1;
      reportINP = callback;
    },
  };

  startWebVitalsTracking(registerers, '/');
  startWebVitalsTracking(registerers, '/turnierkalender-app/');
  assert.equal(registrations, 3, 'Jeder Web-Vitals-Beobachter darf nur einmal eingerichtet werden');

  trackedEvents.length = 0;
  reportLCP({
    name: 'LCP',
    value: 1234.4,
    rating: 'good',
    id: 'private-lcp-id',
    entries: [{ element: 'h1#private-content' }],
  });
  reportLCP({
    name: 'LCP',
    value: 1899.7,
    rating: 'needs-improvement',
    id: 'private-lcp-id',
    entries: [{ element: 'h1#private-content' }],
  });
  reportCLS({
    name: 'CLS',
    value: 0.0365,
    rating: 'good',
    id: 'private-cls-id',
    entries: [{ sources: ['#private-content'] }],
  });
  reportINP({
    name: 'INP',
    value: 83.4,
    rating: 'good',
    id: 'private-inp-id',
    entries: [{ name: 'click', target: 'button#private-content' }],
  });
  reportINP({
    name: 'INP',
    value: 186.7,
    rating: 'needs-improvement',
    id: 'private-inp-id',
    entries: [{ name: 'keydown', target: 'input#private-content' }],
  });
  assert.deepEqual(trackedEvents, [], 'Zwischenstände dürfen nicht einzeln übertragen werden');

  dom.window.dispatchEvent(new dom.window.Event('pagehide'));
  assert.deepEqual(trackedEvents, [
    ['web_vital_lcp', { value_ms: 1900, rating: 'needs-improvement', page_type: 'home' }],
    ['web_vital_cls', { value: 0.037, rating: 'good', page_type: 'home' }],
    ['web_vital_inp', { value_ms: 187, rating: 'needs-improvement', page_type: 'home' }],
  ]);
  dom.window.dispatchEvent(new dom.window.Event('pagehide'));
  assert.equal(trackedEvents.length, 3, 'Pro Seitenaktivierung darf nur ein Satz Werte übertragen werden');

  const restoreEvent = new dom.window.Event('pageshow');
  Object.defineProperty(restoreEvent, 'persisted', { value: true });
  dom.window.dispatchEvent(restoreEvent);

  const umami = dom.window.umami;
  dom.window.umami = undefined;
  reportLCP({
    name: 'LCP',
    value: 800,
    rating: 'good',
    id: 'another-private-lcp-id',
    entries: [{ element: 'h1#private-content' }],
  });
  reportCLS({
    name: 'CLS',
    value: 0,
    rating: 'good',
    id: 'another-private-cls-id',
    entries: [],
  });
  reportINP({
    name: 'INP',
    value: 42,
    rating: 'good',
    id: 'another-private-inp-id',
    entries: [{ name: 'click', target: 'button#private-content' }],
  });
  dom.window.dispatchEvent(new dom.window.Event('pagehide'));
  dom.window.umami = umami;
  assert.equal(trackedEvents.length, 3, 'Ohne Analytics-Schnittstelle darf kein Ereignis übertragen werden');
});

test('ordnet Felddaten der Startseite und Themenseiten getrennt zu', async () => {
  const { getFieldPerformancePageType } = await vite.ssrLoadModule('/src/lib/analytics.ts');

  assert.equal(getFieldPerformancePageType('/'), 'home');
  assert.equal(getFieldPerformancePageType('/turnierkalender-app/'), 'topic');
  assert.equal(getFieldPerformancePageType('/datenschutz/'), undefined);
});

test('ordnet Web-Vitals unter einem Vorschau-Basispfad korrekt zu und sendet keine Seitenadresse', async () => {
  const previewBasePath = '/cupcal-preview/';
  const { getFieldPerformancePageType, startWebVitalsTracking } =
    await vite.ssrLoadModule('/src/lib/analytics.ts?preview-base');
  const { seoTopicPages } = await vite.ssrLoadModule('/src/content/seo-pages.ts');
  const topicPath = `${previewBasePath}${seoTopicPages[0].path.slice(1)}`;
  const legalPath = `${previewBasePath}datenschutz/`;

  assert.equal(
    getFieldPerformancePageType(previewBasePath, previewBasePath),
    'home',
    'Der Vorschau-Basispfad selbst muss als Startseite erkannt werden',
  );
  assert.equal(
    getFieldPerformancePageType(topicPath, previewBasePath),
    'topic',
    'Eine Themenseite unter dem Vorschau-Basispfad muss als topic erkannt werden',
  );
  assert.equal(
    getFieldPerformancePageType(legalPath, previewBasePath),
    undefined,
    'Eine Rechtsseite unter dem Vorschau-Basispfad darf keine Web-Vitals erfassen',
  );

  let reportLCP;
  let reportCLS;
  let reportINP;
  startWebVitalsTracking({
    onLCP: (callback) => { reportLCP = callback; },
    onCLS: (callback) => { reportCLS = callback; },
    onINP: (callback) => { reportINP = callback; },
  }, topicPath, previewBasePath);

  trackedEvents.length = 0;
  reportLCP({ name: 'LCP', value: 950, rating: 'good' });
  reportCLS({ name: 'CLS', value: 0.02, rating: 'good' });
  reportINP({ name: 'INP', value: 140, rating: 'good' });
  dom.window.dispatchEvent(new dom.window.Event('pagehide'));

  assert.deepEqual(trackedEvents, [
    ['web_vital_lcp', { value_ms: 950, rating: 'good', page_type: 'topic' }],
    ['web_vital_cls', { value: 0.02, rating: 'good', page_type: 'topic' }],
    ['web_vital_inp', { value_ms: 140, rating: 'good', page_type: 'topic' }],
  ]);
  assert.doesNotMatch(
    JSON.stringify(trackedEvents),
    /cupcal-preview|turnierkalender-app/,
    'Kein Web-Vitals-Ereignis darf den Basispfad oder eine konkrete Seitenadresse enthalten',
  );
});

test('Datenschutzerklärung beschreibt Web-Vitals und die begrenzten Ereignisdaten', async () => {
  await renderApp('/datenschutz/');
  const privacyText = dom.window.document.body.textContent;

  assert.match(privacyText, /Largest Contentful Paint \(LCP\)/);
  assert.match(privacyText, /Cumulative Layout Shift \(CLS\)/);
  assert.match(privacyText, /Interaction to Next Paint \(INP\)/);
  assert.match(privacyText, /Veröffentlichungseinstellungen aktiviert/);
  assert.match(privacyText, /weder die konkrete URL noch eine Kennung der Messung/);
});

test('erfasst beim Wiederherstellen nach einem Seitenfehler nur die Aktion', async () => {
  const { DefaultFallback } = await vite.ssrLoadModule('/src/components/error-boundary.tsx');
  const container = dom.window.document.createElement('div');
  dom.window.document.body.appendChild(container);
  const boundaryRoot = createRoot(container);
  let resetCount = 0;
  trackedEvents.length = 0;

  try {
    await act(async () => {
      boundaryRoot.render(createElement(DefaultFallback, {
        error: new Error('Private Fehlerdetails sollen nie übertragen werden'),
        resetError: () => {
          resetCount += 1;
        },
      }));
    });

    const retryButton = container.querySelector('button');
    assert.ok(retryButton, 'Die Fehlerseite muss eine Wiederherstellungsaktion zeigen');
    await act(async () => retryButton.click());

    assert.equal(resetCount, 1, 'Der Klick muss den Fehlerzustand zurücksetzen');
    assert.deepEqual(trackedEvents, [
      ['site_error_recovery', { action: 'retry' }],
    ]);
  } finally {
    await act(async () => boundaryRoot.unmount());
    container.remove();
  }
});
