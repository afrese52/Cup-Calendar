import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import test from 'node:test';
import { chromium } from 'playwright-core';

const baseUrl = process.env.CUPCAL_WEB_E2E_BASE_URL
  ?? (process.env.REPLIT_EXPO_DEV_DOMAIN
    ? `https://${process.env.REPLIT_EXPO_DEV_DOMAIN}`
    : undefined);
const chromiumExecutablePath = process.env.CUPCAL_CHROMIUM_PATH
  ?? (existsSync('/repl/tools/bin/chromium') ? '/repl/tools/bin/chromium' : undefined);

test(
  'verarbeitet Fragment-Tokens im echten Expo-Web-Routing genau einmal',
  { skip: baseUrl ? false : 'CUPCAL_WEB_E2E_BASE_URL oder REPLIT_EXPO_DEV_DOMAIN fehlt', timeout: 60_000 },
  async () => {
    const now = Math.floor(Date.now() / 1000);
    const accessToken = [
      Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url'),
      Buffer.from(JSON.stringify({
        sub: 'cupcal-web-confirmation-test-user',
        aud: 'authenticated',
        role: 'authenticated',
        email: 'web-confirmation@cupcal.invalid',
        iat: now,
        exp: now + 60 * 60,
      })).toString('base64url'),
      'browser-test-signature',
    ].join('.');
    const refreshToken = 'cupcal-web-confirmation-test-refresh';
    const callbackUrl = new URL('/auth/confirm', baseUrl);
    callbackUrl.hash = new URLSearchParams({
      access_token: accessToken,
      refresh_token: refreshToken,
      type: 'signup',
    }).toString();

    const browser = await chromium.launch({
      headless: true,
      executablePath: chromiumExecutablePath,
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    });

    try {
      const context = await browser.newContext({ ignoreHTTPSErrors: true });
      const page = await context.newPage();
      const pageErrors = [];
      let authUserRequests = 0;
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await context.addInitScript(() => {
        const originalSetItem = Storage.prototype.setItem;
        window.__cupcalAuthWrites = [];
        Storage.prototype.setItem = function setItem(key, value) {
          if (key.toLowerCase().includes('auth-token')) {
            window.__cupcalAuthWrites.push({ key, value });
          }
          return originalSetItem.call(this, key, value);
        };
      });

      await page.route('**/auth/v1/**', async (route) => {
        const requestUrl = new URL(route.request().url());
        if (requestUrl.pathname.endsWith('/auth/v1/user')) {
          authUserRequests += 1;
          assert.equal(
            route.request().headers().authorization,
            `Bearer ${accessToken}`,
            'Supabase soll genau das Zugriffstoken aus dem Fragment prüfen.',
          );
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              id: 'cupcal-web-confirmation-test-user',
              aud: 'authenticated',
              role: 'authenticated',
              email: 'web-confirmation@cupcal.invalid',
              app_metadata: { provider: 'email', providers: ['email'] },
              user_metadata: {},
              created_at: new Date(now * 1000).toISOString(),
              updated_at: new Date(now * 1000).toISOString(),
            }),
          });
          return;
        }

        await route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ message: 'Unerwarteter Auth-Endpunkt im Browser-Test.' }),
        });
      });

      await page.goto(callbackUrl.href, { waitUntil: 'domcontentloaded' });
      await page.getByText('Bestätigt', { exact: true }).waitFor({ state: 'visible' });
      await page.getByText(
        'Deine E-Mail-Adresse ist bestätigt. Du kannst CupCal jetzt verwenden.',
        { exact: true },
      ).waitFor({ state: 'visible' });

      const storedState = await page.evaluate(() => {
        const keys = Object.keys(localStorage).filter((key) => key.toLowerCase().includes('auth-token'));
        const writes = window.__cupcalAuthWrites;
        return {
          pathname: window.location.pathname,
          writes,
          sessions: keys.map((key) => ({
            key,
            value: localStorage.getItem(key),
          })),
        };
      });

      assert.equal(new URL(page.url()).pathname, '/auth/confirm');
      assert.equal(storedState.pathname, '/auth/confirm');
      assert.equal(authUserRequests, 1, 'Der Callback darf die Sitzung nur einmal prüfen.');
      assert.equal(storedState.writes.length, 1, 'Die Web-Sitzung darf nur einmal gespeichert werden.');
      assert.equal(storedState.sessions.length, 1, 'Es darf nur eine Auth-Sitzung gespeichert sein.');

      const sessionRecord = storedState.sessions[0];
      assert.ok(sessionRecord?.value, 'Die Sitzung muss in Web Storage vorliegen.');
      const storedSession = JSON.parse(sessionRecord.value);
      assert.equal(storedSession.access_token, accessToken);
      assert.equal(storedSession.refresh_token, refreshToken);
      assert.equal(storedSession.user.id, 'cupcal-web-confirmation-test-user');
      assert.deepEqual(pageErrors, []);

      await context.close();
    } finally {
      await browser.close();
    }
  },
);
