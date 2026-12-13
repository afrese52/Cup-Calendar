import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { firefox, webkit } from 'playwright';

import { createStaticServer } from '../server/serve.js';
import { seoTopicPages } from '../src/content/seo-pages.ts';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const publicRoot = path.join(projectRoot, 'dist/public');
const blockWebFonts = process.argv.includes('--block-web-fonts');
const viewports = [
  { label: '320×844 Hochformat', width: 320, height: 844 },
  { label: '360×800 Hochformat', width: 360, height: 800 },
  { label: '568×320 Querformat', width: 568, height: 320 },
  { label: '640×360 Querformat', width: 640, height: 360 },
  { label: '667×375 Querformat', width: 667, height: 375 },
  { label: '844×390 Querformat', width: 844, height: 390 },
];

function listenOnEphemeralPort(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      resolve(`http://127.0.0.1:${server.address().port}`);
    });
  });
}

function closeServer(server) {
  if (!server?.listening) return Promise.resolve();
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

function stopProcess(child) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    const timeout = setTimeout(() => {
      child.kill('SIGKILL');
      resolve();
    }, 2_000);
    timeout.unref?.();
    child.once('exit', () => {
      clearTimeout(timeout);
      resolve();
    });
    child.kill('SIGTERM');
  });
}

function startVirtualDisplay() {
  return new Promise((resolve, reject) => {
    const server = spawn('Xvfb', [
      '-displayfd', '1',
      '-screen', '0', '1280x1024x24',
      '-nolisten', 'tcp',
      '-noreset',
    ], { stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    let stderr = '';
    let settled = false;
    const timeout = setTimeout(() => {
      fail(new Error(`Xvfb ist nicht innerhalb von 10 Sekunden gestartet. ${stderr.trim()}`));
    }, 10_000);

    const fail = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      void stopProcess(server);
      reject(error);
    };

    server.once('error', (error) => {
      fail(new Error(`Der virtuelle Bildschirm Xvfb konnte nicht gestartet werden: ${error.message}`));
    });
    server.once('exit', (code, signal) => {
      if (!settled) {
        fail(new Error(`Xvfb wurde beim Start beendet (${signal ?? code}). ${stderr.trim()}`));
      }
    });
    server.stdout.setEncoding('utf8').on('data', (chunk) => {
      output += chunk;
      const displayNumber = output.match(/^\s*(\d+)\s*$/m)?.[1];
      if (!displayNumber || settled) return;
      settled = true;
      clearTimeout(timeout);
      resolve({ display: `:${displayNumber}`, stop: () => stopProcess(server) });
    });
    server.stderr.setEncoding('utf8').on('data', (chunk) => {
      stderr = `${stderr}${chunk}`.slice(-1_000);
    });
  });
}

async function launchWebKit(browserType) {
  let displayServer;
  const shouldStartVirtualDisplay = process.platform === 'linux'
    && (!process.env.DISPLAY || Boolean(process.env.REPLIT_LD_LIBRARY_PATH));

  try {
    if (shouldStartVirtualDisplay) displayServer = await startVirtualDisplay();
    const display = displayServer?.display || process.env.DISPLAY;
    if (!display || process.platform !== 'linux') {
      return {
        browser: await browserType.launch(browserLaunchOptions('WebKit (Safari-Engine)')),
        close: async () => displayServer?.stop(),
      };
    }

    const browserDirectory = path.join(path.dirname(browserType.executablePath()), 'minibrowser-gtk');
    const browserEnvironment = {
      ...process.env,
      DISPLAY: display,
      WEBKIT_EXEC_PATH: path.join(browserDirectory, 'bin'),
      WEBKIT_INJECTED_BUNDLE_PATH: path.join(browserDirectory, 'lib'),
      WEBKIT_FORCE_COMPLEX_TEXT: '1',
      LIBGL_ALWAYS_SOFTWARE: '1',
      LD_LIBRARY_PATH: [
        path.join(browserDirectory, 'lib'),
        path.join(browserDirectory, 'sys/lib'),
        process.env.REPLIT_LD_LIBRARY_PATH,
        process.env.LD_LIBRARY_PATH,
      ].filter(Boolean).join(':'),
    };

    if (process.env.REPLIT_LD_LIBRARY_PATH) {
      // Playwright's Debian dependency check does not inspect Replit's Nix library path.
      process.env.PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS = '1';
      browserEnvironment.PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS = '1';
      const glibNetworkingLibrary = process.env.REPLIT_LD_LIBRARY_PATH
        .split(':')
        .find((directory) => directory.includes('-glib-networking-') && directory.endsWith('/lib'));
      if (glibNetworkingLibrary) {
        browserEnvironment.GIO_EXTRA_MODULES = [
          process.env.GIO_EXTRA_MODULES,
          path.join(glibNetworkingLibrary, 'gio/modules'),
        ].filter(Boolean).join(':');
      }
    }

    return {
      browser: await browserType.launch({
        headless: false,
        timeout: 20_000,
        executablePath: process.env.WEBKIT_EXECUTABLE_PATH
          || path.join(browserDirectory, 'bin/MiniBrowser'),
        env: browserEnvironment,
      }),
      close: async () => displayServer?.stop(),
    };
  } catch (error) {
    await displayServer?.stop();
    throw error;
  }
}

function browserLaunchOptions(name) {
  if (name === 'Firefox') {
    return {
      headless: true,
      timeout: 20_000,
      // Firefox's content sandbox cannot start in Replit's isolated test runner.
      env: {
        ...process.env,
        MOZ_DISABLE_CONTENT_SANDBOX: '1',
        MOZ_DISABLE_GMP_SANDBOX: '1',
      },
    };
  }

  return {
    headless: true,
    timeout: 20_000,
    ...(process.env.WEBKIT_EXECUTABLE_PATH
      ? { executablePath: process.env.WEBKIT_EXECUTABLE_PATH }
      : {}),
  };
}

async function inspectLayout(page) {
  return page.evaluate(() => {
    const visible = (element) => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.display !== 'none'
        && style.visibility !== 'hidden'
        && Number(style.opacity) > 0
        && rect.width > 0
        && rect.height > 0;
    };
    const textOf = (element) => (
      element.getAttribute('aria-label')
      || element.innerText
      || element.textContent
      || ''
    ).replace(/\s+/g, ' ').trim();
    const headings = Array.from(document.querySelectorAll('h1, h2'))
      .filter(visible)
      .map((element) => {
        const rect = element.getBoundingClientRect();
        return {
          text: textOf(element),
          fits: element.scrollWidth <= element.clientWidth + 1
            && rect.left >= -1
            && rect.right <= innerWidth + 1,
        };
      });
    const clippedText = Array.from(document.querySelectorAll(
      '.hero-copy, .topic-intro, .topic-section p, .nav-links a, .nav-cta, ' +
      '.hero-actions a, .topic-card, .button-primary, .button-muted',
    ))
      .filter(visible)
      .filter((element) => element.scrollWidth > element.clientWidth + 1)
      .map((element) => textOf(element).slice(0, 100));

    const navigation = Array.from(document.querySelectorAll(
      '.home-topbar .nav-links, nav[aria-label="CupCal-Themen"]',
    ))
      .filter(visible)
      .flatMap((nav) => Array.from(nav.querySelectorAll('a')).filter(visible).map((link) => {
        const rect = link.getBoundingClientRect();
        const navRect = nav.getBoundingClientRect();
        return {
          text: textOf(link),
          fits: rect.left >= navRect.left - 1
            && rect.right <= navRect.right + 1
            && rect.left >= -1
            && rect.right <= innerWidth + 1,
        };
      }));

    const header = document.querySelector('.topbar');
    const headerItems = Array.from(header?.children ?? []).filter(visible);
    const overlaps = [];
    for (let index = 0; index < headerItems.length; index += 1) {
      for (let otherIndex = index + 1; otherIndex < headerItems.length; otherIndex += 1) {
        const first = headerItems[index].getBoundingClientRect();
        const second = headerItems[otherIndex].getBoundingClientRect();
        const overlapWidth = Math.min(first.right, second.right) - Math.max(first.left, second.left);
        const overlapHeight = Math.min(first.bottom, second.bottom) - Math.max(first.top, second.top);
        if (overlapWidth > 1 && overlapHeight > 1) {
          overlaps.push(`${textOf(headerItems[index]).slice(0, 60)} / ${textOf(headerItems[otherIndex]).slice(0, 60)}`);
        }
      }
    }

    const loadedFonts = [...new Set(Array.from(document.fonts)
      .filter((font) => font.status === 'loaded')
      .map((font) => font.family.replaceAll('"', '')))];
    return {
      documentWidth: document.documentElement.scrollWidth,
      viewportWidth: innerWidth,
      headingFont: document.querySelector('h1')
        ? getComputedStyle(document.querySelector('h1')).fontFamily
        : '',
      bodyFont: getComputedStyle(document.body).fontFamily,
      loadedFonts,
      headings,
      clippedText,
      navigation,
      overlaps,
    };
  });
}

function assertLayout(browserName, route, viewport, result) {
  const issues = [];
  if (result.documentWidth > viewport.width + 1) {
    issues.push(`Seitenbreite ${result.documentWidth}px überschreitet den Viewport`);
  }
  if (result.headings.length === 0) {
    issues.push('Keine sichtbare Überschrift gefunden');
  }
  if (blockWebFonts && result.loadedFonts.length > 0) {
    issues.push(`Trotz Schriftsperre wurden Webschriften geladen: ${result.loadedFonts.join(', ')}`);
  }
  if (!blockWebFonts && !result.loadedFonts.includes('Barlow Condensed')) {
    issues.push('Webschrift „Barlow Condensed“ wurde nicht geladen');
  }
  if (!blockWebFonts && !result.loadedFonts.includes('DM Sans')) {
    issues.push('Webschrift „DM Sans“ wurde nicht geladen');
  }
  for (const heading of result.headings) {
    if (!heading.fits) issues.push(`Überschrift passt nicht: „${heading.text}“`);
  }
  for (const text of result.clippedText) {
    issues.push(`Text wird abgeschnitten: „${text}“`);
  }
  for (const item of result.navigation) {
    if (!item.fits) issues.push(`Navigation passt nicht: „${item.text}“`);
  }
  for (const overlap of result.overlaps) {
    issues.push(`Kopfbereich überlappt: ${overlap}`);
  }

  assert.deepEqual(
    issues,
    [],
    `${browserName} · ${route.path} · ${viewport.label}: ${issues.join('; ')}\n${JSON.stringify(result, null, 2)}`,
  );
}

async function inspectKeyboardFocus(page, browserName, route, viewport) {
  const targetSelector = route.path === '/'
    ? '.home-topbar .brand, .home-topbar .nav-links a[href], .home-topbar .nav-cta[href], ' +
      '.hero-actions a[href]'
    : '.topic-shell .brand, nav[aria-label="CupCal-Themen"] a[href], .topic-shell .nav-cta[href], ' +
      'nav[aria-label="Brotkrumennavigation"] a[href], .topic-store-ctas a[href]';
  const targets = await page.evaluate((selector) => {
    document.documentElement.style.scrollBehavior = 'auto';
    const visible = (element) => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.display !== 'none'
        && style.visibility !== 'hidden'
        && Number(style.opacity) > 0
        && rect.width > 0
        && rect.height > 0
        && element.tabIndex >= 0;
    };
    return Array.from(document.querySelectorAll(selector))
      .filter(visible)
      .map((element, index) => {
        element.setAttribute('data-cross-browser-focus-index', String(index));
        return {
          index,
          name: (element.getAttribute('aria-label') || element.innerText || element.textContent || '')
            .replace(/\s+/g, ' ')
            .trim(),
        };
      });
  }, targetSelector);
  assert.ok(
    targets.length > 0,
    `${browserName} · ${route.path} · ${viewport.label}: Keine Navigation oder Aktion für den Fokus-Test gefunden.`,
  );

  const focusedTargets = new Map();
  for (let pressCount = 0; pressCount < 100 && focusedTargets.size < targets.length; pressCount += 1) {
    await page.keyboard.press('Tab');
    await page.waitForTimeout(60);
    const target = await page.evaluate(() => {
      const element = document.activeElement;
      const index = element?.getAttribute('data-cross-browser-focus-index');
      if (index === null || index === undefined) return null;

      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      const outlineWidth = Number.parseFloat(style.outlineWidth) || 0;
      const outlineOffset = Number.parseFloat(style.outlineOffset) || 0;
      const ringExtent = outlineWidth + Math.max(0, outlineOffset);
      const ring = {
        left: rect.left - ringExtent,
        right: rect.right + ringExtent,
        top: rect.top - ringExtent,
        bottom: rect.bottom + ringExtent,
      };
      const clippedBy = [];
      for (let ancestor = element.parentElement; ancestor; ancestor = ancestor.parentElement) {
        const ancestorStyle = getComputedStyle(ancestor);
        const ancestorRect = ancestor.getBoundingClientRect();
        const clipsX = ['hidden', 'clip', 'auto', 'scroll'].includes(ancestorStyle.overflowX);
        const clipsY = ['hidden', 'clip', 'auto', 'scroll'].includes(ancestorStyle.overflowY);
        if (
          (clipsX && (ring.left < ancestorRect.left - 1 || ring.right > ancestorRect.right + 1))
          || (clipsY && (ring.top < ancestorRect.top - 1 || ring.bottom > ancestorRect.bottom + 1))
        ) {
          clippedBy.push(ancestor.className?.toString() || ancestor.tagName.toLowerCase());
        }
      }

      return {
        index: Number(index),
        focusVisible: element.matches(':focus-visible'),
        outlineVisible: style.outlineStyle === 'solid' && outlineWidth >= 3,
        ringInsideViewport: ring.left >= -1
          && ring.right <= innerWidth + 1
          && ring.top >= -1
          && ring.bottom <= innerHeight + 1,
        ring,
        viewport: { width: innerWidth, height: innerHeight },
        clippedBy,
        contentFits: element.scrollWidth <= element.clientWidth + 1
          && element.scrollHeight <= element.clientHeight + 1,
        documentWidth: document.documentElement.scrollWidth,
        viewportWidth: innerWidth,
      };
    });
    if (target) focusedTargets.set(target.index, target);
  }

  assert.equal(
    focusedTargets.size,
    targets.length,
    `${browserName} · ${route.path} · ${viewport.label}: Nur ${focusedTargets.size} von ` +
      `${targets.length} Navigations- und Aktionszielen wurden per Tab erreicht.`,
  );
  for (const target of targets) {
    const focused = focusedTargets.get(target.index);
    const label = target.name || `Ziel ${target.index + 1}`;
    assert.ok(
      focused.focusVisible && focused.outlineVisible,
      `${browserName} · ${route.path} · ${viewport.label}: Fokusrahmen für „${label}“ ist nicht sichtbar.`,
    );
    assert.ok(
      focused.ringInsideViewport && focused.clippedBy.length === 0,
      `${browserName} · ${route.path} · ${viewport.label}: Fokusrahmen für „${label}“ liegt außerhalb des Bildschirms oder wird abgeschnitten: ` +
        `${JSON.stringify({ ringInsideViewport: focused.ringInsideViewport, ring: focused.ring, viewport: focused.viewport, clippedBy: focused.clippedBy })}.`,
    );
    assert.ok(
      focused.contentFits,
      `${browserName} · ${route.path} · ${viewport.label}: Text des fokussierten Ziels „${label}“ wird abgeschnitten.`,
    );
    assert.ok(
      focused.documentWidth <= focused.viewportWidth + 1,
      `${browserName} · ${route.path} · ${viewport.label}: Tastaturfokus erzeugt horizontalen Seitenüberlauf bei „${label}“.`,
    );
  }
  return targets.length;
}

async function runBrowser(browserName, browserType, baseUrl, basePath, pages) {
  let browser;
  let closeAuxiliary = async () => {};
  try {
    if (browserName.startsWith('WebKit')) {
      const launched = await launchWebKit(browserType);
      browser = launched.browser;
      closeAuxiliary = launched.close;
    } else {
      browser = await browserType.launch(browserLaunchOptions(browserName));
    }
  } catch (error) {
    throw new Error(
      `${browserName} konnte nicht gestartet werden; keine Seiten- oder Ansichtsprüfung ausgeführt. ${error.message}`,
    );
  }
  let passed = 0;
  try {
    for (const route of pages) {
      const routePath = `${basePath}${route.path}` || '/';
      const url = new URL(routePath, baseUrl).href;
      for (const viewport of viewports) {
        const page = await browser.newPage({ viewport: { width: viewport.width, height: viewport.height } });
        try {
          let blockedFontRequests = 0;
          if (blockWebFonts) {
            await page.route(/^https:\/\/fonts\.(?:googleapis|gstatic)\.com\//, (request) => {
              blockedFontRequests += 1;
              return request.abort();
            });
          }
          const pageErrors = [];
          page.on('pageerror', (error) => pageErrors.push(error.message));
          const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
          assert.equal(
            response?.status(),
            200,
            `${browserName} · ${route.path} · ${viewport.label}: Seite wurde nicht erfolgreich geladen`,
          );
          await page.evaluate(() => Promise.race([
            document.fonts.ready,
            new Promise((resolve) => setTimeout(resolve, 5_000)),
          ]));
          const result = await inspectLayout(page);
          const keyboardFocusTargets = viewport.width === 320
            ? await inspectKeyboardFocus(page, browserName, route, viewport)
            : 0;
          if (blockWebFonts) {
            assert.ok(
              blockedFontRequests > 0,
              `${browserName} · ${route.path} · ${viewport.label}: Keine externe Schriftanfrage blockiert; Ersatzschriftprüfung nicht belegt.`,
            );
          }
          assertLayout(browserName, route, viewport, result);
          assert.deepEqual(
            pageErrors,
            [],
            `${browserName} · ${route.path} · ${viewport.label}: ${pageErrors.join('; ')}`,
          );
          passed += 1;
          console.log(
            `${browserName} · ${route.path} · ${viewport.label}: „${result.headings[0]?.text}“; ` +
            (blockWebFonts
              ? `Ersatzschriften aktiv; ${blockedFontRequests} Schriftanfragen blockiert.`
              : `${result.loadedFonts.join(' und ')} geladen.`) +
            (keyboardFocusTargets > 0
              ? ` Tastaturfokus auf ${keyboardFocusTargets} Navigation-/Aktionszielen sichtbar.`
              : ''),
          );
        } finally {
          await page.close();
        }
      }
    }
  } finally {
    try {
      await browser.close();
    } finally {
      await closeAuxiliary();
    }
  }
  return passed;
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
  let totalPassed = 0;

  try {
    const baseUrl = await listenOnEphemeralPort(server);
    totalPassed += await runBrowser('Firefox', firefox, baseUrl, basePath, pages);
    totalPassed += await runBrowser('WebKit (Safari-Engine)', webkit, baseUrl, basePath, pages);
    console.log(
      `Cross-Browser-Layoutcheck bestanden: ${totalPassed} Kombinationen aus Browser, Seite und Viewport` +
      `${blockWebFonts ? ' mit Ersatzschriften' : ''}.`,
    );
  } finally {
    await closeServer(server);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run().catch((error) => {
    console.error(`Cross-Browser-Layoutcheck fehlgeschlagen: ${error.message}`);
    process.exitCode = 1;
  });
}

export { browserLaunchOptions, launchWebKit };
