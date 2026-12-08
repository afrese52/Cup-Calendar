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

const user = {
  id: 'cupcal-import-confirmation-test-user',
  aud: 'authenticated',
  role: 'authenticated',
  email: 'import-confirmation@cupcal.invalid',
  app_metadata: { provider: 'email', providers: ['email'] },
  user_metadata: {},
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
};

function createSession() {
  const now = Math.floor(Date.now() / 1000);
  const accessToken = [
    Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url'),
    Buffer.from(JSON.stringify({
      sub: user.id,
      aud: 'authenticated',
      role: 'authenticated',
      email: user.email,
      iat: now,
      exp: now + 60 * 60,
    })).toString('base64url'),
    'browser-test-signature',
  ].join('.');

  return {
    access_token: accessToken,
    token_type: 'bearer',
    expires_in: 60 * 60,
    expires_at: now + 60 * 60,
    refresh_token: 'cupcal-import-confirmation-test-refresh',
    user: { ...user },
  };
}

const preview = {
  sourceUrl: null,
  snapshotAt: new Date().toISOString(),
  snapshotAgeMs: 1_000,
  isSnapshotStale: false,
  region: 'EU',
  timeZone: 'Europe/Berlin',
  startDate: '2026-12-01',
  endDate: '2026-12-31',
  cardCount: 1,
  upcomingCount: 1,
  importableCount: 1,
  warningCount: 0,
  invalidCount: 0,
  outOfRangeCount: 0,
  newCount: 1,
  updateCount: 0,
  events: [{
    id: 'browser-test-event',
    title: 'Browser-Test-Cup',
    region: 'EU',
    startTime: '2026-12-10T18:00:00.000Z',
    endTime: '2026-12-10T20:00:00.000Z',
    gameMode: 'Battle Royale',
    gameRuleset: 'Battle Royale',
    teamFormat: 'Solo',
    tournamentType: 'Cash Cup',
    category: 'Turnier',
    warnings: [],
    willUpdate: false,
    previousTitle: null,
    previousGameMode: null,
    previousGameRuleset: null,
    previousTournamentSeries: null,
    previousTeamFormat: null,
    previousTournamentType: null,
    previousCategory: null,
    previousStartTime: null,
    previousEndTime: null,
  }],
  issues: [],
};

const importResult = {
  importedCount: 1,
  insertedCount: 1,
  updatedCount: 0,
  skippedWarningCount: 0,
  skippedPastCount: 0,
  skippedInvalidCount: 0,
  skippedCount: 0,
};

test(
  'öffnet nach Abbruch erneut die echte Browserbestätigung und importiert erst nach Zustimmung',
  { skip: baseUrl ? false : 'CUPCAL_WEB_E2E_BASE_URL oder REPLIT_EXPO_DEV_DOMAIN fehlt', timeout: 90_000 },
  async () => {
    const browser = await chromium.launch({
      headless: true,
      executablePath: chromiumExecutablePath,
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    });
    let previewCalls = 0;
    let importCalls = 0;
    let adminAccessCalls = 0;
    const pageErrors = [];

    try {
      const context = await browser.newContext({ ignoreHTTPSErrors: true });
      await context.addInitScript((session) => {
        const originalGetItem = Storage.prototype.getItem;
        Storage.prototype.getItem = function getItem(key) {
          if (key.endsWith('-auth-token')) return JSON.stringify(session);
          return originalGetItem.call(this, key);
        };
      }, createSession());

      const page = await context.newPage();
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await page.route('**/auth/v1/**', async (route) => {
        const requestUrl = new URL(route.request().url());
        if (requestUrl.pathname.endsWith('/auth/v1/user')) {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify(user),
          });
          return;
        }

        await route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ message: 'Unerwarteter Auth-Endpunkt im Browser-Test.' }),
        });
      });

      await page.route('**/api/v1/admin/**', async (route) => {
        const requestUrl = new URL(route.request().url());
        const path = requestUrl.pathname;
        const method = route.request().method();

        if (path.endsWith('/admin/import-access')) {
          adminAccessCalls += 1;
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ authorized: true, reason: null }),
          });
          return;
        }

        if (path.endsWith('/admin/events/import/preview') && method === 'POST') {
          previewCalls += 1;
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify(preview),
          });
          return;
        }

        if (path.endsWith('/admin/events/import') && method === 'POST') {
          importCalls += 1;
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify(importResult),
          });
          return;
        }

        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ entries: [], events: [] }),
        });
      });

      await page.goto(new URL('/admin/import', baseUrl).href, { waitUntil: 'domcontentloaded' });
      await page.getByText('Spielplan-Datei', { exact: true }).waitFor({ state: 'visible' });
      await page.getByText('Importfreigabe wird geprüft').waitFor({ state: 'hidden' }).catch(() => {});
      await page.getByTestId('choose-import-file-button').waitFor({ state: 'visible' });

      const fileChooserPromise = page.waitForEvent('filechooser');
      await page.getByTestId('choose-import-file-button').click();
      const fileChooser = await fileChooserPromise;
      await fileChooser.setFiles({
        name: 'browser-import-test.ics',
        mimeType: 'text/calendar',
        buffer: Buffer.from([
          'BEGIN:VCALENDAR',
          'VERSION:2.0',
          'BEGIN:VEVENT',
          'UID:browser-import-test-event',
          'DTSTART:20261210T180000Z',
          'DTEND:20261210T200000Z',
          'SUMMARY:Browser-Test-Cup',
          'END:VEVENT',
          'END:VCALENDAR',
        ].join('\r\n')),
      });

      await page.getByText('browser-import-test.ics', { exact: true }).waitFor({ state: 'visible' });
      await page.getByTestId('preview-import-file-button').click();
      await page.getByText('Prüfergebnis', { exact: true }).waitFor({ state: 'visible' });
      await page.getByTestId('confirm-import-button').waitFor({ state: 'visible' });
      await assert.doesNotReject(() => page.getByText('Browser-Test-Cup', { exact: true }).waitFor({ state: 'visible' }));
      assert.equal(adminAccessCalls, 1, 'Der Test muss die Admin-Importansicht über den echten Anmeldepfad erreichen.');
      assert.equal(previewCalls, 1, 'Die Vorschau muss vor der Bestätigung genau einmal geladen werden.');

      const firstDialogPromise = page.waitForEvent('dialog').then(async (dialog) => {
        const details = { type: dialog.type(), message: dialog.message() };
        await dialog.dismiss();
        return details;
      });
      await page.getByTestId('confirm-import-button').click();
      const firstDialog = await firstDialogPromise;
      assert.equal(firstDialog.type, 'confirm');
      assert.match(firstDialog.message, /1 geprüfte Termine importieren/);

      assert.equal(importCalls, 0, 'Ein abgebrochener Browserdialog darf den Import-Endpunkt nicht aufrufen.');
      await page.getByText('browser-import-test.ics', { exact: true }).waitFor({ state: 'visible' });
      await page.getByText('Prüfergebnis', { exact: true }).waitFor({ state: 'visible' });
      await page.getByTestId('confirm-import-button').waitFor({ state: 'visible' });
      assert.equal(previewCalls, 2, 'Nach dem ersten Abbruch muss die unveränderte Vorschau erneut bestätigt werden können.');

      const secondDialogPromise = page.waitForEvent('dialog').then(async (dialog) => {
        const details = { type: dialog.type(), message: dialog.message() };
        await dialog.accept();
        return details;
      });
      await page.getByTestId('confirm-import-button').click();
      const secondDialog = await secondDialogPromise;
      assert.equal(secondDialog.type, 'confirm', 'Nach dem Abbruch muss die Browserbestätigung erneut angeboten werden.');

      await page.getByText(/1 Termine gespeichert/).waitFor({ state: 'visible' });
      assert.equal(previewCalls, 4, 'Beide Bestätigungsversuche und die Speicherung müssen die Vorschau erneut prüfen.');
      assert.equal(importCalls, 1, 'Erst die bestätigte Wiederholung darf genau einen Import auslösen.');
      assert.deepEqual(pageErrors, []);
      await context.close();
    } finally {
      await browser.close();
    }
  },
);
