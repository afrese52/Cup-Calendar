import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const wrapperPath = fileURLToPath(new URL('./runSupabasePasswordLiveTests.mjs', import.meta.url));
const emailMarker = 'cupcal-test-email-marker@example.invalid';
const passwordMarker = 'CUPCAL_PASSWORD_SENTINEL_7f2a';
const recoveryLinkMarker = 'https://example.invalid/recovery?token=CUPCAL_RECOVERY_SENTINEL_5c9e';
const publicKeyMarker = 'sb_publishable_PUBLIC_KEY_SENTINEL';
const secretMarkers = [emailMarker, passwordMarker, recoveryLinkMarker, publicKeyMarker];

function validEnvironment(overrides = {}) {
  return {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    SUPABASE_URL: 'https://project.example.invalid',
    EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: publicKeyMarker,
    CUPCAL_SUPABASE_PASSWORD_TEST_EMAIL: emailMarker,
    CUPCAL_SUPABASE_PASSWORD_TEST_PASSWORD: passwordMarker,
    CUPCAL_SUPABASE_PASSWORD_RECOVERY_TEST_LINK: recoveryLinkMarker,
    ...overrides,
  };
}

function runWrapper({ env, cwd = process.cwd(), suite = 'recovery' }) {
  return spawnSync(process.execPath, [wrapperPath, '--suite', suite], {
    cwd,
    env,
    encoding: 'utf8',
  });
}

function outputOf(result) {
  return `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
}

function assertSecretsNotPrinted(output) {
  for (const marker of secretMarkers) {
    assert.equal(
      output.includes(marker),
      false,
      'Die Wrapper-Ausgabe darf keine Test-Zugangsdaten oder Recovery-Links enthalten.',
    );
  }
}

test('bricht bei fehlendem öffentlichen Schlüssel ab, ohne vorhandene Testwerte auszugeben', () => {
  const env = validEnvironment();
  delete env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

  const result = runWrapper({ env });
  const output = outputOf(result);

  assert.equal(result.status, 2);
  assert.match(output, /Es fehlen geschützte Umgebungswerte/);
  assert.match(output, /EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY/);
  assertSecretsNotPrinted(output);
});

test('bricht bei fehlendem Passwort ab, ohne andere Testwerte auszugeben', () => {
  const env = validEnvironment();
  delete env.CUPCAL_SUPABASE_PASSWORD_TEST_PASSWORD;

  const result = runWrapper({ env });
  const output = outputOf(result);

  assert.equal(result.status, 2);
  assert.match(output, /Es fehlen geschützte Umgebungswerte/);
  assertSecretsNotPrinted(output);
});

test('weist beide Formate privilegierter Schlüssel ab und gibt kein Schlüsselmaterial aus', async (t) => {
  const serviceRolePayload = Buffer.from(JSON.stringify({ role: 'service_role' })).toString('base64url');
  const privilegedKeys = [
    'sb_secret_PRIVILEGED_KEY_SENTINEL',
    `e30.${serviceRolePayload}.SERVICE_ROLE_KEY_SENTINEL`,
  ];

  for (const key of privilegedKeys) {
    await t.test('privilegierter Schlüssel wird abgelehnt', () => {
      const env = validEnvironment({ EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: key });
      const result = runWrapper({ env });
      const output = outputOf(result);

      assert.equal(result.status, 2);
      assert.match(output, /ausschließlich ein öffentlicher Publishable- oder Anon-Key/);
      assertSecretsNotPrinted(output);
      assert.equal(output.includes('PRIVILEGED_KEY_SENTINEL'), false);
      assert.equal(output.includes('SERVICE_ROLE_KEY_SENTINEL'), false);
    });
  }
});

test('meldet zwei Sitzungsstatus sicher und braucht dafür keinen Recovery-Link', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'cupcal-password-sessions-wrapper-'));
  const servicesDirectory = join(cwd, 'services');
  mkdirSync(servicesDirectory);
  const fixturePath = join(servicesDirectory, 'passwordRecovery.test.mjs');
  const env = validEnvironment();
  delete env.CUPCAL_SUPABASE_PASSWORD_RECOVERY_TEST_LINK;

  try {
    writeSessionFixture(fixturePath, 'accepted', 'rejected');
    const result = runWrapper({ env, cwd, suite: 'sessions' });
    const output = outputOf(result);

    assert.equal(result.status, 0);
    assert.match(output, /zweite Sitzung nach Passwortänderung/);
    assert.match(output, /Access-Token akzeptiert, Erneuerung abgewiesen/);
    assert.match(output, /Ursprüngliches Passwort nach 1 von 1/);
    assertSecretsNotPrinted(output);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('verbirgt sensible Werte nach Netzwerk- und Recovery-Fehlern und meldet den Restore-Status', async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'cupcal-password-live-wrapper-'));
  const servicesDirectory = join(cwd, 'services');
  mkdirSync(servicesDirectory);
  const fixturePath = join(servicesDirectory, 'passwordRecovery.test.mjs');

  try {
    await t.test('Netzfehler mit bestätigter Wiederherstellung', () => {
      writeFailureFixture(fixturePath, 'restored', 'simulierter Netzwerkfehler');
      assertSafeFailure(runWrapper({ env: validEnvironment(), cwd }), /1 erfolgreich, 0 fehlgeschlagen/);
    });

    await t.test('Recovery-Fehler mit fehlgeschlagener Wiederherstellung', () => {
      writeFailureFixture(fixturePath, 'failed', 'simulierter Recovery-Fehler');
      assertSafeFailure(runWrapper({ env: validEnvironment(), cwd }), /0 erfolgreich, 1 fehlgeschlagen/);
    });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

function writeFailureFixture(path, restorationStatus, failureMessage) {
  writeFileSync(path, `
import test from 'node:test';

test('Passwortgrenze in einer echten Supabase-Wiederherstellungssitzung', (t) => {
  t.diagnostic('CUPCAL_RESTORE_STATUS: ${restorationStatus}');
  throw new Error([
    '${failureMessage}',
    process.env.CUPCAL_SUPABASE_PASSWORD_TEST_EMAIL,
    process.env.CUPCAL_SUPABASE_PASSWORD_TEST_PASSWORD,
    process.env.CUPCAL_SUPABASE_PASSWORD_RECOVERY_TEST_LINK,
  ].join(' '));
});
`);
}

function writeSessionFixture(path, accessStatus, refreshStatus) {
  writeFileSync(path, `
import assert from 'node:assert/strict';
import test from 'node:test';

test('prüft die zweite Sitzung nach einer Passwortänderung', (t) => {
  assert.equal(process.env.CUPCAL_RUN_SUPABASE_PASSWORD_SESSIONS_LIVE_TEST, '1');
  t.diagnostic('CUPCAL_RESTORE_STATUS: restored');
  t.diagnostic('CUPCAL_OTHER_DEVICE_ACCESS_STATUS: ${accessStatus}');
  t.diagnostic('CUPCAL_OTHER_DEVICE_REFRESH_STATUS: ${refreshStatus}');
});
`);
}

function assertSafeFailure(result, restorationSummary) {
  const output = outputOf(result);

  assert.notEqual(result.status, 0);
  assert.match(output, /Die Supabase-Live-Prüfung ist fehlgeschlagen/);
  assert.match(output, /Passwort-Wiederherstellung:/);
  assert.match(output, restorationSummary);
  assertSecretsNotPrinted(output);
}
