import assert from 'node:assert/strict';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { firefox, webkit } from 'playwright';

import { browserLaunchOptions, launchWebKit } from './check-cross-browser-layout.mjs';
import {
  fontComparisonSelectors,
  fontComparisonViewports,
} from './check-mobile-layout.mjs';
import { createStaticServer } from '../server/serve.js';
import { seoTopicPages } from '../src/content/seo-pages.ts';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const publicRoot = path.join(projectRoot, 'dist/public');
const outputDirectory = path.join(projectRoot, '../../generated-artifacts/cupcal-font-comparison-cross-browser');
const fontRequest = /^https:\/\/fonts\.(?:googleapis|gstatic)\.com\//;
const requiredFontFamilies = ['DM Sans', 'Barlow Condensed'];

function listenOnEphemeralPort(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`));
  });
}

function closeServer(server) {
  if (!server?.listening) return Promise.resolve();
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

function comparisonName(page, viewport) {
  const pageName = page.path === '/'
    ? 'startseite'
    : page.path.replace(/^\/|\/$/g, '').replaceAll('/', '-');
  return `${pageName}-${viewport.width}x${viewport.height}`;
}

async function waitForPageAssets(page) {
  await page.evaluate(() => Promise.race([
    Promise.all([
      document.fonts.ready,
      ...Array.from(document.images, (image) => image.complete
        ? Promise.resolve()
        : image.decode().catch(() => undefined)),
    ]),
    new Promise((resolve) => setTimeout(resolve, 8_000)),
  ]));
  await page.addStyleTag({
    content: `*, *::before, *::after {
      animation: none !important;
      transition: none !important;
      caret-color: transparent !important;
    }`,
  });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(50);
}

async function getFontSnapshot(page, selectors) {
  return page.evaluate((regionSelectors) => {
    const isVisible = (element) => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.display !== 'none'
        && style.visibility !== 'hidden'
        && Number(style.opacity) > 0
        && rect.width > 0
        && rect.height > 0;
    };
    const regions = Object.fromEntries(Object.entries(regionSelectors).map(([name, list]) => {
      const bounds = list
        .flatMap((selector) => Array.from(document.querySelectorAll(selector)))
        .filter(isVisible)
        .map((element) => {
          const rect = element.getBoundingClientRect();
          return {
            left: rect.left,
            top: rect.top,
            right: rect.right,
            bottom: rect.bottom,
          };
        })
        .filter((rect) =>
          rect.right > 0 && rect.bottom > 0 &&
          rect.left < innerWidth && rect.top < innerHeight
        );
      return [name, bounds];
    }));
    return {
      regions,
      viewport: { width: innerWidth, height: innerHeight },
      documentWidth: document.documentElement.scrollWidth,
      loadedFamilies: Array.from(document.fonts)
        .filter((font) => font.status === 'loaded')
        .map((font) => font.family.replace(/["']/g, '').trim()),
    };
  }, selectors);
}

function assertFontLayout(browserName, page, viewport, snapshot, mode) {
  const issues = [];
  if (snapshot.documentWidth > viewport.width + 1) {
    issues.push(`Seitenbreite ${snapshot.documentWidth}px überschreitet den Viewport`);
  }
  if (snapshot.viewport.width < viewport.width - 32) {
    issues.push(`CSS-Viewport ${snapshot.viewport.width}px ist unerwartet schmal`);
  }
  for (const requiredRegion of ['Überschrift', 'Navigation']) {
    if (!snapshot.regions[requiredRegion]?.length) {
      issues.push(`Vergleichsbereich „${requiredRegion}“ ist nicht sichtbar`);
    }
  }
  for (const [region, bounds] of Object.entries(snapshot.regions)) {
    if (bounds.some((rect) =>
      rect.left < -1 || rect.right > snapshot.viewport.width + 1
    )) {
      issues.push(`Vergleichsbereich „${region}“ ragt seitlich aus dem Viewport heraus`);
    }
  }
  assert.deepEqual(
    issues,
    [],
    `${browserName} · ${page.path} · ${viewport.label} · ${mode}: ${issues.join('; ')}`,
  );
}

async function captureFontMode(browser, browserName, baseUrl, pageInfo, viewport, mode, selectors) {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    serviceWorkers: 'block',
  });
  const page = await context.newPage();
  let blockedRequests = 0;
  let successfulFontResponses = 0;
  if (mode === 'fallback') {
    await page.route(fontRequest, async (route) => {
      blockedRequests += 1;
      await route.abort();
    });
  } else {
    page.on('response', (response) => {
      if (fontRequest.test(response.url()) && response.status() >= 200 && response.status() < 300) {
        successfulFontResponses += 1;
      }
    });
  }

  try {
    const response = await page.goto(new URL(pageInfo.path, baseUrl).href, {
      waitUntil: 'domcontentloaded',
      timeout: 30_000,
    });
    assert.equal(
      response?.status(),
      200,
      `${browserName} · ${pageInfo.path} · ${viewport.label} · ${mode}: Seite wurde nicht erfolgreich geladen`,
    );
    await waitForPageAssets(page);
    const snapshot = await getFontSnapshot(page, selectors);
    assertFontLayout(browserName, pageInfo, viewport, snapshot, mode);

    if (mode === 'webfonts') {
      for (const family of requiredFontFamilies) {
        assert.ok(
          snapshot.loadedFamilies.some((loaded) => loaded.toLowerCase() === family.toLowerCase()),
          `${browserName} · ${pageInfo.path} · ${viewport.label}: Webfont „${family}“ wurde nicht geladen.`,
        );
      }
      assert.ok(
        successfulFontResponses > 0,
        `${browserName} · ${pageInfo.path} · ${viewport.label}: Kein erfolgreicher Webfont-Abruf.`,
      );
    } else {
      assert.ok(
        blockedRequests > 0,
        `${browserName} · ${pageInfo.path} · ${viewport.label}: Keine Webfont-Anfrage wurde blockiert.`,
      );
    }

    const screenshot = await page.screenshot({ type: 'png', animations: 'disabled', caret: 'hide' });
    return { context, page, snapshot, screenshot, blockedRequests, successfulFontResponses };
  } catch (error) {
    await context.close();
    throw error;
  }
}

async function compareScreenshots(page, webFonts, fallback, webFontRegions, fallbackRegions) {
  return page.evaluate(async (input) => {
    const loadImage = (data) => new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('Vergleichsbild konnte nicht geladen werden.'));
      image.src = `data:image/png;base64,${data}`;
    });
    const [webFontImage, fallbackImage] = await Promise.all([
      loadImage(input.webFonts),
      loadImage(input.fallback),
    ]);
    if (
      webFontImage.naturalWidth !== fallbackImage.naturalWidth ||
      webFontImage.naturalHeight !== fallbackImage.naturalHeight
    ) {
      throw new Error('Webfont- und Ersatzschriftbilder haben unterschiedliche Abmessungen.');
    }

    const canvas = document.createElement('canvas');
    canvas.width = webFontImage.naturalWidth;
    canvas.height = webFontImage.naturalHeight;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.drawImage(webFontImage, 0, 0);
    const webFontPixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.drawImage(fallbackImage, 0, 0);
    const fallbackPixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    const measurements = {};

    for (const name of Object.keys(input.webFontRegions)) {
      const rectangles = [...input.webFontRegions[name], ...input.fallbackRegions[name]];
      if (!rectangles.length) {
        measurements[name] = { compared: false, reason: 'Kein sichtbarer Bereich' };
        continue;
      }
      const left = Math.max(0, Math.floor(Math.min(...rectangles.map((rect) => rect.left))));
      const top = Math.max(0, Math.floor(Math.min(...rectangles.map((rect) => rect.top))));
      const right = Math.min(canvas.width, Math.ceil(Math.max(...rectangles.map((rect) => rect.right))));
      const bottom = Math.min(canvas.height, Math.ceil(Math.max(...rectangles.map((rect) => rect.bottom))));
      let changedPixels = 0;
      let comparedPixels = 0;
      for (let y = top; y < bottom; y += 1) {
        for (let x = left; x < right; x += 1) {
          const offset = (y * canvas.width + x) * 4;
          const delta = Math.max(
            Math.abs(webFontPixels[offset] - fallbackPixels[offset]),
            Math.abs(webFontPixels[offset + 1] - fallbackPixels[offset + 1]),
            Math.abs(webFontPixels[offset + 2] - fallbackPixels[offset + 2]),
          );
          if (delta > 32) changedPixels += 1;
          comparedPixels += 1;
        }
      }
      const size = (bounds) => bounds.length
        ? {
            width: Math.round(Math.max(...bounds.map((rect) => rect.right)) -
              Math.min(...bounds.map((rect) => rect.left))),
            height: Math.round(Math.max(...bounds.map((rect) => rect.bottom)) -
              Math.min(...bounds.map((rect) => rect.top))),
          }
        : null;
      measurements[name] = {
        compared: true,
        changedPixels,
        comparedPixels,
        changedPercent: comparedPixels
          ? Number((changedPixels / comparedPixels * 100).toFixed(2))
          : 0,
        webFontSize: size(input.webFontRegions[name]),
        fallbackSize: size(input.fallbackRegions[name]),
      };
    }
    return {
      screenshotSize: { width: canvas.width, height: canvas.height },
      measurements,
    };
  }, {
    webFonts: webFonts.toString('base64'),
    fallback: fallback.toString('base64'),
    webFontRegions,
    fallbackRegions,
  });
}

async function runBrowser(browserName, browserType, baseUrl, pages, outputDirectory) {
  const launch = browserName === 'WebKit'
    ? await launchWebKit(browserType)
    : { browser: await browserType.launch(browserLaunchOptions('Firefox')), close: async () => {} };
  const results = [];
  const browserDirectory = path.join(outputDirectory, browserName.toLowerCase());
  await mkdir(browserDirectory, { recursive: true });

  try {
    for (const pageInfo of pages) {
      const selectors = fontComparisonSelectors(pageInfo);
      for (const viewport of fontComparisonViewports) {
        const name = comparisonName(pageInfo, viewport);
        const webFontCapture = await captureFontMode(
          launch.browser, browserName, baseUrl, pageInfo, viewport, 'webfonts', selectors,
        );
        let fallbackCapture;
        try {
          const webFontPath = path.join(browserDirectory, `${name}-webfonts.png`);
          await writeFile(webFontPath, webFontCapture.screenshot);
          fallbackCapture = await captureFontMode(
            launch.browser, browserName, baseUrl, pageInfo, viewport, 'fallback', selectors,
          );
          const fallbackPath = path.join(browserDirectory, `${name}-fallback.png`);
          await writeFile(fallbackPath, fallbackCapture.screenshot);
          const comparison = await compareScreenshots(
            fallbackCapture.page,
            webFontCapture.screenshot,
            fallbackCapture.screenshot,
            webFontCapture.snapshot.regions,
            fallbackCapture.snapshot.regions,
          );
          const result = {
            page: pageInfo.path,
            viewport: {
              width: viewport.width,
              height: viewport.height,
              label: viewport.label,
            },
            measuredViewport: webFontCapture.snapshot.viewport,
            screenshots: {
              webFonts: path.relative(projectRoot, webFontPath),
              fallback: path.relative(projectRoot, fallbackPath),
            },
            webFontFamilies: webFontCapture.snapshot.loadedFamilies,
            fallbackBlockedRequests: fallbackCapture.blockedRequests,
            ...comparison,
          };
          results.push(result);
          const differences = Object.entries(comparison.measurements)
            .filter(([, measurement]) => measurement.compared && measurement.changedPercent >= 0.5)
            .map(([region, measurement]) => `${region} ${measurement.changedPercent}%`)
            .join(', ');
          console.log(
            `${browserName} · ${pageInfo.path} · ${viewport.label}: ` +
              (differences ? `sichtbare Fontabweichungen: ${differences}` : 'keine auffälligen Pixelabweichungen') +
              ' (Schriftmaßänderungen werden nur berichtet, nicht als Fehler gewertet).',
          );
        } finally {
          await webFontCapture.context.close();
          await fallbackCapture?.context.close();
        }
      }
    }
  } finally {
    await launch.browser.close();
    await launch.close();
  }
  return results;
}

async function run() {
  const html = await readFile(path.join(publicRoot, 'index.html'), 'utf8').catch(() => {
    throw new Error('Kein Produktionsbuild gefunden. Führe zuerst „pnpm run build“ aus.');
  });
  const assetReference = html.match(/(?:src|href)=["']([^"']*\/assets\/[^"']+)["']/)?.[1];
  assert.ok(assetReference, 'Der Produktionsbuild enthält keinen CSS- oder JavaScript-Assetpfad.');
  const assetPath = new URL(assetReference, 'http://localhost/').pathname;
  const basePath = assetPath.slice(0, assetPath.lastIndexOf('/assets/'));
  const server = createStaticServer({ root: publicRoot, basePath: basePath || '/' });
  const pages = [{ path: '/', title: 'Startseite' }, ...seoTopicPages];
  const report = {
    generatedAt: new Date().toISOString(),
    threshold: {
      changedPixelChannelDelta: 32,
      reportedAtOrAbovePercent: 0.5,
      layoutMetricDifferencesAreFailures: false,
    },
    browsers: {},
  };

  await rm(outputDirectory, { recursive: true, force: true });
  await mkdir(outputDirectory, { recursive: true });
  try {
    const baseUrl = await listenOnEphemeralPort(server);
    report.browsers.Firefox = await runBrowser(
      'Firefox', firefox, baseUrl, pages, outputDirectory,
    );
    report.browsers['WebKit (Safari-Engine)'] = await runBrowser(
      'WebKit', webkit, baseUrl, pages, outputDirectory,
    );
    const reportPath = path.join(outputDirectory, 'report.json');
    await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
    const total = Object.values(report.browsers).reduce((sum, results) => sum + results.length, 0);
    console.log(
      `Browserübergreifender Fontvergleich abgeschlossen: ${total} Ansichten. ` +
        `Screenshots und Bericht: ${path.relative(projectRoot, outputDirectory)}.`,
    );
  } finally {
    await closeServer(server);
  }
}

run().catch((error) => {
  console.error(`Browserübergreifender Fontvergleich fehlgeschlagen: ${error.message}`);
  process.exitCode = 1;
});
