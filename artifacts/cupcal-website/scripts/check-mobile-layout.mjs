import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createStaticServer } from '../server/serve.js';
import { seoTopicPages } from '../src/content/seo-pages.ts';
import { deletionConfirmationPage, legalPages } from '../src/content/legal-pages.ts';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const publicRoot = path.join(projectRoot, 'dist/public');
const viewports = [
  // Fixed DevTools CSS-pixel emulation avoids depending on the runner's window or browser zoom.
  {
    label: '400 % Browserzoom (320 CSS-Pixel, fest emuliert)',
    width: 320,
    height: 844,
    mobile: true,
  },
  { label: '360×800 Hochformat', width: 360, height: 800 },
  {
    label: '200 % Zoom (1280×900 → 640×450 CSS-Pixel)',
    width: 640,
    height: 450,
    mobile: true,
  },
  { label: '640×360 Querformat', width: 640, height: 360 },
  { label: '844×390 Querformat', width: 844, height: 390 },
  { label: '568×320 Handy-Querformat', width: 568, height: 320 },
  { label: '667×375 Handy-Querformat', width: 667, height: 375 },
];
const desktopFontComparisonViewports = [
  { label: 'Desktop 1440×1500', width: 1440, height: 1500, mobile: false },
];
const delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function listenOnEphemeralPort(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return `http://127.0.0.1:${server.address().port}`;
}

async function closeServer(server) {
  if (!server?.listening) return;
  await new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

async function stopChromium(processHandle) {
  if (processHandle.exitCode !== null || processHandle.signalCode !== null) return;
  try {
    if (process.platform !== 'win32' && processHandle.pid) process.kill(-processHandle.pid, 'SIGTERM');
    else processHandle.kill('SIGTERM');
  } catch {
    processHandle.kill('SIGTERM');
  }
  const exited = await Promise.race([
    new Promise((resolve) => processHandle.once('exit', () => resolve(true))),
    delay(3000).then(() => false),
  ]);
  if (exited) return;
  try {
    if (process.platform !== 'win32' && processHandle.pid) process.kill(-processHandle.pid, 'SIGKILL');
    else processHandle.kill('SIGKILL');
  } catch {
    processHandle.kill('SIGKILL');
  }
  await Promise.race([
    new Promise((resolve) => processHandle.once('exit', resolve)),
    delay(2000),
  ]);
}

async function findChromium() {
  if (process.env.CHROMIUM_BIN) return process.env.CHROMIUM_BIN;
  try {
    await access('/repl/tools/bin/chromium');
    return '/repl/tools/bin/chromium';
  } catch {
    return 'chromium';
  }
}

async function waitForPageTarget(debugPort) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
      if (response.ok) {
        const targets = await response.json();
        const page = targets.find((target) => target.type === 'page' && target.webSocketDebuggerUrl);
        if (page) return page;
      }
    } catch {
      // Chromium starts its DevTools endpoint shortly after the browser process.
    }
    await delay(100);
  }
  throw new Error('Chromium hat innerhalb von fünf Sekunden keine Browserseite bereitgestellt.');
}

async function startChromium() {
  const userDataDir = await mkdtemp(path.join(os.tmpdir(), 'cupcal-mobile-layout-'));
  const processHandle = spawn(await findChromium(), [
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--no-first-run',
    '--no-default-browser-check',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    'about:blank',
  ], {
    stdio: ['ignore', 'ignore', 'pipe'],
    detached: process.platform !== 'win32',
  });

  let stderr = '';
  try {
    const debugPort = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(
        new Error(`Chromium konnte nicht gestartet werden. ${stderr.trim()}`),
      ), 10000);
      processHandle.once('error', (error) => {
        clearTimeout(timeout);
        reject(new Error(`Chromium ist nicht verfügbar: ${error.message}`));
      });
      processHandle.once('exit', (code) => {
        if (code !== null) {
          clearTimeout(timeout);
          reject(new Error(`Chromium wurde vor dem Start beendet (Code ${code}). ${stderr.trim()}`));
        }
      });
      processHandle.stderr.on('data', (chunk) => {
        stderr += chunk.toString();
        const match = stderr.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
        if (!match) return;
        clearTimeout(timeout);
        resolve(Number(match[1]));
      });
    });
    return { processHandle, userDataDir, pageTarget: await waitForPageTarget(debugPort) };
  } catch (error) {
    await stopChromium(processHandle);
    await rm(userDataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 });
    throw error;
  }
}

function connectToDevTools(webSocketUrl) {
  const socket = new WebSocket(webSocketUrl);
  const pending = new Map();
  const loadWaiters = new Set();
  const requestUrls = new Map();
  const failedRequests = [];
  const webFontResponses = [];
  let commandId = 0;
  const ready = new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', () => reject(new Error('Verbindung zu Chromium DevTools fehlgeschlagen.')), { once: true });
  });

  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (message.method === 'Network.requestWillBeSent') {
      requestUrls.set(message.params.requestId, message.params.request.url);
    } else if (message.method === 'Network.responseReceived') {
      const { response } = message.params;
      if (/^https:\/\/fonts\.(?:googleapis|gstatic)\.com\//.test(response.url)) {
        webFontResponses.push({ url: response.url, status: response.status });
      }
    } else if (message.method === 'Network.loadingFailed') {
      failedRequests.push({
        url: requestUrls.get(message.params.requestId) ?? '',
        blockedReason: message.params.blockedReason ?? '',
      });
    }
    if (message.method === 'Page.loadEventFired') {
      for (const resolve of loadWaiters) resolve();
      loadWaiters.clear();
    }
    if (!message.id) return;
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    clearTimeout(request.timeout);
    if (message.error) request.reject(new Error(message.error.message));
    else request.resolve(message.result);
  });

  function send(method, params = {}) {
    const id = ++commandId;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Chromium-DevTools-Aufruf lief ab: ${method}`));
      }, 15000);
      pending.set(id, { resolve, reject, timeout });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }

  async function navigate(url) {
    let resolveLoad;
    const loaded = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        loadWaiters.delete(resolveLoad);
        reject(new Error(`Die Seite wurde nicht rechtzeitig geladen: ${url}`));
      }, 30000);
      resolveLoad = () => {
        clearTimeout(timeout);
        resolve();
      };
      loadWaiters.add(resolveLoad);
    });
    await send('Page.navigate', { url });
    await loaded;
  }

  function waitForNextLoad(timeoutMs = 30000, url = 'die Tastaturnavigation') {
    let resolveLoad;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        loadWaiters.delete(resolveLoad);
        reject(new Error(`Die Seite wurde nach ${url} nicht rechtzeitig neu geladen.`));
      }, timeoutMs);
      resolveLoad = () => {
        clearTimeout(timeout);
        resolve();
      };
      loadWaiters.add(resolveLoad);
    });
  }

  return {
    socket,
    ready,
    send,
    navigate,
    waitForNextLoad,
    getBlockedWebFontFailures: () => failedRequests.filter((request) =>
      request.blockedReason === 'inspector' &&
      /^https:\/\/fonts\.(?:googleapis|gstatic)\.com\//.test(request.url)
    ),
    getSuccessfulWebFontResponses: () => webFontResponses.filter((response) =>
      response.status >= 200 && response.status < 300
    ),
  };
}

async function configureViewport(send, viewport) {
  await send('Emulation.setDeviceMetricsOverride', {
    width: viewport.width,
    height: viewport.height,
    deviceScaleFactor: 1,
    mobile: viewport.mobile ?? true,
  });
}

async function waitForPage(send) {
  await send('Runtime.evaluate', {
    expression: `Promise.race([
      Promise.all([document.fonts.ready, ...Array.from(document.images, (image) => image.complete
        ? Promise.resolve()
        : new Promise((resolve) => {
            image.addEventListener('load', resolve, { once: true });
            image.addEventListener('error', resolve, { once: true });
            setTimeout(resolve, 5000);
          }))]),
      new Promise((resolve) => setTimeout(resolve, 5000)),
    ])`,
    awaitPromise: true,
    returnByValue: true,
  });
  await delay(150);
}

async function applyTextScale(send, factor) {
  assert.ok(Number.isFinite(factor) && factor > 1, 'Die Textskalierung muss größer als 100 Prozent sein.');
  const response = await send('Runtime.evaluate', {
    expression: `(() => {
      const factor = ${JSON.stringify(factor)};
      const sizes = new Map();
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode;
        const element = node.parentElement;
        if (!node.textContent.trim() || !element || element.closest('script, style, noscript')) continue;
        const fontSize = Number.parseFloat(getComputedStyle(element).fontSize);
        if (Number.isFinite(fontSize) && fontSize > 0 && !sizes.has(element)) {
          sizes.set(element, fontSize);
        }
      }
      for (const [element, fontSize] of sizes) {
        element.style.setProperty('font-size', \`\${fontSize * factor}px\`, 'important');
      }
      return { scaledElements: sizes.size, factor };
    })()`,
    returnByValue: true,
  });
  if (!response.result?.value) {
    throw new Error(
      response.exceptionDetails?.exception?.description ??
        response.exceptionDetails?.text ??
        'Chromium konnte die vergrößerte Textdarstellung nicht aktivieren.',
    );
  }
  assert.ok(
    response.result.value.scaledElements > 0,
    'Die Textvergrößerung hat keine sichtbaren Textelemente erfasst.',
  );
  return response.result.value;
}

async function pressTab(send) {
  await send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: 'Tab',
    code: 'Tab',
    windowsVirtualKeyCode: 9,
  });
  await send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Tab',
    code: 'Tab',
    windowsVirtualKeyCode: 9,
  });
}

async function pressEnter(send) {
  await send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13,
  });
  await send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13,
  });
}

async function waitForFocusUpdate(send) {
  // DevTools can acknowledge keyup before the browser paints focus-driven scrolling.
  await send('Runtime.evaluate', {
    expression: 'new Promise((resolve) => requestAnimationFrame(() => resolve(true)))',
    awaitPromise: true,
    returnByValue: true,
  });
}

async function inspectKeyboardTopicLink(send) {
  const response = await send('Runtime.evaluate', {
    expression: `(() => {
      const element = document.activeElement;
      const inDirectory = element?.matches('.topic-directory .topic-card');
      const inFooter = element?.matches('.footer .topic-footer-links a');
      if (!inDirectory && !inFooter) return null;
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      const visible = style.display !== 'none' && style.visibility !== 'hidden' &&
        Number(style.opacity) > 0 && rect.width > 0 && rect.height > 0;
      return {
        group: inDirectory ? 'directory' : 'footer',
        href: element.getAttribute('href'),
        accessibleName: (element.getAttribute('aria-label') || element.innerText || element.textContent || '')
          .replace(/\\s+/g, ' ').trim(),
        visibleText: (element.innerText || element.textContent || '').replace(/\\s+/g, ' ').trim(),
        hasLink: element.tagName === 'A' && Boolean(element.getAttribute('href')),
        visible,
        insideViewport: rect.left >= -1 && rect.right <= innerWidth + 1 &&
          rect.top >= -1 && rect.bottom <= innerHeight + 1,
        intersectsViewport: rect.right >= -1 && rect.left <= innerWidth + 1 &&
          rect.bottom >= -1 && rect.top <= innerHeight + 1,
        contentFits: element.scrollWidth <= element.clientWidth + 1 &&
          element.scrollHeight <= element.clientHeight + 1,
        focusRingVisible: element.matches(':focus-visible') &&
          style.outlineStyle === 'solid' && Number.parseFloat(style.outlineWidth) >= 3,
      };
    })()`,
    returnByValue: true,
  });
  if (!response.result) {
    throw new Error('Die Tastaturposition konnte nicht ausgewertet werden.');
  }
  return response.result.value;
}

async function inspectKeyboardTopicNavigationLink(send) {
  const response = await send('Runtime.evaluate', {
    expression: `(() => {
      const element = document.activeElement;
      const nav = element?.closest('nav[aria-label="CupCal-Themen"]');
      if (!nav || !element.matches('a[href]')) return null;
      const rect = element.getBoundingClientRect();
      const navRect = nav.getBoundingClientRect();
      const style = getComputedStyle(element);
      const visible = style.display !== 'none' && style.visibility !== 'hidden' &&
        Number(style.opacity) > 0 && rect.width > 0 && rect.height > 0;
      return {
        href: element.getAttribute('href'),
        accessibleName: (element.getAttribute('aria-label') || element.innerText || element.textContent || '')
          .replace(/\\s+/g, ' ').trim(),
        hasLink: element.tagName === 'A' && Boolean(element.getAttribute('href')),
        visible,
        insideViewport: rect.left >= -1 && rect.right <= innerWidth + 1 &&
          rect.top >= -1 && rect.bottom <= innerHeight + 1,
        insideNavigation: rect.left >= navRect.left - 1 && rect.right <= navRect.right + 1 &&
          rect.top >= navRect.top - 1 && rect.bottom <= navRect.bottom + 1,
        contentFits: element.scrollWidth <= element.clientWidth + 1 &&
          element.scrollHeight <= element.clientHeight + 1,
        focusRingVisible: element.matches(':focus-visible') &&
          style.outlineStyle === 'solid' && Number.parseFloat(style.outlineWidth) >= 3,
      };
    })()`,
    returnByValue: true,
  });
  if (!response.result) {
    throw new Error('Der Tastaturfokus in der Themennavigation konnte nicht ausgewertet werden.');
  }
  return response.result.value;
}

async function inspectKeyboardTopicPageTarget(send) {
  const response = await send('Runtime.evaluate', {
    expression: `(() => {
      const element = document.activeElement;
      if (!element?.matches('a[href]')) return null;
      const kind = element.matches('.topic-shell .topbar .nav-cta')
        ? 'home-cta'
        : element.matches('nav[aria-label="Brotkrumennavigation"] a[href]')
          ? 'breadcrumb'
          : element.matches('.topic-related .topic-card')
            ? 'related'
            : element.matches('.footer .topic-footer-home')
              ? 'footer-home'
              : null;
      if (!kind) return null;
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return {
        kind,
        href: element.getAttribute('href'),
        accessibleName: (element.getAttribute('aria-label') || element.innerText || element.textContent || '')
          .replace(/\\s+/g, ' ').trim(),
        visible: style.display !== 'none' && style.visibility !== 'hidden' &&
          Number(style.opacity) > 0 && rect.width > 0 && rect.height > 0,
        insideViewport: rect.left >= -1 && rect.right <= innerWidth + 1 &&
          rect.top >= -1 && rect.bottom <= innerHeight + 1,
        intersectsViewport: rect.right >= -1 && rect.left <= innerWidth + 1 &&
          rect.bottom >= -1 && rect.top <= innerHeight + 1,
        contentFits: element.scrollWidth <= element.clientWidth + 1 &&
          element.scrollHeight <= element.clientHeight + 1,
        focusRingVisible: element.matches(':focus-visible') &&
          style.outlineStyle === 'solid' && Number.parseFloat(style.outlineWidth) >= 3,
      };
    })()`,
    returnByValue: true,
  });
  if (!response.result) {
    throw new Error('Das Tastaturziel der Themenseite konnte nicht ausgewertet werden.');
  }
  return response.result.value;
}

async function inspectPage(send, route, {
  checkKeyboardTopicLinks = false,
  checkKeyboardTopicNavigation = false,
  checkKeyboardTopicSkipLink = false,
} = {}) {
  let skipLinkFocus;
  let topicSkipLinkFocus;
  let topicSkipLinkActivation;
  let keyboardTopicLinks;
  let keyboardTopicNavigation;
  let keyboardTopicPageTargets;
  let headingInitiallyInsideViewport;
  if (route === '/') {
    if (checkKeyboardTopicLinks) {
      await send('Runtime.evaluate', {
        expression: "document.documentElement.style.scrollBehavior = 'auto'",
      });
    }
    await pressTab(send);
    if (checkKeyboardTopicLinks) await waitForFocusUpdate(send);
    if (checkKeyboardTopicLinks) {
      const skipResponse = await send('Runtime.evaluate', {
        expression: `(() => {
          const link = document.querySelector('.skip-link');
          const style = link && getComputedStyle(link);
          const rect = link?.getBoundingClientRect();
          return {
            active: document.activeElement === link,
            visible: Boolean(link && style.display !== 'none' && style.visibility !== 'hidden' &&
              Number(style.opacity) > 0 && rect.width > 0 && rect.height > 0),
            insideViewport: Boolean(rect && rect.left >= -1 && rect.right <= innerWidth + 1 &&
              rect.top >= -1 && rect.bottom <= innerHeight + 1),
          };
        })()`,
        returnByValue: true,
      });
      skipLinkFocus = skipResponse.result?.value;
      keyboardTopicLinks = [];
      const seenLinks = new Set();
      for (let index = 0; index < 24 && keyboardTopicLinks.length < 6; index += 1) {
        await pressTab(send);
        const link = await inspectKeyboardTopicLink(send);
        if (!link) continue;
        const key = `${link.group}:${link.href}`;
        if (seenLinks.has(key)) continue;
        seenLinks.add(key);
        keyboardTopicLinks.push(link);
      }
    }
  }
  if (route !== '/' && checkKeyboardTopicNavigation) {
    // Capture the initial layout before any Tab key can scroll the page.
    const headingResponse = await send('Runtime.evaluate', {
      expression: `(() => {
        const heading = document.querySelector('.topic-hero h1');
        if (!heading) return false;
        const rect = heading.getBoundingClientRect();
        const style = getComputedStyle(heading);
        return style.display !== 'none' && style.visibility !== 'hidden' &&
          Number(style.opacity) > 0 && rect.width > 0 && rect.height > 0 &&
          rect.left >= -1 && rect.right <= innerWidth + 1 &&
          rect.top >= -1 && rect.bottom <= innerHeight + 1;
      })()`,
      returnByValue: true,
    });
    headingInitiallyInsideViewport = Boolean(headingResponse.result?.value);
    await send('Runtime.evaluate', {
      expression: "document.documentElement.style.scrollBehavior = 'auto'",
    });
    if (checkKeyboardTopicSkipLink) {
      await pressTab(send);
      await waitForFocusUpdate(send);
      const skipLinkResponse = await send('Runtime.evaluate', {
        expression: `(() => {
          const link = document.querySelector('.skip-link');
          if (!link) return null;
          const style = getComputedStyle(link);
          const rect = link.getBoundingClientRect();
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
          for (let ancestor = link.parentElement; ancestor; ancestor = ancestor.parentElement) {
            const ancestorStyle = getComputedStyle(ancestor);
            const bounds = ancestor.getBoundingClientRect();
            if (['hidden', 'clip'].includes(ancestorStyle.overflowX) &&
              (ring.left < bounds.left - 1 || ring.right > bounds.right + 1)) {
              clippedBy.push(ancestor.className?.toString() || ancestor.tagName.toLowerCase());
            }
            if (['hidden', 'clip'].includes(ancestorStyle.overflowY) &&
              (ring.top < bounds.top - 1 || ring.bottom > bounds.bottom + 1)) {
              clippedBy.push(ancestor.className?.toString() || ancestor.tagName.toLowerCase());
            }
          }
          return {
            active: document.activeElement === link,
            visible: style.display !== 'none' && style.visibility !== 'hidden' &&
              Number(style.opacity) > 0 && rect.width > 0 && rect.height > 0,
            focusVisible: link.matches(':focus-visible'),
            outlineVisible: style.outlineStyle === 'solid' && outlineWidth >= 3 &&
              style.outlineColor !== 'transparent',
            insideViewport: rect.left >= -1 && rect.right <= innerWidth + 1 &&
              rect.top >= -1 && rect.bottom <= innerHeight + 1,
            ringInsideViewport: ring.left >= -1 && ring.right <= innerWidth + 1 &&
              ring.top >= -1 && ring.bottom <= innerHeight + 1,
            contentFits: link.scrollWidth <= link.clientWidth + 1 &&
              link.scrollHeight <= link.clientHeight + 1,
            clippedBy,
          };
        })()`,
        returnByValue: true,
      });
      topicSkipLinkFocus = skipLinkResponse.result?.value ?? null;
      await pressEnter(send);
      await waitForFocusUpdate(send);
      const activationResponse = await send('Runtime.evaluate', {
        expression: `(() => {
          const main = document.querySelector('#main-content');
          const heading = main?.querySelector('h1');
          const header = document.querySelector('.topbar');
          const mainRect = main?.getBoundingClientRect();
          const headingRect = heading?.getBoundingClientRect();
          const headerRect = header?.getBoundingClientRect();
          const headingStyle = heading && getComputedStyle(heading);
          return {
            hash: location.hash,
            mainFocused: document.activeElement === main,
            mainVisible: Boolean(mainRect && mainRect.top < innerHeight && mainRect.bottom > 0),
            headingVisible: Boolean(heading && headingStyle.display !== 'none' &&
              headingStyle.visibility !== 'hidden' && headingRect.width > 0 && headingRect.height > 0 &&
              headingRect.top >= -1 && headingRect.bottom <= innerHeight + 1),
            headingBelowHeader: Boolean(headingRect && headerRect &&
              headingRect.top >= headerRect.bottom - 1),
          };
        })()`,
        returnByValue: true,
      });
      topicSkipLinkActivation = activationResponse.result?.value ?? null;

      const currentUrlResponse = await send('Runtime.evaluate', {
        expression: "location.origin + location.pathname + location.search",
        returnByValue: true,
      });
      const currentUrl = currentUrlResponse.result?.value;
      if (!currentUrl) throw new Error('Die Themenseite konnte nach dem Sprunglink nicht neu geladen werden.');
      await send('Page.navigate', { url: currentUrl });
      await waitForPage(send);
      await send('Runtime.evaluate', {
        expression: "document.documentElement.style.scrollBehavior = 'auto'",
      });
    }
    keyboardTopicNavigation = [];
    keyboardTopicPageTargets = [];
    const seenHrefs = new Set();
    const seenPageTargets = new Set();
    for (
      let index = 0;
      index < 48 && (keyboardTopicNavigation.length < 3 || keyboardTopicPageTargets.length < 5);
      index += 1
    ) {
      await pressTab(send);
      await waitForFocusUpdate(send);
      const navLink = await inspectKeyboardTopicNavigationLink(send);
      if (navLink && !seenHrefs.has(navLink.href)) {
        seenHrefs.add(navLink.href);
        keyboardTopicNavigation.push(navLink);
      }
      const pageTarget = await inspectKeyboardTopicPageTarget(send);
      if (pageTarget) {
        const key = `${pageTarget.kind}:${pageTarget.href}`;
        if (!seenPageTargets.has(key)) {
          seenPageTargets.add(key);
          keyboardTopicPageTargets.push(pageTarget);
        }
      }
    }
  }
  const response = await send('Runtime.evaluate', {
    expression: `(() => {
      const visible = (element) => {
        if (!element) return false;
        const style = getComputedStyle(element);
        const rect = element.getBoundingClientRect();
        return style.display !== 'none' && style.visibility !== 'hidden' &&
          Number(style.opacity) > 0 && rect.width > 0 && rect.height > 0;
      };
      const viewportWidth = document.documentElement.clientWidth;
      const header = document.querySelector('.topbar');
      const headerItems = Array.from(header?.children ?? []).filter(visible);
      const headerOverlaps = [];
      for (let index = 0; index < headerItems.length; index += 1) {
        for (let otherIndex = index + 1; otherIndex < headerItems.length; otherIndex += 1) {
          const first = headerItems[index].getBoundingClientRect();
          const second = headerItems[otherIndex].getBoundingClientRect();
          const overlapWidth = Math.min(first.right, second.right) - Math.max(first.left, second.left);
          const overlapHeight = Math.min(first.bottom, second.bottom) - Math.max(first.top, second.top);
          if (overlapWidth > 1 && overlapHeight > 1) {
            headerOverlaps.push({
              first: headerItems[index].className,
              second: headerItems[otherIndex].className,
            });
          }
        }
      }
      const zoomActions = Array.from(document.querySelectorAll(
        '.topbar a, .hero-actions a, .availability-panel a, .topic-store-ctas a, ' +
          '.offline-inner a, .topic-card, .topic-footer-home, .topic-footer-links a',
      ))
        .filter(visible)
        .map((element) => {
          const rect = element.getBoundingClientRect();
          return {
            label: element.getAttribute('aria-label') || element.textContent.trim().slice(0, 50),
            insideViewport: rect.left >= -1 && rect.right <= viewportWidth + 1,
            contentFits: element.scrollWidth <= element.clientWidth + 1,
          };
        });
      const rectData = (element) => {
        const rect = element.getBoundingClientRect();
        return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
      };
      const fitViewport = (element) => {
        const rect = rectData(element);
        return rect.left >= -1 && rect.right <= viewportWidth + 1 &&
          rect.top >= -1 && rect.bottom <= innerHeight + 1;
      };
      const nav = document.querySelector('nav[aria-label="CupCal-Themen"]');
      const breadcrumb = document.querySelector('nav[aria-label="Brotkrumennavigation"]');
      const touchTargetLinks = [
        ...Array.from(nav?.querySelectorAll('a[href]') ?? []).map((element) => ({
          kind: 'Themennavigation',
          element,
        })),
        ...Array.from(breadcrumb?.querySelectorAll('a[href]') ?? []).map((element) => ({
          kind: 'Breadcrumb',
          element,
        })),
        ...Array.from(document.querySelectorAll('.footer .topic-footer-home[href]')).map((element) => ({
          kind: 'Fußzeile',
          element,
        })),
      ];
      const touchTargets = touchTargetLinks.map(({ kind, element }) => {
        const rect = element.getBoundingClientRect();
        return {
          kind,
          href: element.getAttribute('href'),
          label: element.getAttribute('aria-label') || element.textContent.trim(),
          visible: visible(element),
          width: Math.round(rect.width * 100) / 100,
          height: Math.round(rect.height * 100) / 100,
        };
      });
      const currentPageLink = nav?.querySelector('a[aria-current="page"]');
      const breadcrumbCurrentPage = breadcrumb?.querySelector('[aria-current="page"]');
      const heading = document.querySelector('.topic-hero h1');
      const relatedHeading = document.querySelector('.topic-related h2');
      const cards = Array.from(document.querySelectorAll('.topic-related .topic-card'));
      const homepage = ${JSON.stringify(route)} === '/';
      const homepageHeading = homepage ? document.querySelector('#main-content h1') : null;
      const homepageLogo = homepage ? document.querySelector('.topbar .brand img') : null;
      const homepageNavigation = homepage ? document.querySelector('.home-topbar .nav-links') : null;
      const homepageActions = homepage
        ? ['.hero-actions .button-primary', '.hero-actions .button-muted', '.topbar .nav-cta']
            .map((selector) => document.querySelector(selector))
        : [];
      const homepageTopicCards = homepage
        ? Array.from(document.querySelectorAll('.topic-directory .topic-card'))
        : [];
      const homepageSkipLink = homepage ? document.querySelector('.skip-link') : null;
      const homepageSkipLinkFocused = homepageSkipLink ? {
        active: document.activeElement === homepageSkipLink,
        visible: visible(homepageSkipLink),
        insideViewport: fitViewport(homepageSkipLink),
      } : null;
      const homepageFocusTargets = homepage
        ? Array.from(document.querySelectorAll(
            '.home-topbar .nav-links a, .home-topbar .nav-cta, .hero-actions a, ' +
            '.offline-inner a, .topic-directory .topic-card, .footer .topic-footer-links a',
          ))
        : [];
      const homepageLandmarks = homepage
        ? ['.home-topbar', '#main-content', '.footer'].map((selector) => {
            const element = document.querySelector(selector);
            const rect = element?.getBoundingClientRect();
            return {
              selector,
              present: Boolean(element),
              insideViewport: Boolean(rect && rect.left >= -1 && rect.right <= viewportWidth + 1),
              contentFits: selector === '#main-content'
                ? null
                : Boolean(element && element.scrollWidth <= element.clientWidth + 1),
            };
          })
        : [];
      const homepageFocused = [];
      document.documentElement.style.scrollBehavior = 'auto';
      for (const target of homepageFocusTargets) {
        target.scrollIntoView({ block: 'center', inline: 'nearest' });
        target.focus();
        const rect = rectData(target);
        homepageFocused.push({
          label: target.getAttribute('aria-label') || target.textContent.trim().slice(0, 50),
          hasLink: Boolean(target.getAttribute('href')),
          active: document.activeElement === target,
          visible: visible(target),
          insideViewport: rect.left >= -1 && rect.right <= viewportWidth + 1 &&
            rect.top >= -1 && rect.bottom <= innerHeight + 1,
          contentFits: target.scrollWidth <= target.clientWidth + 1,
          topicCard: target.classList.contains('topic-card'),
        });
      }
      const action = document.querySelector('.nav-cta');
      const breadcrumbLink = breadcrumb?.querySelector('a[href]');
      const footerAction = document.querySelector('.topic-footer-home');
      document.documentElement.style.scrollBehavior = 'auto';
      const initialNavRect = nav?.getBoundingClientRect();
      const navigationLinksInitiallyVisible = Array.from(nav?.querySelectorAll('a[href]') ?? [])
        .map((link) => {
          const rect = link.getBoundingClientRect();
          return visible(link) && initialNavRect &&
            rect.left >= initialNavRect.left - 1 && rect.right <= initialNavRect.right + 1 &&
            rect.top >= initialNavRect.top - 1 && rect.bottom <= initialNavRect.bottom + 1;
        });
      const navFocus = [];
      for (const link of Array.from(nav?.querySelectorAll('a[href]') ?? [])) {
        link.focus();
        const rect = rectData(link);
        const navRect = nav.getBoundingClientRect();
        navFocus.push({
          label: link.textContent.trim(),
          active: document.activeElement === link,
          visible: visible(link),
          insideNavigation: rect.left >= navRect.left - 1 && rect.right <= navRect.right + 1,
        });
      }
      const focusTargets = [
        ['Brotkrumenlink', breadcrumbLink],
        ['Startseiten-Aktion', action],
        ...cards.map((card, index) => ['Themenkarte ' + (index + 1), card]),
        ['Fußzeilen-Aktion', footerAction],
      ];
      const focused = [];
      for (const [label, target] of focusTargets) {
        if (!target) {
          focused.push({ label, present: false });
          continue;
        }
        target.scrollIntoView({ block: 'center', inline: 'nearest' });
        target.focus();
        const targetRect = target.getBoundingClientRect();
        focused.push({
          label,
          present: true,
          hasLink: target.tagName !== 'A' || Boolean(target.getAttribute('href')),
          active: document.activeElement === target,
          visible: visible(target),
          insideViewport: fitViewport(target),
          intersectsViewport: targetRect.right >= -1 && targetRect.left <= viewportWidth + 1 &&
            targetRect.bottom >= -1 && targetRect.top <= innerHeight + 1,
        });
      }
      heading?.scrollIntoView({ block: 'center', inline: 'nearest' });
      const headingInsideViewport = Boolean(heading && fitViewport(heading));
      relatedHeading?.scrollIntoView({ block: 'center', inline: 'nearest' });
      const relatedHeadingInsideViewport = Boolean(relatedHeading && fitViewport(relatedHeading));
      const mainElements = Array.from(document.querySelectorAll('main *')).filter(visible);
      const offscreenMainElements = mainElements
        .filter((element) => {
          if (element.closest('.ticker, .art-orbit')) return false;
          const rect = element.getBoundingClientRect();
          return rect.left < -1 || rect.right > viewportWidth + 1;
        })
        .map((element) => ({
          tag: element.tagName,
          className: typeof element.className === 'string' ? element.className : '',
          text: element.textContent.trim().slice(0, 60),
          ...rectData(element),
        }));
      const clippedElements = [document.querySelector('.topic-shell'), ...mainElements]
        .filter((element) => {
          if (!element || element.closest('.ticker')) return false;
          const style = getComputedStyle(element);
          const clipsHorizontally = ['hidden', 'clip'].includes(style.overflowX) &&
            element.scrollWidth > element.clientWidth + 1;
          const clipsVertically = ['hidden', 'clip'].includes(style.overflowY) &&
            element.scrollHeight > element.clientHeight + 1;
          return clipsHorizontally || clipsVertically;
        })
        .map((element) => ({
          tag: element.tagName,
          className: typeof element.className === 'string' ? element.className : '',
          scrollWidth: element.scrollWidth,
          clientWidth: element.clientWidth,
          scrollHeight: element.scrollHeight,
          clientHeight: element.clientHeight,
        }));
      const clippingText = [];
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const textNode = walker.currentNode;
        const text = textNode.textContent.trim();
        const parent = textNode.parentElement;
        if (!text || !parent || parent.closest('.ticker') || !visible(parent)) continue;
        const range = document.createRange();
        range.selectNodeContents(textNode);
        const rects = Array.from(range.getClientRects());
        for (const rect of rects) {
          let clipped = rect.left < -1 || rect.right > viewportWidth + 1;
          let ancestor = parent.parentElement;
          while (!clipped && ancestor) {
            const style = getComputedStyle(ancestor);
            const bounds = ancestor.getBoundingClientRect();
            if (['hidden', 'clip'].includes(style.overflowX) &&
              (rect.left < bounds.left - 1 || rect.right > bounds.right + 1)) clipped = true;
            if (['hidden', 'clip'].includes(style.overflowY) &&
              (rect.top < bounds.top - 1 || rect.bottom > bounds.bottom + 1)) clipped = true;
            ancestor = ancestor.parentElement;
          }
          if (clipped) clippingText.push({
            text: text.slice(0, 70),
            left: Math.round(rect.left),
            right: Math.round(rect.right),
            top: Math.round(rect.top),
            bottom: Math.round(rect.bottom),
          });
        }
      }
      const offscreenControls = Array.from(document.querySelectorAll(
        'img, a, button, [role="button"], input, select, textarea',
      ))
        .filter(visible)
        .map((element) => ({
          tag: element.tagName,
          className: typeof element.className === 'string' ? element.className : '',
          label: element.getAttribute('aria-label') || element.textContent.trim().slice(0, 50),
          ...rectData(element),
        }))
        .filter((element) => element.left < -1 || element.right > viewportWidth + 1);
      const summary = {
        viewportWidth,
        viewportHeight: innerHeight,
        deviceScreenWidth: screen.width,
        documentWidth: document.documentElement.scrollWidth,
        headerOverlaps,
        zoomActions,
        homepage,
        homepageHeadingVisible: visible(homepageHeading),
        homepageLogoVisible: visible(homepageLogo),
        homepageNavigationVisible: visible(homepageNavigation),
        homepageNavigationLinks: Array.from(homepageNavigation?.querySelectorAll('a[href]') ?? []).filter(visible).length,
        homepageActionsVisible: homepageActions.map(visible),
        homepageTopicLinks: homepageTopicCards.filter(visible).length,
        homepageSkipLinkFocused,
        homepageTopicCards: homepageTopicCards.map((card) => ({
          visible: visible(card),
          hasLink: Boolean(card.getAttribute('href')),
          text: card.textContent.trim(),
          contentFits: card.scrollWidth <= card.clientWidth + 1,
        })),
        homepageLandmarks,
        homepageFocused,
        navigationVisible: visible(nav),
        navigationLinksInitiallyVisible,
        navigationLinks: navFocus,
        navigationCurrentPage: currentPageLink?.textContent.trim() ?? '',
        breadcrumbVisible: visible(breadcrumb),
        breadcrumbCurrentPage: breadcrumbCurrentPage?.textContent.trim() ?? '',
        touchTargets,
        headingText: heading?.textContent.trim() ?? '',
        headingVisible: visible(heading),
        headingInsideViewport,
        relatedHeadingVisible: visible(relatedHeading),
        relatedHeadingInsideViewport,
        cardCount: cards.length,
        cards: cards.map((card) => ({
          visible: visible(card),
          hasLink: Boolean(card.getAttribute('href')),
          text: card.textContent.trim(),
          contentFits: card.scrollWidth <= card.clientWidth + 1,
        })),
        offscreenMainElements,
        offscreenControls,
        clippingText,
        clippedElements,
        focused,
      };
      return summary;
    })()`,
    returnByValue: true,
  });
  if (!response.result?.value) {
    throw new Error(
      response.exceptionDetails?.exception?.description ??
        response.exceptionDetails?.text ??
        'Chromium konnte die Layoutmessung nicht auswerten.',
    );
  }
  const result = response.result.value;
  if (skipLinkFocus) result.homepageSkipLinkFocused = skipLinkFocus;
  if (keyboardTopicLinks) {
    result.keyboardTopicLinks = keyboardTopicLinks;
    result.keyboardTopicLinksChecked = true;
  }
  if (keyboardTopicNavigation) {
    result.keyboardTopicNavigation = keyboardTopicNavigation;
    result.keyboardTopicNavigationChecked = true;
    result.keyboardTopicPageTargets = keyboardTopicPageTargets;
    result.headingInitiallyInsideViewport = headingInitiallyInsideViewport;
  }
  if (checkKeyboardTopicSkipLink) {
    result.topicSkipLinkChecked = true;
    result.topicSkipLinkFocus = topicSkipLinkFocus;
    result.topicSkipLinkActivation = topicSkipLinkActivation;
  }
  return result;
}

async function inspectFocusedTopicLink(send, selector) {
  const response = await send('Runtime.evaluate', {
    expression: `(() => {
      const element = document.activeElement;
      if (!element?.matches(${JSON.stringify(selector)})) return null;
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return {
        tag: element.tagName,
        href: element.getAttribute('href'),
        label: (element.getAttribute('aria-label') || element.innerText || element.textContent || '')
          .replace(/\\s+/g, ' ').trim(),
        visible: style.display !== 'none' && style.visibility !== 'hidden' &&
          Number(style.opacity) > 0 && rect.width > 0 && rect.height > 0,
        insideViewport: rect.left >= -1 && rect.right <= innerWidth + 1 &&
          rect.top >= -1 && rect.bottom <= innerHeight + 1,
        focusVisible: element.matches(':focus-visible'),
      };
    })()`,
    returnByValue: true,
  });
  if (!response.result) {
    throw new Error('Der Tastaturfokus des aktivierten Themenlinks konnte nicht ausgewertet werden.');
  }
  return response.result.value;
}

async function checkKeyboardTopicLinkActivations(devTools, baseUrl, sourcePage) {
  const { send } = devTools;
  const activationViewport = { width: 360, height: 800, mobile: true };
  const targets = [
    ...seoTopicPages.map((page) => ({
      page,
      kind: 'Themenmenü',
      selector: 'nav[aria-label="CupCal-Themen"] a[href]',
    })),
    ...seoTopicPages
      .filter((page) => page.path !== sourcePage.path)
      .map((page) => ({
        page,
        kind: 'Weiterlesen-Karte',
        selector: '.topic-related .topic-card[href]',
      })),
  ];

  await configureViewport(send, activationViewport);
  for (const target of targets) {
    await devTools.navigate(new URL(sourcePage.path, baseUrl).href);
    await waitForPage(send);
    await send('Runtime.evaluate', {
      expression: "document.documentElement.style.scrollBehavior = 'auto'",
    });

    let focusedLink = null;
    for (let index = 0; index < 64; index += 1) {
      await pressTab(send);
      await waitForFocusUpdate(send);
      const candidate = await inspectFocusedTopicLink(send, target.selector);
      if (candidate?.href === target.page.path) {
        focusedLink = candidate;
        break;
      }
    }
    assert.ok(
      focusedLink,
      `${target.kind}-Link ${target.page.path} wurde mit Tab nicht erreicht.`,
    );
    assert.equal(focusedLink.tag, 'A', `${target.kind}-Ziel muss ein echter Link sein.`);
    assert.ok(
      focusedLink.visible && focusedLink.insideViewport && focusedLink.focusVisible,
      `${target.kind}-Link ${target.page.path} ist vor Enter nicht sichtbar fokussiert.`,
    );

    const loaded = devTools.waitForNextLoad(10000, target.page.path);
    await pressEnter(send);
    await loaded;
    await waitForPage(send);

    const destinationResponse = await send('Runtime.evaluate', {
      expression: `(() => {
        const heading = document.querySelector('.topic-hero h1');
        const header = document.querySelector('.topbar');
        const headingRect = heading?.getBoundingClientRect();
        const headerRect = header?.getBoundingClientRect();
        const style = heading && getComputedStyle(heading);
        return {
          pathname: location.pathname,
          heading: heading?.textContent.trim() ?? '',
          headingVisible: Boolean(heading && style.display !== 'none' &&
            style.visibility !== 'hidden' && headingRect.width > 0 && headingRect.height > 0 &&
            headingRect.left >= -1 && headingRect.right <= innerWidth + 1 &&
            headingRect.top >= -1 && headingRect.bottom <= innerHeight + 1),
          headingBelowHeader: Boolean(headingRect && headerRect &&
            headingRect.top >= headerRect.bottom - 1),
        };
      })()`,
      returnByValue: true,
    });
    const destination = destinationResponse.result?.value;
    assert.ok(destination, `Das Ziel von ${target.kind} ${target.page.path} konnte nicht ausgewertet werden.`);
    assert.equal(
      destination.pathname,
      target.page.path,
      `Enter auf ${target.kind} muss exakt ${target.page.path} öffnen.`,
    );
    assert.equal(
      destination.heading,
      target.page.h1,
      `Auf ${target.page.path} muss die erwartete Überschrift erscheinen.`,
    );
    assert.ok(
      destination.headingVisible && destination.headingBelowHeader,
      `Die Überschrift auf ${target.page.path} ist nach Enter nicht sichtbar oder wird vom Kopfbereich verdeckt.`,
    );
    console.log(
      `${target.kind} ${target.page.path}: Enter lädt das exakte Ziel mit sichtbarer Überschrift.`,
    );
  }
}

async function inspectLegalPageAt320(send, page, viewport) {
  assert.equal(viewport.width, 320, 'Rechteseiten müssen bei 320 CSS-Pixeln geprüft werden.');
  await send('Runtime.evaluate', {
    expression: "document.documentElement.style.scrollBehavior = 'auto'",
  });
  if (page.path === deletionConfirmationPage.path) {
    const confirmationState = await send('Runtime.evaluate', {
      expression: `new Promise((resolve) => {
        const findLink = () => Boolean(document.querySelector('.legal-confirmation a[href]'));
        if (findLink()) {
          resolve(true);
          return;
        }
        const observer = new MutationObserver(() => {
          if (!findLink()) return;
          observer.disconnect();
          resolve(true);
        });
        observer.observe(document.body, { childList: true, subtree: true });
        setTimeout(() => {
          observer.disconnect();
          resolve(findLink());
        }, 5000);
      })`,
      awaitPromise: true,
      returnByValue: true,
    });
    assert.equal(
      confirmationState.result?.value,
      true,
      `${page.path} · ${viewport.label}: Der neutrale Bestätigungszustand wurde nicht fertig gerendert.`,
    );
  }

  const baselineResponse = await send('Runtime.evaluate', {
    expression: `(() => {
      const visible = (element) => {
        const style = getComputedStyle(element);
        const rect = element.getBoundingClientRect();
        return style.display !== 'none' && style.visibility !== 'hidden' &&
          Number(style.opacity) > 0 && rect.width > 0 && rect.height > 0;
      };
      const focusSelector = [
        '.legal-shell a[href]',
        '.legal-shell button:not([disabled])',
        '.legal-shell input:not([disabled]):not([type="hidden"])',
        '.legal-shell select:not([disabled])',
        '.legal-shell textarea:not([disabled])',
      ].join(', ');
      const focusTargets = Array.from(document.querySelectorAll(focusSelector))
        .filter((element) => visible(element) && element.tabIndex >= 0)
        .map((element, index) => {
          element.setAttribute('data-legal-layout-focus-index', String(index));
          const label = element.labels?.length
            ? Array.from(element.labels).map((item) => item.innerText).join(' ')
            : element.getAttribute('aria-label') || element.innerText || element.textContent || '';
          return {
            index,
            tag: element.tagName.toLowerCase(),
            type: element.type || '',
            name: label.replace(/\\s+/g, ' ').trim(),
            href: element.getAttribute('href'),
            required: Boolean(element.required),
          };
        });

      const clippedText = [];
      const walker = document.createTreeWalker(document.querySelector('.legal-shell'), NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const textNode = walker.currentNode;
        const text = textNode.textContent.trim();
        const parent = textNode.parentElement;
        if (!text || !parent || parent.closest('script, style, noscript, svg') || !visible(parent)) continue;
        const range = document.createRange();
        range.selectNodeContents(textNode);
        for (const rect of range.getClientRects()) {
          let clipped = rect.left < -1 || rect.right > innerWidth + 1;
          let ancestor = parent;
          while (!clipped && ancestor) {
            const style = getComputedStyle(ancestor);
            const bounds = ancestor.getBoundingClientRect();
            if (
              ['hidden', 'clip'].includes(style.overflowX) &&
              (rect.left < bounds.left - 1 || rect.right > bounds.right + 1)
            ) clipped = true;
            if (
              ['hidden', 'clip'].includes(style.overflowY) &&
              (rect.top < bounds.top - 1 || rect.bottom > bounds.bottom + 1)
            ) clipped = true;
            ancestor = ancestor.parentElement;
          }
          if (clipped) clippedText.push(text.slice(0, 70));
        }
      }
      const clippedContainers = Array.from(document.querySelectorAll('.legal-shell *'))
        .filter((element) => {
          const style = getComputedStyle(element);
          return (
            (['hidden', 'clip'].includes(style.overflowX) && element.scrollWidth > element.clientWidth + 1) ||
            (['hidden', 'clip'].includes(style.overflowY) && element.scrollHeight > element.clientHeight + 1)
          );
        })
        .map((element) => element.className?.toString() || element.tagName.toLowerCase());
      const offscreenElements = Array.from(document.querySelectorAll(
        '.legal-shell h1, .legal-shell h2, .legal-shell p, .legal-shell li, ' +
        '.legal-shell a[href], .legal-shell button, .legal-shell input, .legal-shell label',
      ))
        .filter(visible)
        .filter((element) => {
          const rect = element.getBoundingClientRect();
          return rect.left < -1 || rect.right > innerWidth + 1;
        })
        .map((element) => (element.innerText || element.textContent || element.getAttribute('aria-label') || '')
          .replace(/\\s+/g, ' ').trim().slice(0, 70));
      const inputs = Array.from(document.querySelectorAll('.deletion-form input'))
        .map((input) => ({
          type: input.type,
          required: input.required,
          hasLabel: Boolean(input.labels?.length),
          visible: visible(input),
          insideViewportX: (() => {
            const rect = input.getBoundingClientRect();
            return rect.left >= -1 && rect.right <= innerWidth + 1;
          })(),
          contentFits: input.scrollWidth <= input.clientWidth + 1,
        }));

      return {
        viewportWidth: document.documentElement.clientWidth,
        documentWidth: document.documentElement.scrollWidth,
        mainWidth: document.querySelector('#main-content')?.scrollWidth ?? 0,
        h1Count: document.querySelectorAll('.legal-shell #main-content h1').length,
        visibleH1: visible(document.querySelector('.legal-shell #main-content h1')),
        formCount: document.querySelectorAll('.deletion-form').length,
        inputs,
        submitButtons: Array.from(document.querySelectorAll('.deletion-form button[type="submit"]'))
          .map((button) => ({
            visible: visible(button),
            insideViewportX: (() => {
              const rect = button.getBoundingClientRect();
              return rect.left >= -1 && rect.right <= innerWidth + 1;
            })(),
            contentFits: button.scrollWidth <= button.clientWidth + 1,
          })),
        legalNavLinks: document.querySelectorAll('nav[aria-label="Rechtliche Informationen"] a[href]').length,
        confirmation: (() => {
          const section = document.querySelector('.legal-confirmation');
          return {
            present: Boolean(section),
            visible: Boolean(section && visible(section)),
            hasAccessibleStatus: Boolean(section?.getAttribute('role') || section?.getAttribute('aria-live')),
            hasActionLink: Boolean(section?.querySelector('a[href]')),
          };
        })(),
        focusTargets,
        clippedText,
        clippedContainers,
        offscreenElements,
      };
    })()`,
    returnByValue: true,
  });
  if (!baselineResponse.result?.value) {
    throw new Error(
      baselineResponse.exceptionDetails?.exception?.description ??
        baselineResponse.exceptionDetails?.text ??
        `${page.path} · ${viewport.label}: Rechteseitenlayout konnte nicht ausgewertet werden.`,
    );
  }
  const baseline = baselineResponse.result.value;
  const context = `${page.path} · ${viewport.label}`;
  assert.equal(baseline.viewportWidth, 320, `${context}: Viewportbreite ist nicht 320 CSS-Pixel.`);
  assert.ok(baseline.documentWidth <= 321, `${context}: Dokument ist ${baseline.documentWidth}px breit und erzeugt horizontalen Überlauf.`);
  assert.ok(baseline.mainWidth <= 321, `${context}: Hauptinhalt ragt horizontal über den Viewport.`);
  assert.equal(baseline.h1Count, 1, `${context}: Erwartet wurde genau eine H1.`);
  assert.equal(baseline.visibleH1, true, `${context}: Seitenüberschrift fehlt oder ist unsichtbar.`);
  assert.equal(baseline.clippedText.length, 0, `${context}: Text wird abgeschnitten: ${baseline.clippedText.join(' · ')}.`);
  assert.equal(
    baseline.clippedContainers.length,
    0,
    `${context}: Text oder Bedienelemente werden durch Container abgeschnitten: ${baseline.clippedContainers.join(', ')}.`,
  );
  assert.equal(
    baseline.offscreenElements.length,
    0,
    `${context}: Inhalte oder Bedienelemente ragen seitlich aus dem Viewport: ${baseline.offscreenElements.join(' · ')}.`,
  );
  assert.ok(baseline.focusTargets.length > 0, `${context}: Keine Tastaturziele für Rechtstexte gefunden.`);

  if (page.path === '/datenschutz/') {
    assert.equal(baseline.formCount, 0, `${context}: Datenschutzhinweise dürfen kein Kontolöschformular enthalten.`);
    assert.ok(baseline.legalNavLinks >= 2, `${context}: Rechtliche Seitennavigation fehlt.`);
  } else if (page.path === '/konto-loeschen/') {
    assert.equal(baseline.formCount, 1, `${context}: Kontolöschformular fehlt oder ist doppelt vorhanden.`);
    assert.deepEqual(
      baseline.inputs.map(({ type }) => type),
      ['email', 'password'],
      `${context}: Das Formular muss E-Mail und Passwort anbieten.`,
    );
    assert.ok(
      baseline.inputs.every((input) => input.required && input.hasLabel && input.visible &&
        input.insideViewportX && input.contentFits),
      `${context}: Ein Formularfeld ist unbeschriftet, unsichtbar, abgeschnitten oder nicht erforderlich.`,
    );
    assert.equal(baseline.submitButtons.length, 1, `${context}: Absendeaktion des Formulars fehlt oder ist doppelt vorhanden.`);
    assert.ok(
      baseline.submitButtons[0].visible && baseline.submitButtons[0].insideViewportX &&
        baseline.submitButtons[0].contentFits,
      `${context}: Absendeaktion ist unsichtbar oder abgeschnitten.`,
    );
  } else {
    assert.equal(page.path, deletionConfirmationPage.path, `${context}: Unerwartete Rechteseite.`);
    assert.equal(baseline.formCount, 0, `${context}: Die Bestätigungsseite darf kein neues Löschformular anzeigen.`);
    assert.ok(
      baseline.confirmation.present && baseline.confirmation.visible &&
        baseline.confirmation.hasAccessibleStatus && baseline.confirmation.hasActionLink,
      `${context}: Statusmeldung oder sichere Rückkehraktion fehlt.`,
    );
  }

  const focusedTargets = new Map();
  for (let index = 0; index < baseline.focusTargets.length + 8 &&
    focusedTargets.size < baseline.focusTargets.length; index += 1) {
    await pressTab(send);
    await waitForFocusUpdate(send);
    const focusResponse = await send('Runtime.evaluate', {
      expression: `(() => {
        const element = document.activeElement;
        const index = element?.getAttribute('data-legal-layout-focus-index');
        if (index === null || index === undefined) return null;
        element.scrollIntoView({ block: 'center', inline: 'nearest' });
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
          const bounds = ancestor.getBoundingClientRect();
          if (
            ['hidden', 'clip'].includes(ancestorStyle.overflowX) &&
            (ring.left < bounds.left - 1 || ring.right > bounds.right + 1)
          ) clippedBy.push(ancestor.className?.toString() || ancestor.tagName.toLowerCase());
          if (
            ['hidden', 'clip'].includes(ancestorStyle.overflowY) &&
            (ring.top < bounds.top - 1 || ring.bottom > bounds.bottom + 1)
          ) clippedBy.push(ancestor.className?.toString() || ancestor.tagName.toLowerCase());
        }
        const label = element.labels?.length
          ? Array.from(element.labels).map((item) => item.innerText).join(' ')
          : element.getAttribute('aria-label') || element.innerText || element.textContent || '';
        return {
          index: Number(index),
          label: label.replace(/\\s+/g, ' ').trim(),
          href: element.getAttribute('href'),
          id: element.id,
          scrollY,
          visible: style.display !== 'none' && style.visibility !== 'hidden' &&
            Number(style.opacity) > 0 && rect.width > 0 && rect.height > 0,
          focusVisible: element.matches(':focus-visible'),
          outlineVisible: style.outlineStyle === 'solid' && outlineWidth >= 3 &&
            style.outlineColor !== 'transparent',
          ringInsideViewport: ring.left >= -1 && ring.right <= innerWidth + 1 &&
            ring.top >= -1 && ring.bottom <= innerHeight + 1,
          ring,
          viewport: { width: innerWidth, height: innerHeight },
          clippedBy,
          contentFits: element.scrollWidth <= element.clientWidth + 1 &&
            element.scrollHeight <= element.clientHeight + 1,
          documentWidth: document.documentElement.scrollWidth,
          viewportWidth: document.documentElement.clientWidth,
        };
      })()`,
      returnByValue: true,
    });
    if (!focusResponse.result) {
      throw new Error(
        focusResponse.exceptionDetails?.exception?.description ??
          `${context}: Tastaturfokus konnte nicht ausgewertet werden.`,
      );
    }
    const focused = focusResponse.result.value;
    if (focused) focusedTargets.set(focused.index, focused);
  }

  assert.equal(
    focusedTargets.size,
    baseline.focusTargets.length,
    `${context}: Nur ${focusedTargets.size} von ${baseline.focusTargets.length} Rechteseiten-Zielen wurden per Tab erreicht.`,
  );
  for (const target of baseline.focusTargets) {
    const focused = focusedTargets.get(target.index);
    const label = focused.label || target.name || target.href || `${target.tag} ${target.type}`.trim();
    assert.ok(
      focused.visible && focused.focusVisible && focused.outlineVisible,
      `${context}: Tastaturziel „${label}“ ist nicht sichtbar fokussierbar.`,
    );
    assert.ok(
      focused.ringInsideViewport && focused.clippedBy.length === 0,
      `${context}: Fokusrahmen für „${label}“ liegt außerhalb des Viewports oder wird abgeschnitten: ` +
        `${JSON.stringify({ href: focused.href, id: focused.id, scrollY: focused.scrollY, ringInsideViewport: focused.ringInsideViewport, ring: focused.ring, viewport: focused.viewport, clippedBy: focused.clippedBy })}.`,
    );
    assert.ok(
      focused.contentFits,
      `${context}: Inhalt des Tastaturziels „${label}“ wird abgeschnitten.`,
    );
    assert.ok(
      focused.documentWidth <= focused.viewportWidth + 1,
      `${context}: Tastaturfokus auf „${label}“ erzeugt horizontalen Überlauf.`,
    );
  }
  return {
    focused: focusedTargets.size,
    formFields: baseline.inputs.length,
    links: baseline.focusTargets.filter((target) => target.tag === 'a').length,
  };
}

async function inspectForcedColors(send) {
  await send('Emulation.setEmulatedMedia', {
    features: [{ name: 'forced-colors', value: 'active' }],
  });
  await send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: 'Tab',
    code: 'Tab',
    windowsVirtualKeyCode: 9,
  });
  await send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Tab',
    code: 'Tab',
    windowsVirtualKeyCode: 9,
  });

  const response = await send('Runtime.evaluate', {
    expression: `(() => {
      const nav = document.querySelector('nav[aria-label="CupCal-Themen"]');
      const breadcrumb = document.querySelector('nav[aria-label="Brotkrumennavigation"]');
      const homeHeader = document.querySelector('.home-topbar');
      const homeHeaderLinks = Array.from(homeHeader?.querySelectorAll('a[href]') ?? []);
      const homeNavigationLinks = Array.from(homeHeader?.querySelectorAll('.nav-links a[href]') ?? []);
      const homeActions = Array.from(document.querySelectorAll(
        '.home-topbar .nav-cta[href], .hero-actions a[href]',
      ));
      const navLink = nav?.querySelector('a[href]');
      const currentNav = nav?.querySelector('a[aria-current="page"]');
      const breadcrumbLink = breadcrumb?.querySelector('a[href]');
      const currentBreadcrumb = breadcrumb?.querySelector('[aria-current="page"]');
      const topicDirectory = document.querySelector('.topic-directory');
      const topicCards = Array.from(topicDirectory?.querySelectorAll('.topic-card') ?? []);
      const footerTopicLinks = Array.from(document.querySelectorAll('.footer .topic-footer-links a'));
      const footerLegalLinks = Array.from(document.querySelectorAll('.footer .legal-footer-links a'));
      const styles = (element) => {
        const style = getComputedStyle(element);
        return {
          color: style.color,
          backgroundColor: style.backgroundColor,
          textDecorationLine: style.textDecorationLine,
          outlineStyle: style.outlineStyle,
          outlineWidth: style.outlineWidth,
          outlineColor: style.outlineColor,
        };
      };
      const describeTopicLink = (element) => {
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        const textParts = Array.from(element.querySelectorAll(
          '.topic-card-label, strong, .topic-card-description, .topic-card-link',
        )).map((part) => {
          const partStyle = getComputedStyle(part);
          const partRect = part.getBoundingClientRect();
          return {
            text: (part.innerText || part.textContent || '').replace(/\\s+/g, ' ').trim(),
            visible: partStyle.display !== 'none' && partStyle.visibility !== 'hidden' &&
              Number(partStyle.opacity) > 0 && partRect.width > 0 && partRect.height > 0,
            color: partStyle.color,
          };
        });
        return {
          href: element.getAttribute('href'),
          label: (element.getAttribute('aria-label') || element.innerText || element.textContent || '')
            .replace(/\\s+/g, ' ').trim(),
          visible: style.display !== 'none' && style.visibility !== 'hidden' &&
            Number(style.opacity) > 0 && rect.width > 0 && rect.height > 0,
          color: style.color,
          backgroundColor: style.backgroundColor,
          borderColor: style.borderTopColor,
          borderWidth: style.borderTopWidth,
          textDecorationLine: style.textDecorationLine,
          textParts,
        };
      };
      const focusAndDescribe = (element) => {
        element.focus();
        const style = getComputedStyle(element);
        const details = describeTopicLink(element);
        return {
          ...details,
          focusVisible: element.matches(':focus-visible'),
          outlineStyle: style.outlineStyle,
          outlineWidth: style.outlineWidth,
          outlineColor: style.outlineColor,
        };
      };
      const homepageHeaderLinks = homeHeaderLinks.map(focusAndDescribe);
      const homepageNavigationLinks = homeNavigationLinks.map(focusAndDescribe);
      const homepageActions = homeActions.map(focusAndDescribe);
      navLink?.focus();
      const navFocusVisible = Boolean(navLink?.matches(':focus-visible'));
      const navFocus = navLink ? styles(navLink) : null;
      currentNav?.focus();
      const currentNavFocusVisible = Boolean(currentNav?.matches(':focus-visible'));
      const currentNavFocus = currentNav ? styles(currentNav) : null;
      breadcrumbLink?.focus();
      const breadcrumbFocusVisible = Boolean(breadcrumbLink?.matches(':focus-visible'));
      const breadcrumbFocus = breadcrumbLink ? styles(breadcrumbLink) : null;
      document.documentElement.style.scrollBehavior = 'auto';
      const homepageTopicCardFocus = topicCards.map(focusAndDescribe);
      const homepageFooterTopicLinkFocus = footerTopicLinks.map(focusAndDescribe);
      const homepageFooterLegalLinkFocus = footerLegalLinks.map(focusAndDescribe);
      return {
        forcedColorsActive: matchMedia('(forced-colors: active)').matches,
        homepageHeaderLinks,
        homepageNavigationLinks,
        homepageActions,
        navVisible: Boolean(nav && nav.getBoundingClientRect().width > 0),
        navLink: navLink ? styles(navLink) : null,
        currentNav: currentNav ? styles(currentNav) : null,
        currentBreadcrumb: currentBreadcrumb ? styles(currentBreadcrumb) : null,
        navFocusVisible,
        navFocus,
        currentNavFocusVisible,
        currentNavFocus,
        breadcrumbFocusVisible,
        breadcrumbFocus,
        homepageTopicDirectoryVisible: Boolean(topicDirectory && topicDirectory.getBoundingClientRect().width > 0),
        homepageTopicCards: topicCards.map(describeTopicLink),
        homepageFooterTopicLinks: footerTopicLinks.map(describeTopicLink),
        homepageFooterLegalLinks: footerLegalLinks.map(describeTopicLink),
        homepageTopicCardFocus,
        homepageFooterTopicLinkFocus,
        homepageFooterLegalLinkFocus,
      };
    })()`,
    returnByValue: true,
  });
  if (!response.result?.value) {
    throw new Error(
      response.exceptionDetails?.exception?.description ??
        response.exceptionDetails?.text ??
        'Chromium konnte den erzwungenen Farbmodus nicht auswerten.',
    );
  }
  return response.result.value;
}

function assertPageLayout(page, viewport, result) {
  const issues = [];
  if (result.viewportWidth !== viewport.width) issues.push(`Viewport ist ${result.viewportWidth}px statt ${viewport.width}px breit`);
  if (result.viewportHeight !== viewport.height) issues.push(`Viewport ist ${result.viewportHeight}px statt ${viewport.height}px hoch`);
  if (result.documentWidth > viewport.width + 1) issues.push(`Seitenbreite ${result.documentWidth}px verursacht horizontales Scrollen`);
  if (result.headerOverlaps.length > 0) issues.push('Elemente in der Kopfzeile überlappen sich');
  if (result.zoomActions.some((action) => !action.insideViewport || !action.contentFits)) {
    issues.push('Mindestens eine Aktion liegt außerhalb des sichtbaren Bereichs oder ihr Text wird abgeschnitten');
  }
  if (result.homepage) {
    if (!result.homepageHeadingVisible) issues.push('Überschrift der Startseite fehlt oder ist nicht sichtbar');
    if (!result.homepageLogoVisible) issues.push('Logo der Startseite fehlt oder ist nicht sichtbar');
    if (!result.homepageNavigationVisible || result.homepageNavigationLinks !== 4) {
      issues.push('Startseiten-Navigation ist nicht vollständig sichtbar');
    }
    if (result.homepageActionsVisible.length !== 3 || result.homepageActionsVisible.includes(false)) {
      issues.push('Mindestens eine Aktion der Startseite fehlt oder ist nicht sichtbar');
    }
    if (result.homepageLandmarks.length !== 3 || result.homepageLandmarks.some((landmark) =>
      !landmark.present || !landmark.insideViewport || landmark.contentFits === false
    )) {
      issues.push('Kopf-, Haupt- oder Fußbereich der Startseite ist nicht vollständig im Viewport');
    }
    if (result.homepageTopicLinks !== 3 || result.homepageTopicCards.some((card) =>
      !card.visible || !card.hasLink || !card.text || !card.contentFits
    )) {
      issues.push('Mindestens eine Themenkarte der Startseite fehlt, ist abgeschnitten oder nicht verlinkt');
    }
    if (!result.homepageSkipLinkFocused?.active || !result.homepageSkipLinkFocused.visible ||
      !result.homepageSkipLinkFocused.insideViewport
    ) {
      issues.push('Sprunglink ist beim Tastaturfokus nicht sichtbar');
    }
    if (result.homepageFocused.length !== 14 || result.homepageFocused.some((target) =>
      !target.hasLink || !target.active || !target.visible || !target.insideViewport ||
      !target.contentFits
    )) {
      issues.push('Mindestens ein Aktions- oder Themenlink der Startseite lässt sich nicht sichtbar fokussieren');
    }
    if (result.keyboardTopicLinksChecked) {
      const expectedPaths = seoTopicPages.map((topic) => topic.path);
      if (result.keyboardTopicLinks.length !== expectedPaths.length * 2) {
        issues.push('Nicht alle Themen- und Footerlinks werden mit der Tab-Taste erreicht');
      }
      for (const group of ['directory', 'footer']) {
        for (const expectedPath of expectedPaths) {
          const link = result.keyboardTopicLinks.find((target) =>
            target.group === group && target.href === expectedPath
          );
          if (
            !link || !link.hasLink || !link.accessibleName || !link.visibleText ||
            !link.visible || !link.insideViewport || !link.contentFits || !link.focusRingVisible
          ) {
            issues.push(`Themenlink ${expectedPath} in ${group} ist nicht gut lesbar oder per Tastatur sichtbar`);
          }
        }
      }
    }
  } else {
    if (!result.navigationVisible || result.navigationLinks.length !== 3) issues.push('Themen-Navigation ist nicht vollständig sichtbar');
    if (result.navigationLinksInitiallyVisible.length !== 3 || result.navigationLinksInitiallyVisible.includes(false)) {
      issues.push('Mindestens ein Themenlink ist im Ausgangszustand abgeschnitten');
    }
    if (result.navigationLinks.some((link) => !link.visible || !link.active || !link.insideNavigation)) {
      issues.push('Mindestens ein Themenlink lässt sich nicht sichtbar fokussieren');
    }
    if (result.keyboardTopicNavigationChecked) {
      if (!viewport.allowVerticalScrolling && !result.headingInitiallyInsideViewport) {
        issues.push('Themenüberschrift liegt beim ersten Laden nicht im sichtbaren Viewport');
      }
      const expectedPaths = seoTopicPages.map((topic) => topic.path);
      if (result.keyboardTopicNavigation.length !== expectedPaths.length) {
        issues.push('Nicht alle Links der Themennavigation werden mit der Tab-Taste erreicht');
      }
      for (const expectedPath of expectedPaths) {
        const link = result.keyboardTopicNavigation.find((target) => target.href === expectedPath);
        if (
          !link || !link.hasLink || !link.accessibleName || !link.visible ||
          !link.insideViewport || !link.insideNavigation || !link.contentFits ||
          !link.focusRingVisible
        ) {
          issues.push(`Themenlink ${expectedPath} ist bei Tastaturnavigation nicht vollständig sichtbar`);
        }
      }
      const expectedPageTargets = [
        { kind: 'home-cta', href: '/' },
        { kind: 'breadcrumb', href: '/' },
        ...seoTopicPages
          .filter((topic) => topic.path !== page.path)
          .map((topic) => ({ kind: 'related', href: topic.path })),
        { kind: 'footer-home', href: '/' },
      ];
      if (result.keyboardTopicPageTargets.length !== expectedPageTargets.length) {
        issues.push('Nicht alle Aktions-, Brotkrumen- und Weiterlesen-Links werden mit der Tab-Taste erreicht');
      }
      for (const expectedTarget of expectedPageTargets) {
        const target = result.keyboardTopicPageTargets.find((candidate) =>
          candidate.kind === expectedTarget.kind && candidate.href === expectedTarget.href
        );
        if (
          !target || !target.accessibleName || !target.visible ||
          !(viewport.allowVerticalScrolling ? target.intersectsViewport : target.insideViewport) ||
          !target.contentFits || !target.focusRingVisible
        ) {
          issues.push(`Das Tastaturziel ${expectedTarget.kind} ${expectedTarget.href} ist nicht sichtbar oder lesbar`);
        }
      }
    }
    if (!result.navigationCurrentPage) issues.push('Aktuelle Seite ist in der Navigation nicht markiert');
    if (!result.breadcrumbVisible || !result.breadcrumbCurrentPage) issues.push('Breadcrumb oder aktuelle Seite fehlt');
    if (result.navigationCurrentPage !== result.breadcrumbCurrentPage) {
      issues.push('Navigation und Breadcrumb markieren unterschiedliche Seiten');
    }
    if (result.topicSkipLinkChecked) {
      const skipLink = result.topicSkipLinkFocus;
      if (
        !skipLink?.active || !skipLink.visible || !skipLink.focusVisible ||
        !skipLink.outlineVisible || !skipLink.insideViewport ||
        !skipLink.ringInsideViewport || !skipLink.contentFits || skipLink.clippedBy.length > 0
      ) {
        issues.push('Sprunglink ist beim ersten Tastaturfokus nicht sichtbar oder abgeschnitten');
      }
      const activation = result.topicSkipLinkActivation;
      if (
        activation?.hash !== '#main-content' || !activation.mainFocused ||
        !activation.mainVisible || !activation.headingVisible || !activation.headingBelowHeader
      ) {
        issues.push('Sprunglink führt nicht sichtbar zum Hauptinhalt unterhalb des Kopfbereichs');
      }
    }
    if (
      !result.headingVisible || !result.headingText ||
      (!viewport.allowVerticalScrolling && !result.headingInsideViewport)
    ) {
      issues.push('Hauptüberschrift ist nicht sichtbar oder passt nicht in den Bildschirm');
    }
    if (
      !result.relatedHeadingVisible ||
      (!viewport.allowVerticalScrolling && !result.relatedHeadingInsideViewport) ||
      result.cardCount !== 2
    ) {
      issues.push('Themenkarten oder deren Überschrift fehlen oder sind abgeschnitten');
    }
    if (result.cards.some((card) => !card.visible || !card.hasLink || !card.text || !card.contentFits)) {
      issues.push('Mindestens eine Themenkarte ist unsichtbar oder nicht verlinkt');
    }
    if (
      viewport.width > viewport.height &&
      [568, 667].includes(viewport.width)
    ) {
      if (result.touchTargets.length !== 5) {
        issues.push(`Erwartet wurden fünf Touch-Ziele für Navigation, Breadcrumb und Fußzeile, gemessen wurden ${result.touchTargets.length}`);
      }
      for (const target of result.touchTargets) {
        if (!target.visible || !target.href || !target.label || target.width < 44 || target.height < 44) {
          issues.push(
            `Touch-Ziel „${target.label || target.kind}“ (${target.width}×${target.height} px) ` +
              `ist kleiner als 44×44 px oder nicht sichtbar/verlinkt`,
          );
        }
      }
    }
  }
  if (result.offscreenMainElements.length > 0) issues.push('Inhaltsbereiche ragen aus dem Bildschirm heraus');
  if (result.offscreenControls.length > 0) issues.push('Logo oder Bedienelemente ragen aus dem Bildschirm heraus');
  if (result.clippingText.length > 0) issues.push('Text wird am Bildschirmrand oder durch einen Container abgeschnitten');
  if (result.clippedElements.length > 0) issues.push('Inhalte werden durch einen Container abgeschnitten');
  if (!result.homepage && result.focused.some((target) =>
    !target.present || !target.hasLink || !target.active || !target.visible ||
    !(viewport.allowVerticalScrolling ? target.intersectsViewport : target.insideViewport)
  )) {
    issues.push('Breadcrumb, Startseiten- oder Kartenlink ist nicht sichtbar fokussierbar');
  }
  assert.deepEqual(
    issues,
    [],
    `${page.path} bei ${viewport.label}: ${issues.join('; ')}\n${JSON.stringify(result, null, 2)}`,
  );
}

function assertVisibilityGuardsRejectBadTargets(page, viewport, result) {
  if (!result.keyboardTopicNavigationChecked) return;

  // Negative controls ensure hidden, off-screen, or clipped targets still fail.
  const assertRejected = (badResult, expectedMessage, description) => {
    assert.throws(
      () => assertPageLayout(page, viewport, badResult),
      (error) => error.message.includes(expectedMessage),
      description,
    );
  };
  const withBadNavigationLink = (property) => ({
    ...result,
    keyboardTopicNavigation: result.keyboardTopicNavigation.map((link, index) =>
      index === 0 ? { ...link, [property]: false } : link
    ),
  });

  if (result.topicSkipLinkChecked) {
    const skipLinkFailure = 'Sprunglink ist beim ersten Tastaturfokus nicht sichtbar oder abgeschnitten';
    assertRejected(
      {
        ...result,
        topicSkipLinkFocus: { ...result.topicSkipLinkFocus, visible: false },
      },
      skipLinkFailure,
      'Ein versteckter Sprunglink muss den Browsercheck fehlschlagen lassen.',
    );
    assertRejected(
      {
        ...result,
        topicSkipLinkFocus: { ...result.topicSkipLinkFocus, clippedBy: ['topic-shell'] },
      },
      skipLinkFailure,
      'Ein abgeschnittener Sprunglink muss den Browsercheck fehlschlagen lassen.',
    );
    assertRejected(
      {
        ...result,
        topicSkipLinkActivation: {
          ...result.topicSkipLinkActivation,
          headingBelowHeader: false,
        },
      },
      'Sprunglink führt nicht sichtbar zum Hauptinhalt',
      'Ein durch den Kopfbereich verdeckter Hauptinhalt muss den Browsercheck fehlschlagen lassen.',
    );
  }

  if (!viewport.allowVerticalScrolling) {
    assertRejected(
      { ...result, headingInitiallyInsideViewport: false },
      'Themenüberschrift liegt beim ersten Laden nicht im sichtbaren Viewport',
      'Eine außerhalb des Viewports liegende Themenseiten-Überschrift muss den Check fehlschlagen lassen.',
    );
  }
  assertRejected(
    withBadNavigationLink('visible'),
    'bei Tastaturnavigation nicht vollständig sichtbar',
    'Ein unsichtbarer, fokussierter Themenlink muss den Check fehlschlagen lassen.',
  );
  assertRejected(
    withBadNavigationLink('insideViewport'),
    'bei Tastaturnavigation nicht vollständig sichtbar',
    'Ein außerhalb des Viewports fokussierter Themenlink muss den Check fehlschlagen lassen.',
  );
  assertRejected(
    withBadNavigationLink('contentFits'),
    'bei Tastaturnavigation nicht vollständig sichtbar',
    'Ein abgeschnittener, fokussierter Themenlink muss den Check fehlschlagen lassen.',
  );
}

function assertForcedColors(page, result) {
  const issues = [];
  const isOpaque = (value) => value && value !== 'transparent' && value !== 'rgba(0, 0, 0, 0)';
  const hasFocusOutline = (focusVisible, style) =>
    focusVisible
    && style?.outlineStyle === 'solid'
    && Number.parseFloat(style.outlineWidth) >= 3
    && isOpaque(style.outlineColor);

  if (!result.forcedColorsActive) issues.push('forced-colors: active wurde nicht aktiviert');
  if (page.path === '/') {
    const expectedPaths = seoTopicPages.map((topic) => topic.path);
    if (result.homepageHeaderLinks.length < 2 || result.homepageHeaderLinks.some((link) =>
      !link.visible || !link.href || !link.label ||
      !hasFocusOutline(link.focusVisible, link)
    )) {
      issues.push('Kopfzeilenlinks der Startseite sind nicht sichtbar oder nicht klar fokussierbar');
    }
    if (
      result.homepageNavigationLinks.length === 0 ||
      result.homepageNavigationLinks.some((link) =>
        !link.visible || !link.label || !isOpaque(link.color) ||
        !link.textDecorationLine.includes('underline') ||
        !hasFocusOutline(link.focusVisible, link)
      )
    ) {
      issues.push('Hauptnavigation der Startseite ist im Kontrastmodus nicht sichtbar oder fokussierbar');
    }
    if (
      result.homepageActions.length < 3 ||
      result.homepageActions.some((action) =>
        !action.visible || !action.href || !action.label ||
        !isOpaque(action.color) || !isOpaque(action.backgroundColor) ||
        action.color === action.backgroundColor ||
        !isOpaque(action.borderColor) || Number.parseFloat(action.borderWidth) < 1 ||
        !action.textDecorationLine.includes('underline') ||
        !hasFocusOutline(action.focusVisible, action)
      )
    ) {
      issues.push('Kopfzeilen- oder Hauptaktionen der Startseite sind nicht gut erkennbar oder fokussierbar');
    }
    if (!result.homepageTopicDirectoryVisible || result.homepageTopicCards.length !== expectedPaths.length) {
      issues.push('Themenbereich der Startseite fehlt oder zeigt nicht alle Karten');
    }
    for (const expectedPath of expectedPaths) {
      const card = result.homepageTopicCards.find((link) => link.href === expectedPath);
      if (
        !card || !card.visible || !card.label || !isOpaque(card.color) ||
        !isOpaque(card.backgroundColor) || card.color === card.backgroundColor ||
        !isOpaque(card.borderColor) || Number.parseFloat(card.borderWidth) < 1 ||
        !card.textDecorationLine.includes('underline') ||
        card.textParts.length !== 4 || card.textParts.some((part) =>
          !part.visible || !part.text || !isOpaque(part.color) || part.color === card.backgroundColor
        )
      ) {
        issues.push(`Themenkarte ${expectedPath} ist im Kontrastmodus nicht gut erkennbar`);
      }
    }
    if (result.homepageFooterTopicLinks.length !== expectedPaths.length) {
      issues.push('Footer zeigt nicht alle Themenlinks');
    }
    for (const expectedPath of expectedPaths) {
      const link = result.homepageFooterTopicLinks.find((target) => target.href === expectedPath);
      if (!link || !link.visible || !link.label || !isOpaque(link.color) ||
        !link.textDecorationLine.includes('underline')
      ) {
        issues.push(`Footerlink ${expectedPath} ist im Kontrastmodus nicht gut erkennbar`);
      }
    }
    if (result.homepageFooterLegalLinks.length !== 2) {
      issues.push('Footer zeigt nicht alle rechtlichen Links');
    }
    for (const link of result.homepageFooterLegalLinks) {
      if (!link.visible || !link.label || !isOpaque(link.color) ||
        !link.textDecorationLine.includes('underline')
      ) {
        issues.push(`Rechtlicher Footerlink ${link.href} ist im Kontrastmodus nicht gut erkennbar`);
      }
    }
    for (const [group, targets] of [
      ['Themenkarte', result.homepageTopicCardFocus],
      ['Footer-Themenlink', result.homepageFooterTopicLinkFocus],
      ['rechtlicher Footerlink', result.homepageFooterLegalLinkFocus],
    ]) {
      if (targets.length === 0 || targets.some((target) =>
        !hasFocusOutline(target.focusVisible, target)
      )) {
        issues.push(`Fokusrahmen für mindestens einen ${group} ist nicht sichtbar`);
      }
    }
  } else {
    if (!result.navVisible || !result.navLink) issues.push('Themennavigation ist nicht sichtbar');
    if (!result.navLink?.textDecorationLine.includes('underline')) {
      issues.push('Links der Themennavigation sind nicht zusätzlich unterstrichen');
    }
    if (
      !isOpaque(result.currentNav?.backgroundColor)
      || result.currentNav?.color === result.currentNav?.backgroundColor
      || !result.currentNav?.textDecorationLine.includes('underline')
    ) {
      issues.push('Aktueller Themenlink ist nicht deutlich vom übrigen Linktext unterscheidbar');
    }
    if (
      !isOpaque(result.currentBreadcrumb?.backgroundColor)
      || result.currentBreadcrumb?.color === result.currentBreadcrumb?.backgroundColor
    ) {
      issues.push('Aktuelle Seite in der Brotkrumennavigation ist nicht deutlich markiert');
    }
    if (!hasFocusOutline(result.navFocusVisible, result.navFocus)) {
      issues.push('Fokusrahmen der Themennavigation ist nicht sichtbar');
    }
    if (!hasFocusOutline(result.currentNavFocusVisible, result.currentNavFocus)) {
      issues.push('Fokusrahmen des aktuellen Themenlinks ist nicht sichtbar');
    }
    if (!hasFocusOutline(result.breadcrumbFocusVisible, result.breadcrumbFocus)) {
      issues.push('Fokusrahmen des Brotkrumenlinks ist nicht sichtbar');
    }
  }

  assert.deepEqual(
    issues,
    [],
    `${page.path} im Windows-Kontrastmodus: ${issues.join('; ')}\n${JSON.stringify(result, null, 2)}`,
  );
}

async function getFontComparisonSnapshot(send, selectors) {
  const response = await send('Runtime.evaluate', {
    expression: `(() => {
      const selectors = ${JSON.stringify(selectors)};
      const regions = Object.fromEntries(Object.entries(selectors).map(([name, selectorList]) => {
        const elements = selectorList.flatMap((selector) =>
          Array.from(document.querySelectorAll(selector))
        );
        const bounds = elements.map((element) => {
          const rect = element.getBoundingClientRect();
          return {
            left: rect.left,
            top: rect.top,
            right: rect.right,
            bottom: rect.bottom,
          };
        }).filter((rect) =>
          rect.right > 0 && rect.bottom > 0 &&
          rect.left < innerWidth && rect.top < innerHeight
        );
        return [name, bounds];
      }));
      return {
        regions,
        loadedFamilies: Array.from(document.fonts)
          .filter((font) => font.status === 'loaded')
          .map((font) => font.family.replace(/["']/g, '').trim()),
      };
    })()`,
    returnByValue: true,
  });
  if (!response.result?.value) {
    throw new Error(
      response.exceptionDetails?.exception?.description ??
        response.exceptionDetails?.text ??
        'Chromium konnte die Fontvergleichsbereiche nicht ermitteln.',
    );
  }
  return response.result.value;
}

async function prepareScreenshot(send) {
  await send('Runtime.evaluate', {
    expression: `(() => {
      const style = document.createElement('style');
      style.textContent = \`*, *::before, *::after {
        animation: none !important;
        transition: none !important;
        caret-color: transparent !important;
      }\`;
      document.head.append(style);
      window.scrollTo(0, 0);
    })()`,
    returnByValue: true,
  });
  await delay(50);
}

async function captureScreenshot(send, filePath) {
  const result = await send('Page.captureScreenshot', {
    format: 'png',
    fromSurface: true,
    captureBeyondViewport: false,
  });
  await writeFile(filePath, Buffer.from(result.data, 'base64'));
  return result.data;
}

async function compareFontScreenshots(send, webFontImage, fallbackImage, webFontRegions, fallbackRegions) {
  const response = await send('Runtime.evaluate', {
    expression: `(() => new Promise((resolve, reject) => {
      const webFontImage = new Image();
      const fallbackImage = new Image();
      const webFontData = ${JSON.stringify(webFontImage)};
      const fallbackData = ${JSON.stringify(fallbackImage)};
      const regionSets = ${JSON.stringify({
        webFont: webFontRegions,
        fallback: fallbackRegions,
      })};
      let loaded = 0;
      const fail = () => reject(new Error('Chromium konnte ein Vergleichsbild nicht laden.'));
      const ready = () => {
        loaded += 1;
        if (loaded !== 2) return;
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

        for (const name of Object.keys(regionSets.webFont)) {
          const rectangles = [
            ...regionSets.webFont[name],
            ...regionSets.fallback[name],
          ];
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
            webFontSize: size(regionSets.webFont[name]),
            fallbackSize: size(regionSets.fallback[name]),
          };
        }
        resolve({
          screenshotSize: { width: canvas.width, height: canvas.height },
          measurements,
        });
      };
      webFontImage.onload = ready;
      fallbackImage.onload = ready;
      webFontImage.onerror = fail;
      fallbackImage.onerror = fail;
      webFontImage.src = 'data:image/png;base64,' + webFontData;
      fallbackImage.src = 'data:image/png;base64,' + fallbackData;
    }))()`,
    awaitPromise: true,
    returnByValue: true,
  });
  if (!response.result?.value) {
    throw new Error(
      response.exceptionDetails?.exception?.description ??
        response.exceptionDetails?.text ??
        'Chromium konnte den Font-Bildvergleich nicht ausführen.',
    );
  }
  return response.result.value;
}

function fontComparisonSelectors(page) {
  if (page.path === '/') {
    return {
      Überschrift: ['.hero h1'],
      Navigation: ['.home-topbar .nav-links', '.home-topbar .nav-cta'],
      Schaltflächen: ['.hero-actions a'],
    };
  }
  return {
    Überschrift: ['.topic-hero h1', '.legal-article h1'],
    Navigation: ['nav[aria-label="CupCal-Themen"]', '.topbar .nav-cta'],
    Schaltflächen: ['.topic-store-ctas a', '.topic-related .topic-card-link', '.legal-action'],
  };
}

const fontComparisonViewports = [...viewports, ...desktopFontComparisonViewports];

function assertFontComparisonLayout(page, viewport, result, snapshot) {
  if (viewport.width < 1200) {
    assertPageLayout(page, viewport, result);
    return;
  }

  const issues = [];
  if (
    result.viewportWidth < 1200 ||
    result.viewportWidth > viewport.width ||
    viewport.width - result.viewportWidth > 32 ||
    result.viewportHeight !== viewport.height
  ) {
    issues.push('Gemessener CSS-Viewport weicht unerwartet von der Desktopgröße ab');
  }
  if (result.documentWidth > viewport.width + 1) {
    issues.push('Seiteninhalt verursacht horizontales Scrollen');
  }
  if (result.headerOverlaps.length > 0) issues.push('Elemente in der Kopfzeile überlappen sich');
  if (result.offscreenMainElements.length > 0) issues.push('Hauptinhalte ragen seitlich aus dem Viewport heraus');
  if (result.offscreenControls.length > 0) issues.push('Bedienelemente ragen seitlich aus dem Viewport heraus');
  if (result.clippingText.length > 0) issues.push('Text wird seitlich abgeschnitten');
  if (result.clippedElements.length > 0) issues.push('Inhalte werden durch einen Container abgeschnitten');
  for (const region of ['Überschrift', 'Navigation', 'Schaltflächen']) {
    const bounds = snapshot.regions[region] ?? [];
    if (!bounds.length) {
      issues.push(`Vergleichsbereich „${region}“ ist im Desktopausschnitt nicht sichtbar`);
      continue;
    }
    if (bounds.some((rect) =>
      rect.left < -1 || rect.right > result.viewportWidth + 1 ||
      rect.top < -1 || rect.bottom > result.viewportHeight + 1
    )) {
      issues.push(`Vergleichsbereich „${region}“ ragt aus dem Desktopausschnitt heraus`);
    }
  }
  assert.deepEqual(
    issues,
    [],
    `${page.path} bei ${viewport.label}: ${issues.join('; ')}\n` +
      `Messung: ${JSON.stringify(result, null, 2)}\n` +
      `Vergleichsbereiche: ${JSON.stringify(snapshot.regions, null, 2)}`,
  );
}

function comparisonName(page, viewport) {
  const pageName = page.path === '/'
    ? 'startseite'
    : page.path.replace(/^\/|\/$/g, '').replaceAll('/', '-');
  return `${pageName}-${viewport.width}x${viewport.height}`;
}

async function runFontComparison(devTools, baseUrl, pages, outputDirectory, comparisonViewports) {
  const { send } = devTools;
  const results = [];
  const successfulResponses = devTools.getSuccessfulWebFontResponses;
  const blockedFailures = devTools.getBlockedWebFontFailures;
  await rm(outputDirectory, { recursive: true, force: true });
  await mkdir(outputDirectory, { recursive: true });
  await send('Network.setCacheDisabled', { cacheDisabled: true });

  for (const page of pages) {
    const selectors = fontComparisonSelectors(page);
    for (const viewport of comparisonViewports) {
      const name = comparisonName(page, viewport);
      await configureViewport(send, viewport);
      await send('Network.setBlockedURLs', { urls: [] });
      await send('Network.clearBrowserCache');
      const successfulBefore = successfulResponses().length;
      await send('Page.navigate', { url: new URL(page.path, baseUrl).href });
      await waitForPage(send);
      await prepareScreenshot(send);
      const webFontSnapshot = await getFontComparisonSnapshot(send, selectors);
      for (const family of ['DM Sans', 'Barlow Condensed']) {
        assert.ok(
          webFontSnapshot.loadedFamilies.some((loaded) => loaded.toLowerCase() === family.toLowerCase()),
          `${page.path} bei ${viewport.label}: Webfont „${family}“ wurde nicht geladen; ` +
            'der Bildvergleich braucht eine bestätigte Webfont-Aufnahme.',
        );
      }
      const webFontPath = path.join(outputDirectory, `${name}-webfonts.png`);
      const webFontImage = await captureScreenshot(send, webFontPath);
      const webFontLayout = await inspectPage(send, page.path);
      assertFontComparisonLayout(page, viewport, webFontLayout, webFontSnapshot);
      assert.ok(
        successfulResponses().length > successfulBefore,
        `${page.path} bei ${viewport.label}: Kein erfolgreicher Google-Font-Abruf im Webfont-Lauf.`,
      );

      const blockedBefore = blockedFailures().length;
      await send('Network.setBlockedURLs', {
        urls: ['https://fonts.googleapis.com/*', 'https://fonts.gstatic.com/*'],
      });
      await send('Network.clearBrowserCache');
      await send('Page.navigate', { url: new URL(page.path, baseUrl).href });
      await waitForPage(send);
      await prepareScreenshot(send);
      const fallbackSnapshot = await getFontComparisonSnapshot(send, selectors);
      const fallbackPath = path.join(outputDirectory, `${name}-fallback.png`);
      const fallbackImage = await captureScreenshot(send, fallbackPath);
      const fallbackLayout = await inspectPage(send, page.path);
      assertFontComparisonLayout(page, viewport, fallbackLayout, fallbackSnapshot);
      assert.ok(
        blockedFailures().length > blockedBefore,
        `${page.path} bei ${viewport.label}: Die Webfont-Anfragen wurden im Fallback-Lauf nicht blockiert.`,
      );

      const comparison = await compareFontScreenshots(
        send,
        webFontImage,
        fallbackImage,
        webFontSnapshot.regions,
        fallbackSnapshot.regions,
      );
      const result = {
        page: page.path,
        viewport: { width: viewport.width, height: viewport.height, label: viewport.label },
        measuredViewport: {
          width: webFontLayout.viewportWidth,
          height: webFontLayout.viewportHeight,
        },
        screenshots: {
          webFonts: path.relative(projectRoot, webFontPath),
          fallback: path.relative(projectRoot, fallbackPath),
        },
        ...comparison,
      };
      results.push(result);
      const differences = Object.entries(comparison.measurements)
        .filter(([, measurement]) => measurement.compared && measurement.changedPercent >= 0.5)
        .map(([region, measurement]) => `${region} ${measurement.changedPercent}%`)
        .join(', ');
      console.log(
        `${page.path} · ${viewport.label}: ` +
          (differences ? `sichtbare Fontabweichungen: ${differences}` : 'keine auffälligen Pixelabweichungen') +
          ' (Maßänderungen werden nur berichtet, nicht als Vergleichsfehler gewertet).',
      );
    }
  }

  const reportPath = path.join(outputDirectory, 'report.json');
  await writeFile(reportPath, `${JSON.stringify({
    generatedAt: new Date().toISOString(),
    threshold: {
      changedPixelChannelDelta: 32,
      reportedAtOrAbovePercent: 0.5,
      layoutMetricDifferencesAreFailures: false,
    },
    results,
  }, null, 2)}\n`);
  await send('Network.setBlockedURLs', { urls: [] });
  console.log(
    `Fontvergleich abgeschlossen: ${results.length} Ansichten. ` +
      `Screenshots und Bericht: ${path.relative(projectRoot, outputDirectory)}.`,
  );
}

async function run() {
  const blockWebFonts = process.argv.includes('--block-web-fonts');
  const compareFonts = process.argv.includes('--compare-fonts');
  const includeDesktopFontComparison = process.argv.includes('--with-desktop');
  const desktopOnlyComparison = process.argv.includes('--desktop-only');
  assert.ok(!(blockWebFonts && compareFonts), 'Nutze entweder --block-web-fonts oder --compare-fonts, nicht beides.');
  assert.ok(!includeDesktopFontComparison || compareFonts, 'Nutze --with-desktop nur zusammen mit --compare-fonts.');
  assert.ok(
    !desktopOnlyComparison || (compareFonts && includeDesktopFontComparison),
    'Nutze --desktop-only zusammen mit --compare-fonts und --with-desktop.',
  );
  const html = await readFile(path.join(publicRoot, 'index.html'), 'utf8').catch(() => {
    throw new Error('Kein Produktionsbuild gefunden. Führe zuerst „pnpm run build“ aus.');
  });
  const assetReference = html.match(/(?:src|href)=["']([^"']*\/assets\/[^"']+)["']/)?.[1];
  assert.ok(assetReference, 'Der Produktionsbuild enthält keinen CSS- oder JavaScript-Assetpfad.');
  const assetPath = new URL(assetReference, 'http://localhost/').pathname;
  const assetBasePath = assetPath.slice(0, assetPath.lastIndexOf('/assets/')) || '/';
  const server = createStaticServer({ root: publicRoot, basePath: assetBasePath });
  let browser;
  let devTools;

  try {
    const baseUrl = await listenOnEphemeralPort(server);
    browser = await startChromium();
    devTools = connectToDevTools(browser.pageTarget.webSocketDebuggerUrl);
    await devTools.ready;
    await devTools.send('Page.enable');
    await devTools.send('Runtime.enable');
    await devTools.send('Network.enable');
    const pages = [{ path: '/', title: 'Startseite' }, ...seoTopicPages];
    if (compareFonts) {
      await runFontComparison(
        devTools,
        baseUrl,
        pages,
        path.join(projectRoot, '../../generated-artifacts/cupcal-font-comparison'),
        desktopOnlyComparison
          ? desktopFontComparisonViewports
          : includeDesktopFontComparison
            ? [...viewports, ...desktopFontComparisonViewports]
            : viewports,
      );
      return;
    }
    if (blockWebFonts) {
      await devTools.send('Network.setBlockedURLs', {
        urls: ['https://fonts.googleapis.com/*', 'https://fonts.gstatic.com/*'],
      });
      console.log('Externe Webfonts blockiert (fonts.googleapis.com und fonts.gstatic.com).');
    }

    for (const page of pages) {
      for (const viewport of viewports) {
        await configureViewport(devTools.send, viewport);
        await devTools.navigate(new URL(page.path, baseUrl).href);
        await waitForPage(devTools.send);
        const result = await inspectPage(devTools.send, page.path, {
          checkKeyboardTopicLinks: page.path === '/' && viewport.width <= 360 && viewport.height >= 800,
          checkKeyboardTopicNavigation: page.path !== '/' &&
            viewport.width <= 360 && viewport.height >= 800,
          checkKeyboardTopicSkipLink: page.path !== '/' &&
            [320, 360].includes(viewport.width) && viewport.height >= 800,
        });
        assertPageLayout(page, viewport, result);
        if (result.keyboardTopicNavigationChecked) {
          assertVisibilityGuardsRejectBadTargets(page, viewport, result);
        }
        console.log(
          `${page.path} · ${viewport.label}: Inhalte, Logos und Bedienelemente sichtbar; kein Seitenüberlauf.`,
        );
        if (
          page.path !== '/' &&
          viewport.width > viewport.height &&
          [568, 667].includes(viewport.width)
        ) {
          const measuredTargets = result.touchTargets
            .map((target) => `${target.kind} „${target.label}“ ${target.width}×${target.height}`)
            .join(', ');
          console.log(`${page.path} · ${viewport.label}: Touch-Ziele geprüft: ${measuredTargets}.`);
        }
      }
      await configureViewport(devTools.send, { width: 1280, height: 900, mobile: false });
      await devTools.navigate(new URL(page.path, baseUrl).href);
      await waitForPage(devTools.send);
      const forcedColorsResult = await inspectForcedColors(devTools.send);
      assertForcedColors(page, forcedColorsResult);
      await devTools.send('Emulation.setEmulatedMedia', { features: [] });
      console.log(`${page.path} · Windows-Kontrastmodus: Links, Beschriftungen und Fokus sichtbar.`);
    }
    await checkKeyboardTopicLinkActivations(devTools, baseUrl, seoTopicPages[0]);
    const legalTestPages = [...legalPages, deletionConfirmationPage];
    const legalViewport = {
      label: '400 % Browserzoom (320 CSS-Pixel, fest emuliert)',
      width: 320,
      height: 844,
      mobile: true,
    };
    for (const page of legalTestPages) {
      await configureViewport(devTools.send, legalViewport);
      await devTools.navigate(new URL(page.path, baseUrl).href);
      await waitForPage(devTools.send);
      const result = await inspectLegalPageAt320(devTools.send, page, legalViewport);
      console.log(
        `${page.path} · ${legalViewport.label}: Text, Links und Bedienelemente ohne ` +
          `horizontalen Überlauf oder Abschneiden; ${result.focused} Tab-Ziele sichtbar fokussierbar` +
          (result.formFields > 0 ? `; ${result.formFields} Formularfelder geprüft.` : '.'),
      );
    }
    const homepage = { path: '/', title: 'Startseite' };
    for (const viewport of [
      { label: '200 % Textgröße · 640×900', width: 640, height: 900, mobile: true },
      { label: '200 % Textgröße · 360×800', width: 360, height: 800, mobile: true },
    ]) {
      await configureViewport(devTools.send, viewport);
      await devTools.navigate(new URL(homepage.path, baseUrl).href);
      await waitForPage(devTools.send);
      await applyTextScale(devTools.send, 2);
      const result = await inspectPage(devTools.send, homepage.path);
      assertPageLayout(homepage, viewport, result);
      console.log(
        `/ · ${viewport.label}: Kopf-, Haupt- und Fußbereich ohne Überlauf oder abgeschnittene Links.`,
      );
    }
    for (const page of seoTopicPages) {
      for (const viewport of [
        {
          label: '200 % Textgröße · 568×320 Querformat',
          width: 568,
          height: 320,
          mobile: true,
          allowVerticalScrolling: true,
        },
        {
          label: '200 % Textgröße · 667×375 Querformat',
          width: 667,
          height: 375,
          mobile: true,
          allowVerticalScrolling: true,
        },
      ]) {
        await configureViewport(devTools.send, viewport);
        await devTools.navigate(new URL(page.path, baseUrl).href);
        await waitForPage(devTools.send);
        await applyTextScale(devTools.send, 2);
        const result = await inspectPage(devTools.send, page.path, {
          checkKeyboardTopicNavigation: true,
        });
        assertPageLayout(page, viewport, result);
        assertVisibilityGuardsRejectBadTargets(page, viewport, result);
        console.log(
          `${page.path} · ${viewport.label}: Text, Navigation, Breadcrumb, Karten, Fußzeile ` +
            `und Tab-Fokus ohne Überlauf oder Abschneiden.`,
        );
      }
    }
    if (blockWebFonts) {
      const blockedRequests = devTools.getBlockedWebFontFailures();
      assert.ok(
        blockedRequests.length > 0,
        'Keine externe Webfont-Anfrage wurde blockiert; der Fallback-Lauf hat die Sperre nicht bestätigt.',
      );
      console.log(`${blockedRequests.length} externe Webfont-Anfragen nachweislich blockiert.`);
    }
    console.log(
      `Layoutcheck bestanden: ${pages.length} Seiten bei ${viewports.map(({ label }) => label).join(', ')}.`,
    );
  } finally {
    devTools?.socket.close();
    if (browser) {
      await stopChromium(browser.processHandle);
      await rm(browser.userDataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 });
    }
    await closeServer(server);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run().catch((error) => {
    console.error(`Mobiler Layout-Test fehlgeschlagen: ${error.message}`);
    process.exitCode = 1;
  });
}

export { fontComparisonSelectors, fontComparisonViewports };
