import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createClient } from '@supabase/supabase-js';
import {
  createPasswordRecovery,
  passwordLengthRequirementError,
  PASSWORD_MIN_LENGTH,
} from './passwordRecovery.ts';
import { friendlyAuthError } from './accountAuth.ts';

const validSession = {
  access_token: 'recovery-access-token',
  refresh_token: 'recovery-refresh-token',
  user: { id: 'account-a' },
};
const recoveryUrl = 'cupcal-android://auth/reset?flow=cupcal-password-reset&code=one-time-code';

function createAuth(overrides = {}) {
  return {
    exchangeCodeForSession: async () => ({ error: null }),
    setSession: async () => ({ error: null }),
    getSession: async () => ({ data: { session: validSession }, error: null }),
    updateUser: async () => ({ error: null }),
    verifyOtp: async () => ({ data: { session: validSession }, error: null }),
    ...overrides,
  };
}

function createMemoryStorage() {
  const values = new Map();
  return {
    values,
    getItem: async (key) => values.get(key) ?? null,
    setItem: async (key, value) => {
      values.set(key, value);
    },
    removeItem: async (key) => {
      values.delete(key);
    },
  };
}

async function runDisposablePasswordTest(
  {
    testClient,
    shouldRestorePassword,
    restorePassword,
    shouldSignOut = () => true,
    reportRestoration = () => {},
  },
  runTest,
) {
  let testError;
  let restorationStatus = 'unchanged';
  try {
    await runTest();
  } catch {
    testError = new Error(
      'Der Live-Test ist fehlgeschlagen; Fehlerdetails wurden aus Sicherheitsgründen ausgeblendet.',
    );
  }

  const cleanupErrors = [];
  const captureCleanupError = async (description, operation) => {
    try {
      await operation();
    } catch {
      cleanupErrors.push(new Error(description));
    }
  };

  await captureCleanupError(
    'Das ursprüngliche Passwort des Wegwerf-Kontos konnte nicht wiederhergestellt werden',
    async () => {
      if (shouldRestorePassword()) {
        restorationStatus = 'failed';
        const result = await restorePassword();
        if (result?.error) throw result.error;
        restorationStatus = 'restored';
      }
    },
  );
  reportRestoration(restorationStatus);

  await captureCleanupError(
    'Der Supabase-Testclient konnte nicht abgemeldet werden',
    async () => {
      if (shouldSignOut()) await testClient.auth.signOut();
    },
  );
  await captureCleanupError(
    'Der Supabase-Testclient konnte nicht geschlossen werden',
    () => testClient.auth.dispose(),
  );

  if (testError && cleanupErrors.length) {
    throw new AggregateError(
      [testError, ...cleanupErrors],
      `Der Live-Test ist fehlgeschlagen (${testError?.message ?? String(testError)}). ` +
        cleanupErrors.map((error) => error.message).join(' '),
    );
  }
  if (cleanupErrors.length === 1) throw cleanupErrors[0];
  if (cleanupErrors.length > 1) {
    throw new AggregateError(
      cleanupErrors,
      `Die Bereinigung des Supabase-Testclients ist fehlgeschlagen: ${
        cleanupErrors.map((error) => error.message).join(' ')
      }`,
    );
  }
  if (testError) throw testError;
}

test('stellt das Wegwerf-Passwort nach einem fehlgeschlagenen Grenzfall wieder her', async () => {
  const cleanup = [];
  const restorationStatuses = [];
  const testClient = {
    auth: {
      signOut: async () => cleanup.push('signOut'),
      dispose: async () => cleanup.push('dispose'),
    },
  };

  await assert.rejects(
    runDisposablePasswordTest({
      testClient,
      shouldRestorePassword: () => true,
      restorePassword: async () => {
        cleanup.push('restore');
        return { error: null };
      },
      reportRestoration: (status) => restorationStatuses.push(status),
    }, async () => {
      throw new Error('absichtlich fehlgeschlagener Grenzfall');
    }),
    /Fehlerdetails wurden aus Sicherheitsgründen ausgeblendet/,
  );
  assert.deepEqual(cleanup, ['restore', 'signOut', 'dispose']);
  assert.deepEqual(restorationStatuses, ['restored']);
});

test('meldet ein nicht freigegebenes Testkonto ab, ohne sein Passwort zu ändern', async () => {
  const cleanup = [];
  const restorationStatuses = [];
  const testClient = {
    auth: {
      signOut: async () => cleanup.push('signOut'),
      dispose: async () => cleanup.push('dispose'),
    },
  };

  await assert.rejects(
    runDisposablePasswordTest({
      testClient,
      shouldRestorePassword: () => false,
      restorePassword: async () => {
        cleanup.push('restore');
        return { error: null };
      },
      reportRestoration: (status) => restorationStatuses.push(status),
    }, async () => {
      throw new Error('Das angemeldete Konto ist nicht als Wegwerf-Konto markiert.');
    }),
    /Fehlerdetails wurden aus Sicherheitsgründen ausgeblendet/,
  );
  assert.deepEqual(cleanup, ['signOut', 'dispose']);
  assert.deepEqual(restorationStatuses, ['unchanged']);
});

test('meldet Wiederherstellungsfehler und schließt den Client trotz Abmeldefehler', async () => {
  let disposed = false;
  const testClient = {
    auth: {
      signOut: async () => {
        throw new Error('Abmeldung fehlgeschlagen');
      },
      dispose: async () => {
        disposed = true;
      },
    },
  };

  await assert.rejects(
    runDisposablePasswordTest({
      testClient,
      shouldRestorePassword: () => true,
      restorePassword: async () => ({ error: new Error('Supabase hat die Änderung abgelehnt') }),
    }, async () => {}),
    (error) => {
      assert.ok(error instanceof AggregateError);
      assert.match(error.message, /ursprüngliche Passwort des Wegwerf-Kontos konnte nicht wiederhergestellt/i);
      assert.match(error.message, /Testclient konnte nicht abgemeldet werden/i);
      assert.doesNotMatch(error.message, /Supabase hat die Änderung abgelehnt|Abmeldung fehlgeschlagen/i);
      return true;
    },
  );
  assert.equal(disposed, true);
});

test('weist ungültige Wiederherstellungslinks ab und sperrt den Passwortwechsel', async () => {
  let updateCalled = false;
  const recovery = createPasswordRecovery(createAuth({
    updateUser: async () => {
      updateCalled = true;
      return { error: null };
    },
  }));

  let rejection;
  await assert.rejects(
    recovery.handlePasswordResetUrl(
      'cupcal-android://auth/reset?flow=cupcal-password-reset&error_code=access_denied',
    ),
    (error) => {
      rejection = error;
      return true;
    },
  );
  assert.equal(
    friendlyAuthError(rejection),
    'Die Wiederherstellung wurde abgelehnt. Bitte fordere einen neuen Link an und öffne ihn erneut.',
  );
  assert.equal(recovery.isPending(), false);
  await assert.rejects(recovery.saveNewPassword('new-password'), /gültigen Wiederherstellungslink/i);
  assert.equal(updateCalled, false);
  assert.match(
    friendlyAuthError(new Error('Dieser Link ist kein gültiger Wiederherstellungslink.')),
    /ungültig, abgelaufen oder wurde bereits verwendet/,
  );
});

test('ignoriert Fehlerlink auf fremder Auth-Route ohne aktive Recovery-Sitzung zu verändern', async () => {
  const calls = {
    exchangeCodeForSession: 0,
    setSession: 0,
    getSession: 0,
    updateUser: 0,
  };
  const recovery = createPasswordRecovery(createAuth({
    exchangeCodeForSession: async () => {
      calls.exchangeCodeForSession += 1;
      return { data: { session: validSession }, error: null };
    },
    setSession: async () => {
      calls.setSession += 1;
      return { error: null };
    },
    getSession: async () => {
      calls.getSession += 1;
      return { data: { session: validSession }, error: null };
    },
    updateUser: async () => {
      calls.updateUser += 1;
      return { error: null };
    },
  }));

  assert.equal(await recovery.handlePasswordResetUrl(recoveryUrl), true);
  assert.equal(recovery.isPending(), true);
  const callsAfterRecoveryLink = { ...calls };
  assert.deepEqual(callsAfterRecoveryLink, {
    exchangeCodeForSession: 1,
    setSession: 0,
    getSession: 1,
    updateUser: 0,
  });

  assert.equal(
    await recovery.handlePasswordResetUrl(
      'cupcal-android://auth/confirm?error=access_denied&error_description=confirmation+failed',
    ),
    false,
  );
  assert.equal(recovery.isPending(), true);
  assert.deepEqual(calls, callsAfterRecoveryLink);

  await recovery.saveNewPassword('new-password');
  assert.equal(calls.updateUser, 1);
  assert.equal(calls.exchangeCodeForSession, 1);
  assert.equal(calls.setSession, 0);
});

test('weist Fehlerparameter in Query und Fragment ohne Sitzungsaustausch ab', async (t) => {
  const expiredMessage =
    'Der Wiederherstellungslink ist abgelaufen oder wurde bereits verwendet. Fordere bitte einen neuen Link an.';
  const invalidMessage =
    'Der Wiederherstellungslink ist ungültig oder wurde bereits verwendet. Fordere bitte einen neuen Link an.';
  const rejectedMessage =
    'Die Wiederherstellung wurde abgelehnt. Bitte fordere einen neuen Link an und öffne ihn erneut.';
  const genericMessage =
    'Der Wiederherstellungslink ist ungültig, abgelaufen oder wurde bereits verwendet. Fordere bitte einen neuen Link an.';
  const cases = [
    {
      name: 'error_description in Query',
      url: 'cupcal-android://auth/reset?code=must-not-exchange&error_description=Email+link+is+invalid',
      expectedMessage: invalidMessage,
    },
    {
      name: 'OAuth-Fehler in Query blockiert Code im Fragment',
      url: 'cupcal-android://auth/reset?error_code=otp_expired#type=recovery&code=must-not-exchange',
      expectedMessage: expiredMessage,
    },
    {
      name: 'OAuth-Fehler in Query blockiert Tokenpaar im Fragment',
      url: 'cupcal-android://auth/reset?error=access_denied#type=recovery&access_token=must-not-set&refresh_token=must-not-set',
      expectedMessage: rejectedMessage,
    },
    {
      name: 'error_description im Fragment',
      url: 'cupcal-android://auth/reset#code=must-not-exchange&error_description=Email+link+is+invalid',
      expectedMessage: invalidMessage,
    },
    {
      name: 'OAuth-Fehler im Fragment blockiert Code in Query',
      url: 'cupcal-android://auth/reset?type=recovery&code=must-not-exchange#error_code=otp_expired',
      expectedMessage: expiredMessage,
    },
    {
      name: 'OAuth-Fehler im Fragment blockiert Tokenpaar in Query',
      url: 'cupcal-android://auth/reset?type=recovery&access_token=must-not-set&refresh_token=must-not-set#error=access_denied',
      expectedMessage: rejectedMessage,
    },
    {
      name: 'error_code in Query',
      url: 'cupcal-android://auth/reset?code=must-not-exchange&error_code=otp_expired',
      expectedMessage: expiredMessage,
    },
    {
      name: 'error_code im Fragment',
      url: 'cupcal-android://auth/reset#code=must-not-exchange&error_code=otp_expired',
      expectedMessage: expiredMessage,
    },
    {
      name: 'alleinstehendes error in Query',
      url: 'cupcal-android://auth/reset?code=must-not-exchange&error=access_denied',
      expectedMessage: rejectedMessage,
    },
    {
      name: 'alleinstehendes error im Fragment',
      url: 'cupcal-android://auth/reset#access_token=must-not-set&refresh_token=must-not-set&error=access_denied',
      expectedMessage: rejectedMessage,
    },
    {
      name: 'unbekannter error_code in Query',
      url: 'cupcal-android://auth/reset?error_code=unknown_provider_code&error_description=private+provider+details',
      expectedMessage: genericMessage,
    },
    {
      name: 'unbekannter error_code im Fragment',
      url: 'cupcal-android://auth/reset#error_code=unknown_provider_code&error_description=private+provider+details',
      expectedMessage: genericMessage,
    },
    {
      name: 'error_code flow_state_expired in Query',
      url: 'cupcal-android://auth/reset?error_code=flow_state_expired',
      expectedMessage: expiredMessage,
    },
    {
      name: 'error_code email_link_invalid im Fragment',
      url: 'cupcal-android://auth/reset#error_code=email_link_invalid',
      expectedMessage: invalidMessage,
    },
    {
      name: 'leere error_description vor error_code in Query',
      url: 'cupcal-android://auth/reset?code=must-not-exchange&error_description=&error_code=otp_expired',
      expectedMessage: expiredMessage,
    },
    {
      name: 'leere error_description vor error_code im Fragment',
      url: 'cupcal-android://auth/reset#code=must-not-exchange&error_description=&error_code=otp_expired',
      expectedMessage: expiredMessage,
    },
  ];
  const messages = new Map();

  for (const { name, url, expectedMessage } of cases) {
    await t.test(name, async () => {
      const calls = {
        exchangeCodeForSession: 0,
        setSession: 0,
        getSession: 0,
        updateUser: 0,
      };
      const recovery = createPasswordRecovery(createAuth(
        Object.fromEntries(
          Object.keys(calls).map((method) => [
            method,
            async () => {
              calls[method] += 1;
              return method === 'getSession'
                ? { data: { session: validSession }, error: null }
                : { error: null };
            },
          ]),
        ),
      ));

      await assert.rejects(
        recovery.handlePasswordResetUrl(url),
        (error) => {
          const message = friendlyAuthError(error);
          messages.set(name, message);
          return message === expectedMessage;
        },
      );
      if (name.includes('unbekannter')) {
        assert.doesNotMatch(messages.get(name), /unknown_provider_code|private provider details/i);
      }
      assert.equal(recovery.isPending(), false);
      assert.deepEqual(calls, {
        exchangeCodeForSession: 0,
        setSession: 0,
        getSession: 0,
        updateUser: 0,
      });
    });
  }

  assert.equal(messages.get('error_description im Fragment'), messages.get('error_description in Query'));
  assert.equal(messages.get('error_code im Fragment'), messages.get('error_code in Query'));
  assert.equal(
    messages.get('leere error_description vor error_code im Fragment'),
    messages.get('error_code im Fragment'),
  );
});

test('weist abgelaufene Codes ab und zeigt eine verständliche Meldung', async () => {
  const recovery = createPasswordRecovery(createAuth({
    exchangeCodeForSession: async () => ({
      error: Object.assign(new Error('Email link is invalid or has expired'), {
        code: 'otp_expired',
      }),
    }),
  }));

  await assert.rejects(
    recovery.handlePasswordResetUrl(recoveryUrl),
    (error) => error.code === 'cupcal_password_recovery_link_expired',
  );
  assert.equal(recovery.isPending(), false);
  assert.equal(
    friendlyAuthError(Object.assign(new Error('Email link is invalid or has expired'), {
      code: 'cupcal_password_recovery_link_expired',
    })),
    'Der Wiederherstellungslink ist abgelaufen oder wurde bereits verwendet. Fordere bitte einen neuen Link an.',
  );
});

test('weist bereits verwendete Codes ab', async () => {
  let updateCalled = false;
  const recovery = createPasswordRecovery(createAuth({
    exchangeCodeForSession: async () => ({
      error: new Error('Token has already been used'),
    }),
    updateUser: async () => {
      updateCalled = true;
      return { error: null };
    },
  }));

  await assert.rejects(
    recovery.handlePasswordResetUrl(recoveryUrl),
    (error) => error.code === 'cupcal_password_recovery_link_invalid',
  );
  assert.equal(recovery.isPending(), false);
  await assert.rejects(recovery.saveNewPassword('new-password'), /gültigen Wiederherstellungslink/i);
  assert.equal(updateCalled, false);
  assert.match(
    friendlyAuthError(Object.assign(new Error('Token has already been used'), {
      code: 'cupcal_password_recovery_link_invalid',
    })),
    /Wiederherstellungslink ist ungültig oder wurde bereits verwendet/,
  );
});

test('übersetzt bekannte Supabase-Fehler nach Codeaustausch und setSession', async (t) => {
  const cases = [
    {
      name: 'exchangeCodeForSession meldet otp_expired',
      operation: 'exchange',
      providerCode: 'otp_expired',
      url: recoveryUrl,
      expectedCode: 'cupcal_password_recovery_link_expired',
      expectedMessage: 'Der Wiederherstellungslink ist abgelaufen oder wurde bereits verwendet. Fordere bitte einen neuen Link an.',
    },
    {
      name: 'exchangeCodeForSession meldet email_link_invalid',
      operation: 'exchange',
      providerCode: 'email_link_invalid',
      url: recoveryUrl,
      expectedCode: 'cupcal_password_recovery_link_invalid',
      expectedMessage: 'Der Wiederherstellungslink ist ungültig oder wurde bereits verwendet. Fordere bitte einen neuen Link an.',
    },
    {
      name: 'exchangeCodeForSession meldet access_denied',
      operation: 'exchange',
      providerCode: 'access_denied',
      url: recoveryUrl,
      expectedCode: 'cupcal_password_recovery_link_rejected',
      expectedMessage: 'Die Wiederherstellung wurde abgelehnt. Bitte fordere einen neuen Link an und öffne ihn erneut.',
    },
    {
      name: 'setSession meldet flow_state_expired',
      operation: 'set-session',
      providerCode: 'flow_state_expired',
      url: 'cupcal-android://auth/reset#type=recovery&access_token=recovery-access&refresh_token=recovery-refresh',
      expectedCode: 'cupcal_password_recovery_link_expired',
      expectedMessage: 'Der Wiederherstellungslink ist abgelaufen oder wurde bereits verwendet. Fordere bitte einen neuen Link an.',
    },
    {
      name: 'setSession meldet email_link_invalid',
      operation: 'set-session',
      providerCode: 'email_link_invalid',
      url: 'cupcal-android://auth/reset#type=recovery&access_token=recovery-access&refresh_token=recovery-refresh',
      expectedCode: 'cupcal_password_recovery_link_invalid',
      expectedMessage: 'Der Wiederherstellungslink ist ungültig oder wurde bereits verwendet. Fordere bitte einen neuen Link an.',
    },
    {
      name: 'setSession meldet access_denied',
      operation: 'set-session',
      providerCode: 'access_denied',
      url: 'cupcal-android://auth/reset#type=recovery&access_token=recovery-access&refresh_token=recovery-refresh',
      expectedCode: 'cupcal_password_recovery_link_rejected',
      expectedMessage: 'Die Wiederherstellung wurde abgelehnt. Bitte fordere einen neuen Link an und öffne ihn erneut.',
    },
  ];

  for (const testCase of cases) {
    await t.test(testCase.name, async () => {
      const providerError = Object.assign(new Error(`Supabase error ${testCase.providerCode}`), {
        code: testCase.providerCode,
      });
      const authOverrides = testCase.operation === 'exchange'
        ? { exchangeCodeForSession: async () => ({ error: providerError }) }
        : { setSession: async () => ({ error: providerError }) };
      const recovery = createPasswordRecovery(createAuth(authOverrides));

      await assert.rejects(
        recovery.handlePasswordResetUrl(testCase.url),
        (error) => {
          assert.equal(error.code, testCase.expectedCode);
          assert.equal(friendlyAuthError(error), testCase.expectedMessage);
          assert.doesNotMatch(error.message, /Supabase error/);
          return true;
        },
      );
      assert.equal(recovery.isPending(), false);
    });
  }
});

test('ordnet eine bekannte direkte Supabase-Beschreibung auch ohne Fehlercode zu', async () => {
  const providerError = new Error('Email link is invalid or has expired');
  const recovery = createPasswordRecovery(createAuth({
    exchangeCodeForSession: async () => ({ error: providerError }),
  }));

  await assert.rejects(
    recovery.handlePasswordResetUrl(recoveryUrl),
    (error) => {
      assert.equal(error.code, 'cupcal_password_recovery_link_expired');
      assert.equal(
        friendlyAuthError(error),
        'Der Wiederherstellungslink ist abgelaufen oder wurde bereits verwendet. Fordere bitte einen neuen Link an.',
      );
      return true;
    },
  );
});

test('verbirgt unbekannte Supabase-Fehlercodes und Beschreibungen nach dem Austausch', async () => {
  const fallback = 'Die Wiederherstellung konnte nicht geprüft werden. Bitte öffne den Link erneut oder fordere einen neuen Link an.';
  const providerError = Object.assign(new Error('internal provider detail: account secret leaked'), {
    code: 'provider_private_error',
  });
  const recovery = createPasswordRecovery(createAuth({
    exchangeCodeForSession: async () => ({ error: providerError }),
  }));

  await assert.rejects(recovery.handlePasswordResetUrl(recoveryUrl), (error) => {
    const message = friendlyAuthError(error, fallback, { includeUnknownDetails: false });
    assert.equal(message, fallback);
    assert.doesNotMatch(message, /provider_private_error|account secret leaked/i);
    return true;
  });
  assert.equal(recovery.isPending(), false);
});

test('erlaubt nach einem vorübergehenden setSession-Netzwerkfehler denselben Link erneut', async () => {
  let attempts = 0;
  const transientError = new Error('Network request failed');
  const recovery = createPasswordRecovery(createAuth({
    getSession: async () => ({ data: { session: null }, error: null }),
    setSession: async () => {
      attempts += 1;
      return attempts === 1
        ? { error: transientError }
        : { data: { session: validSession }, error: null };
    },
  }));
  const url =
    'cupcal-android://auth/reset#type=recovery&access_token=recovery-access&refresh_token=recovery-refresh';

  await assert.rejects(recovery.handlePasswordResetUrl(url), (error) => error === transientError);
  assert.equal(recovery.isPending(), false);

  assert.equal(await recovery.handlePasswordResetUrl(url), true);
  assert.equal(attempts, 2);
  assert.equal(recovery.isPending(), true);
});

test('erlaubt nach einem AuthRetryableFetchError denselben Link erneut', async () => {
  let attempts = 0;
  const transientError = Object.assign(new Error('Temporary auth transport failure'), {
    name: 'AuthRetryableFetchError',
  });
  const recovery = createPasswordRecovery(createAuth({
    exchangeCodeForSession: async () => {
      attempts += 1;
      if (attempts === 1) throw transientError;
      return { error: null };
    },
  }));

  await assert.rejects(
    recovery.handlePasswordResetUrl(recoveryUrl),
    (error) => error === transientError,
  );
  assert.equal(recovery.isPending(), false);
  assert.equal(await recovery.handlePasswordResetUrl(recoveryUrl), true);
  assert.equal(attempts, 2);
  assert.equal(recovery.isPending(), true);
});

test('erlaubt nach einem vorübergehenden Linkfehler denselben Link erneut', async () => {
  let exchangeAttempts = 0;
  const recovery = createPasswordRecovery(createAuth({
    exchangeCodeForSession: async () => {
      exchangeAttempts += 1;
      if (exchangeAttempts === 1) {
        return { error: new Error('Network request failed') };
      }
      return { error: null };
    },
  }));

  await assert.rejects(
    recovery.handlePasswordResetUrl(recoveryUrl),
    /Network request failed/i,
  );
  assert.equal(recovery.isPending(), false);

  assert.equal(await recovery.handlePasswordResetUrl(recoveryUrl), true);
  assert.equal(exchangeAttempts, 2);
  assert.equal(recovery.isPending(), true);
});

test('erlaubt nach einem vorübergehenden Supabase-Fehlerobjekt denselben Link erneut', async () => {
  let exchangeAttempts = 0;
  const recovery = createPasswordRecovery(createAuth({
    exchangeCodeForSession: async () => {
      exchangeAttempts += 1;
      if (exchangeAttempts === 1) {
        return { error: { message: 'Network request failed' } };
      }
      return { error: null };
    },
  }));

  await assert.rejects(
    recovery.handlePasswordResetUrl(recoveryUrl),
    (error) => error.message === 'Network request failed',
  );
  assert.equal(recovery.isPending(), false);

  assert.equal(await recovery.handlePasswordResetUrl(recoveryUrl), true);
  assert.equal(exchangeAttempts, 2);
  assert.equal(recovery.isPending(), true);
});

test('erlaubt nach einem plainen Supabase-Fehlerobjekt mit temporärem HTTP-Status denselben Link erneut', async () => {
  let exchangeAttempts = 0;
  const temporaryError = { message: 'Service unavailable', status: 503 };
  const recovery = createPasswordRecovery(createAuth({
    exchangeCodeForSession: async () => {
      exchangeAttempts += 1;
      if (exchangeAttempts === 1) return { error: temporaryError };
      return { error: null };
    },
  }));

  assert.equal(temporaryError instanceof Error, false);
  await assert.rejects(
    recovery.handlePasswordResetUrl(recoveryUrl),
    (error) => error === temporaryError,
  );
  assert.equal(recovery.isPending(), false);

  assert.equal(await recovery.handlePasswordResetUrl(recoveryUrl), true);
  assert.equal(exchangeAttempts, 2);
  assert.equal(recovery.isPending(), true);
});

test('erlaubt nach vorübergehenden HTTP-Fehlern denselben Link erneut', async (t) => {
  const cases = [
    ['Zeitüberschreitung', 408],
    ['zu frühe Anfrage', 425],
    ['Drosselung', 429],
    ['Serverfehler', 500],
    ['Dienst nicht verfügbar', 503],
    ['Gateway-Zeitüberschreitung', 504],
    ['oberer Serverfehlerbereich', 599],
    ['Status in einer HTTP-Antwort', { response: { status: 503 } }],
  ];

  for (const [name, statusDetails] of cases) {
    await t.test(name, async () => {
      let exchangeAttempts = 0;
      const recovery = createPasswordRecovery(createAuth({
        exchangeCodeForSession: async () => {
          exchangeAttempts += 1;
          if (exchangeAttempts === 1) {
            const details = typeof statusDetails === 'number'
              ? { status: statusDetails }
              : statusDetails;
            return { error: Object.assign(new Error('Request rejected'), details) };
          }
          return { error: null };
        },
      }));

      await assert.rejects(recovery.handlePasswordResetUrl(recoveryUrl), /Request rejected/i);
      assert.equal(recovery.isPending(), false);
      assert.equal(await recovery.handlePasswordResetUrl(recoveryUrl), true);
      assert.equal(exchangeAttempts, 2);
      assert.equal(recovery.isPending(), true);
    });
  }
});

test('verhindert die Wiederholung desselben Links nach einem dauerhaften HTTP-Fehler', async () => {
  let exchangeAttempts = 0;
  const recovery = createPasswordRecovery(createAuth({
    exchangeCodeForSession: async () => {
      exchangeAttempts += 1;
      return {
        error: Object.assign(new Error('Invalid recovery request'), { status: 400 }),
      };
    },
  }));

  await assert.rejects(recovery.handlePasswordResetUrl(recoveryUrl), /Invalid recovery request/i);
  await assert.rejects(recovery.handlePasswordResetUrl(recoveryUrl), /Invalid recovery request/i);
  assert.equal(exchangeAttempts, 1);
  assert.equal(recovery.isPending(), false);
});

test('verhindert die Wiederholung desselben Links nach einem dauerhaften Supabase-Fehlerobjekt', async () => {
  let exchangeAttempts = 0;
  const permanentError = { message: 'Invalid recovery request', status: 400 };
  const recovery = createPasswordRecovery(createAuth({
    exchangeCodeForSession: async () => {
      exchangeAttempts += 1;
      return { error: permanentError };
    },
  }));

  assert.equal(permanentError instanceof Error, false);
  await assert.rejects(
    recovery.handlePasswordResetUrl(recoveryUrl),
    (error) => error === permanentError,
  );
  await assert.rejects(
    recovery.handlePasswordResetUrl(recoveryUrl),
    (error) => error === permanentError,
  );

  assert.equal(exchangeAttempts, 1);
  assert.equal(recovery.isPending(), false);
});

test('ruft setSession nach einer dauerhaften Ablehnung desselben Legacy-Links nur einmal auf', async () => {
  let setSessionAttempts = 0;
  let updateUserAttempts = 0;
  const permanentError = { message: 'Invalid recovery session', status: 400 };
  const legacyRecoveryUrl =
    'cupcal-android://auth/reset#access_token=legacy-access&refresh_token=legacy-refresh&type=recovery';
  const recovery = createPasswordRecovery(createAuth({
    setSession: async (session) => {
      setSessionAttempts += 1;
      assert.deepEqual(session, {
        access_token: 'legacy-access',
        refresh_token: 'legacy-refresh',
      });
      return { error: permanentError };
    },
    updateUser: async () => {
      updateUserAttempts += 1;
      return { error: null };
    },
  }));

  assert.equal(permanentError instanceof Error, false);
  await assert.rejects(
    recovery.handlePasswordResetUrl(legacyRecoveryUrl),
    (error) => error === permanentError,
  );
  assert.equal(recovery.isPending(), false);

  await assert.rejects(
    recovery.handlePasswordResetUrl(legacyRecoveryUrl),
    (error) => error === permanentError,
  );
  assert.equal(setSessionAttempts, 1);
  assert.equal(recovery.isPending(), false);
  await assert.rejects(
    recovery.saveNewPassword('valid-password'),
    /Bitte öffne zuerst einen gültigen Wiederherstellungslink/,
  );
  assert.equal(updateUserAttempts, 0);
});

test('verarbeitet einen anderen gültigen Reset-Link nach dauerhafter Ablehnung', async () => {
  const exchangeAttempts = new Map();
  const permanentError = { message: 'Invalid recovery request', status: 400 };
  const rejectedUrl =
    'cupcal-android://auth/reset?flow=cupcal-password-reset&code=rejected-code';
  const validUrl =
    'cupcal-android://auth/reset?flow=cupcal-password-reset&code=fresh-valid-code';
  const recoveryStorage = createMemoryStorage();
  const recovery = createPasswordRecovery(createAuth({
    exchangeCodeForSession: async (code) => {
      exchangeAttempts.set(code, (exchangeAttempts.get(code) ?? 0) + 1);
      if (code === 'rejected-code') return { error: permanentError };
      return { data: { session: validSession }, error: null };
    },
  }), recoveryStorage);

  assert.equal(permanentError instanceof Error, false);
  await assert.rejects(
    recovery.handlePasswordResetUrl(rejectedUrl),
    (error) => error === permanentError,
  );
  assert.equal(recovery.isPending(), false);
  assert.equal(recoveryStorage.values.size, 0);

  assert.equal(await recovery.handlePasswordResetUrl(validUrl), true);
  assert.deepEqual(Object.fromEntries(exchangeAttempts), {
    'rejected-code': 1,
    'fresh-valid-code': 1,
  });
  assert.equal(recovery.isPending(), true);
  assert.equal(recoveryStorage.values.size, 1);
});

test('behält eine gültige Recovery-Sitzung im Prozess, wenn der Marker nicht gespeichert wird', async () => {
  const recoveryStorage = createMemoryStorage();
  recoveryStorage.setItem = async () => {
    throw new Error('SecureStore marker write failed');
  };
  let currentProcessUpdateCalls = 0;
  const currentProcess = createPasswordRecovery(createAuth({
    exchangeCodeForSession: async () => ({
      data: { session: validSession },
      error: null,
    }),
    updateUser: async () => {
      currentProcessUpdateCalls += 1;
      return { error: null };
    },
  }), recoveryStorage);

  assert.equal(await currentProcess.handlePasswordResetUrl(recoveryUrl), true);
  assert.equal(currentProcess.isPending(), true);
  assert.equal(recoveryStorage.values.size, 0);

  let restartedProcessUpdateCalls = 0;
  const restartedProcess = createPasswordRecovery(createAuth({
    getSession: async () => ({ data: { session: validSession }, error: null }),
    updateUser: async () => {
      restartedProcessUpdateCalls += 1;
      return { error: null };
    },
  }), recoveryStorage);
  assert.equal(await restartedProcess.restoreRecoverySession(), false);
  assert.equal(restartedProcess.isPending(), false);
  await assert.rejects(
    restartedProcess.saveNewPassword('new-password'),
    /gültigen Wiederherstellungslink/i,
  );
  assert.equal(restartedProcessUpdateCalls, 0);

  await currentProcess.saveNewPassword('new-password');
  assert.equal(currentProcessUpdateCalls, 1);
  assert.equal(currentProcess.isPending(), false);
});

test('stellt eine gespeicherte Recovery-Sitzung nach einem App-Neustart wieder her', async () => {
  const recoveryStorage = createMemoryStorage();
  const openedBeforeRestart = createPasswordRecovery(createAuth({
    exchangeCodeForSession: async () => ({
      data: { session: validSession },
      error: null,
    }),
  }), recoveryStorage);

  assert.equal(await openedBeforeRestart.handlePasswordResetUrl(recoveryUrl), true);
  assert.equal(openedBeforeRestart.isPending(), true);
  assert.equal(recoveryStorage.values.size, 1);

  let updateCalls = 0;
  const reopenedAfterRestart = createPasswordRecovery(createAuth({
    getSession: async () => ({ data: { session: validSession }, error: null }),
    updateUser: async () => {
      updateCalls += 1;
      return { error: null };
    },
  }), recoveryStorage);

  assert.equal(reopenedAfterRestart.isPending(), false);
  assert.equal(await reopenedAfterRestart.restoreRecoverySession(), true);
  assert.equal(reopenedAfterRestart.isPending(), true);
  await reopenedAfterRestart.saveNewPassword('new-password');

  assert.equal(updateCalls, 1);
  assert.equal(reopenedAfterRestart.isPending(), false);
  assert.equal(recoveryStorage.values.size, 0);
});

test('verwirft eine fehlende oder abgelaufene Recovery-Sitzung nach einem App-Neustart', async () => {
  const recoveryStorage = createMemoryStorage();
  const openedBeforeRestart = createPasswordRecovery(createAuth({
    exchangeCodeForSession: async () => ({
      data: { session: validSession },
      error: null,
    }),
  }), recoveryStorage);
  await openedBeforeRestart.handlePasswordResetUrl(recoveryUrl);
  assert.equal(recoveryStorage.values.size, 1);

  let updateCalled = false;
  const reopenedAfterExpiry = createPasswordRecovery(createAuth({
    getSession: async () => ({ data: { session: null }, error: null }),
    updateUser: async () => {
      updateCalled = true;
      return { error: null };
    },
  }), recoveryStorage);

  assert.equal(await reopenedAfterExpiry.restoreRecoverySession(), false);
  assert.equal(reopenedAfterExpiry.isPending(), false);
  await assert.rejects(
    reopenedAfterExpiry.saveNewPassword('new-password'),
    /gültigen Wiederherstellungslink/i,
  );
  assert.equal(updateCalled, false);
  assert.equal(recoveryStorage.values.size, 0);
});

test('blockiert den Passwortwechsel, wenn der Recovery-Marker nach einem Neustart nicht lesbar ist', async () => {
  const recoveryStorage = createMemoryStorage();
  recoveryStorage.values.set('cupcal.password-recovery-user-id', 'account-a');
  recoveryStorage.getItem = async () => {
    throw new Error('SecureStore marker read failed');
  };
  let updateCalled = false;
  const reopenedAfterRestart = createPasswordRecovery(createAuth({
    getSession: async () => ({ data: { session: validSession }, error: null }),
    updateUser: async () => {
      updateCalled = true;
      return { error: null };
    },
  }), recoveryStorage);

  await assert.rejects(
    reopenedAfterRestart.restoreRecoverySession(),
    /SecureStore marker read failed/,
  );
  assert.equal(reopenedAfterRestart.isPending(), false);
  await assert.rejects(
    reopenedAfterRestart.saveNewPassword('new-password'),
    /gültigen Wiederherstellungslink/i,
  );
  assert.equal(updateCalled, false);
  assert.equal(recoveryStorage.values.get('cupcal.password-recovery-user-id'), 'account-a');
});

test('erkennt eine normale gespeicherte Anmeldung nicht als Recovery-Sitzung an', async () => {
  let updateCalled = false;
  const reopenedAfterRestart = createPasswordRecovery(createAuth({
    getSession: async () => ({ data: { session: validSession }, error: null }),
    updateUser: async () => {
      updateCalled = true;
      return { error: null };
    },
  }), createMemoryStorage());

  assert.equal(await reopenedAfterRestart.restoreRecoverySession(), false);
  await assert.rejects(
    reopenedAfterRestart.saveNewPassword('new-password'),
    /gültigen Wiederherstellungslink/i,
  );
  assert.equal(updateCalled, false);
});

test('verwirft nach einem Kontowechsel die Recovery-Freigabe des vorherigen Kontos', async () => {
  const recoveryStorage = createMemoryStorage();
  const openedBeforeAccountSwitch = createPasswordRecovery(createAuth({
    exchangeCodeForSession: async () => ({
      data: { session: validSession },
      error: null,
    }),
  }), recoveryStorage);
  await openedBeforeAccountSwitch.handlePasswordResetUrl(recoveryUrl);

  let updateCalled = false;
  const reopenedWithAnotherAccount = createPasswordRecovery(createAuth({
    getSession: async () => ({
      data: { session: { ...validSession, user: { id: 'account-b' } } },
      error: null,
    }),
    updateUser: async () => {
      updateCalled = true;
      return { error: null };
    },
  }), recoveryStorage);

  assert.equal(await reopenedWithAnotherAccount.restoreRecoverySession(), false);
  await assert.rejects(
    reopenedWithAnotherAccount.saveNewPassword('new-password'),
    /gültigen Wiederherstellungslink/i,
  );
  assert.equal(updateCalled, false);
  assert.equal(recoveryStorage.values.size, 0);
});

test('blockiert den Passwortwechsel, wenn die Sitzung nach erfolgreichem Recovery-Link wechselt', async () => {
  const accountASession = validSession;
  const accountBSession = {
    ...validSession,
    access_token: 'account-b-access-token',
    refresh_token: 'account-b-refresh-token',
    user: { id: 'account-b' },
  };
  const recoveryStorage = createMemoryStorage();
  let currentSession = accountASession;
  let updateCalls = 0;
  const recovery = createPasswordRecovery(createAuth({
    getSession: async () => ({
      data: { session: currentSession },
      error: null,
    }),
    exchangeCodeForSession: async () => ({
      data: { session: accountASession },
      error: null,
    }),
    updateUser: async () => {
      updateCalls += 1;
      return { error: null };
    },
  }), recoveryStorage);

  assert.equal(await recovery.handlePasswordResetUrl(recoveryUrl), true);
  assert.equal(recovery.isPending(), true);
  assert.deepEqual([...recoveryStorage.values.values()], ['account-a']);

  currentSession = accountBSession;
  await assert.rejects(
    recovery.saveNewPassword('strong-new-password'),
    /Wiederherstellungssitzung gehört zu einem anderen Konto/i,
  );

  assert.equal(updateCalls, 0);
  assert.equal(recovery.isPending(), false);
  assert.equal(recoveryStorage.values.size, 0);
});

test('weist einen Recovery-Link eines anderen angemeldeten Kontos ab', async () => {
  const accountASession = {
    ...validSession,
    user: { id: 'account-a' },
  };
  const accountBSession = {
    ...validSession,
    access_token: 'account-b-access',
    refresh_token: 'account-b-refresh',
    user: { id: 'account-b' },
  };
  let currentSession = accountASession;
  let updateCalls = 0;
  let verifiedTokenHash;
  const recovery = createPasswordRecovery(createAuth({
    getSession: async () => ({ data: { session: currentSession }, error: null }),
    verifyOtp: async ({ token_hash, type }) => {
      verifiedTokenHash = { token_hash, type };
      currentSession = accountBSession;
      return { data: { session: accountBSession }, error: null };
    },
    setSession: async () => {
      currentSession = accountASession;
      return { data: { session: accountASession }, error: null };
    },
    updateUser: async () => {
      updateCalls += 1;
      return { error: null };
    },
  }));

  await assert.rejects(
    recovery.handlePasswordResetUrl(
      'cupcal-android://auth/reset?type=recovery&token_hash=account-b-token',
    ),
    /Wiederherstellungslink gehört zu einem anderen Konto/i,
  );
  assert.deepEqual(verifiedTokenHash, {
    token_hash: 'account-b-token',
    type: 'recovery',
  });
  assert.equal(currentSession.user.id, 'account-a');
  assert.equal(recovery.isPending(), false);

  recovery.markRecoverySession(true, 'account-a');
  currentSession = accountBSession;
  await assert.rejects(
    recovery.saveNewPassword('changed-password'),
    /Wiederherstellungssitzung gehört zu einem anderen Konto/i,
  );
  assert.equal(updateCalls, 0);
  assert.equal(recovery.isPending(), false);
});

test('weist den Passwortwechsel ohne gültige Wiederherstellungssitzung ab', async () => {
  let updateCalled = false;
  const recovery = createPasswordRecovery(createAuth({
    getSession: async () => ({ data: { session: null }, error: null }),
    updateUser: async () => {
      updateCalled = true;
      return { error: null };
    },
  }));
  recovery.markRecoverySession(true);

  await assert.rejects(
    recovery.saveNewPassword('new-password'),
    /Wiederherstellungssitzung ist abgelaufen oder ungültig/i,
  );
  assert.equal(recovery.isPending(), false);
  assert.equal(updateCalled, false);
  assert.match(
    friendlyAuthError(new Error('Die Wiederherstellungssitzung ist abgelaufen oder ungültig.')),
    /ungültig, abgelaufen oder wurde bereits verwendet/,
  );
});

test('weist teilweise Sitzungsdaten mit einem dauerhaften getSession-Fehler ab', async () => {
  const sessionError = Object.assign(new Error('Invalid refresh token'), { status: 400 });
  let updateCalls = 0;
  const recovery = createPasswordRecovery(createAuth({
    getSession: async () => ({
      data: { session: validSession },
      error: sessionError,
    }),
    updateUser: async () => {
      updateCalls += 1;
      return { error: null };
    },
  }));
  recovery.markRecoverySession(true, validSession.user.id);

  await assert.rejects(
    recovery.saveNewPassword('strong-new-password'),
    (error) => error === sessionError,
  );

  assert.equal(updateCalls, 0);
  assert.equal(recovery.isPending(), false);
});

test('behält bei einem vorübergehenden getSession-Fehler nur den erneuten Versuch', async () => {
  const sessionError = Object.assign(new Error('Temporary session lookup failure'), {
    status: 503,
  });
  let sessionCalls = 0;
  let updateCalls = 0;
  const recovery = createPasswordRecovery(createAuth({
    getSession: async () => {
      sessionCalls += 1;
      return sessionCalls === 1
        ? { data: { session: validSession }, error: sessionError }
        : { data: { session: validSession }, error: null };
    },
    updateUser: async () => {
      updateCalls += 1;
      return { error: null };
    },
  }));
  recovery.markRecoverySession(true, validSession.user.id);

  await assert.rejects(
    recovery.saveNewPassword('strong-new-password'),
    (error) => error === sessionError,
  );
  assert.equal(updateCalls, 0);
  assert.equal(recovery.isPending(), true);

  await recovery.saveNewPassword('strong-new-password');
  assert.equal(sessionCalls, 2);
  assert.equal(updateCalls, 1);
  assert.equal(recovery.isPending(), false);
});

test('weist fünf Emoji-Codepoints vor der Serveranfrage ab', async () => {
  let updateCalled = false;
  const recovery = createPasswordRecovery(createAuth({
    updateUser: async () => {
      updateCalled = true;
      return { error: null };
    },
  }));
  recovery.markRecoverySession(true);

  await assert.rejects(
    recovery.saveNewPassword('😀'.repeat(PASSWORD_MIN_LENGTH - 1)),
    new RegExp(`mindestens ${PASSWORD_MIN_LENGTH} Zeichen lang sein`, 'i'),
  );
  assert.equal(updateCalled, false);
  assert.equal(recovery.isPending(), true);
});

test('zählt zusammengesetzte Emojis bei der Passwortwiederherstellung nach Codepoints', async (t) => {
  const cases = [
    {
      name: 'Hautfarbton-Emojis unter der Grenze',
      password: '👍🏽👍🏽',
      codePoints: 4,
      accepted: false,
    },
    {
      name: 'Hautfarbton-Emojis genau an der Grenze',
      password: '👍🏽'.repeat(PASSWORD_MIN_LENGTH / 2),
      codePoints: PASSWORD_MIN_LENGTH,
      accepted: true,
    },
    {
      name: 'ZWJ-Emoji unter der Grenze',
      password: '👩‍💻',
      codePoints: 3,
      accepted: false,
    },
    {
      name: 'ZWJ-Emojis genau an der Grenze',
      password: '👩‍💻'.repeat(PASSWORD_MIN_LENGTH / 3),
      codePoints: PASSWORD_MIN_LENGTH,
      accepted: true,
    },
    {
      name: 'Flaggen-Emoji unter der Grenze',
      password: '🇺🇸abc',
      codePoints: PASSWORD_MIN_LENGTH - 1,
      accepted: false,
    },
    {
      name: 'Flaggen-Emoji genau an der Grenze',
      password: '🇺🇸abcd',
      codePoints: PASSWORD_MIN_LENGTH,
      accepted: true,
    },
    {
      name: 'Herz-Emoji mit Präsentationszeichen unter der Grenze',
      password: '❤️❤️',
      codePoints: 4,
      accepted: false,
    },
    {
      name: 'Herz-Emoji mit Präsentationszeichen genau an der Grenze',
      password: '❤️'.repeat(3),
      codePoints: PASSWORD_MIN_LENGTH,
      accepted: true,
    },
  ];

  for (const { name, password, codePoints, accepted } of cases) {
    await t.test(name, async () => {
      assert.equal(Array.from(password).length, codePoints);
      assert.equal(codePoints < PASSWORD_MIN_LENGTH, !accepted);
      let updatedPassword;
      const recovery = createPasswordRecovery(createAuth({
        updateUser: async ({ password: submittedPassword }) => {
          updatedPassword = submittedPassword;
          return { error: null };
        },
      }));
      recovery.markRecoverySession(true);

      if (accepted) {
        await recovery.saveNewPassword(password);
      } else {
        await assert.rejects(
          recovery.saveNewPassword(password),
          new RegExp(`mindestens ${PASSWORD_MIN_LENGTH} Zeichen lang sein`, 'i'),
        );
      }

      assert.equal(updatedPassword, accepted ? password : undefined);
      assert.equal(recovery.isPending(), accepted ? false : true);
    });
  }
});

for (const [kind, password] of [
  ['Emoji', '😀'.repeat(PASSWORD_MIN_LENGTH - 1)],
  ['Akzentbuchstaben', 'é'.repeat(PASSWORD_MIN_LENGTH - 1)],
]) {
  test(`erklärt die lokale Unicode-Grenze für ${kind} verständlich`, () => {
    assert.equal(
      passwordLengthRequirementError(password),
      'Das Passwort muss mindestens 6 Zeichen lang sein. CupCal zählt einzelne Unicode-Zeichen. Ein zusammengesetztes Emoji kann aus mehreren Unicode-Zeichen bestehen. Ein Akzentbuchstabe kann je nach Schreibweise aus einem oder zwei Unicode-Zeichen bestehen.',
    );
  });
}

test('zählt Unicode-Passwörter lokal nach Unicode-Codepoints', () => {
  const passwords = [
    { value: '😀'.repeat(5), accepted: false },
    { value: '😀'.repeat(6), accepted: true },
    { value: 'é'.repeat(6), accepted: true },
    { value: 'e\u0301'.repeat(3), accepted: true },
  ];

  for (const { value, accepted } of passwords) {
    assert.equal(
      passwordLengthRequirementError(value) === null,
      accepted,
      `Unerwartete lokale Mindestlängenprüfung für ${JSON.stringify(value)}.`,
    );
  }
});

test('akzeptiert sechs Buchstaben ohne zusätzliche Zeichenregeln', async () => {
  let updatedPassword;
  const recovery = createPasswordRecovery(createAuth({
    updateUser: async ({ password }) => {
      updatedPassword = password;
      return { error: null };
    },
  }));
  recovery.markRecoverySession(true);

  const password = 'a'.repeat(PASSWORD_MIN_LENGTH);
  await recovery.saveNewPassword(password);

  assert.equal(updatedPassword, password);
  assert.equal(recovery.isPending(), false);
});

test('akzeptiert genau sechs Emoji-Codepoints beim Passwortwechsel', async () => {
  let updatedPassword;
  const recovery = createPasswordRecovery(createAuth({
    updateUser: async ({ password }) => {
      updatedPassword = password;
      return { error: null };
    },
  }));
  recovery.markRecoverySession(true);

  const password = '😀'.repeat(PASSWORD_MIN_LENGTH);
  await recovery.saveNewPassword(password);

  assert.equal(updatedPassword, password);
  assert.equal(recovery.isPending(), false);
});

test('übergibt NFC- und NFD-Passwörter beim Passwortwechsel unverändert', async () => {
  const updatedPasswords = [];
  const passwords = ['é'.repeat(PASSWORD_MIN_LENGTH), 'e\u0301'.repeat(PASSWORD_MIN_LENGTH)];

  for (const password of passwords) {
    const recovery = createPasswordRecovery(createAuth({
      updateUser: async ({ password: receivedPassword }) => {
        updatedPasswords.push(receivedPassword);
        return { error: null };
      },
    }));
    recovery.markRecoverySession(true);
    await recovery.saveNewPassword(password);
  }

  assert.notEqual(passwords[0], passwords[1]);
  assert.equal(passwords[0].normalize('NFD'), passwords[1]);
  assert.deepEqual(updatedPasswords, passwords);
});

test('erlaubt nur den einmaligen Passwortwechsel mit aktueller Sitzung', async () => {
  let updatedPassword;
  const recovery = createPasswordRecovery(createAuth({
    exchangeCodeForSession: async (code) => {
      assert.equal(code, 'one-time-code');
      return { error: null };
    },
    updateUser: async ({ password }) => {
      updatedPassword = password;
      return { error: null };
    },
  }));

  assert.equal(await recovery.handlePasswordResetUrl(recoveryUrl), true);
  assert.equal(recovery.isPending(), true);
  await recovery.saveNewPassword('strong-new-password');
  assert.equal(updatedPassword, 'strong-new-password');
  assert.equal(recovery.isPending(), false);
  await assert.rejects(recovery.saveNewPassword('another-password'), /gültigen Wiederherstellungslink/i);
});

test('weist parallele Passwortwechsel verständlich ab und sendet nur eine Serveranfrage', async () => {
  let updateCalls = 0;
  let finishUpdate;
  let markUpdateStarted;
  const updateStarted = new Promise((resolve) => {
    markUpdateStarted = resolve;
  });
  const recovery = createPasswordRecovery(createAuth({
    updateUser: async () => {
      updateCalls += 1;
      markUpdateStarted();
      return new Promise((resolve) => {
        finishUpdate = resolve;
      });
    },
  }));
  recovery.markRecoverySession(true);

  const firstSave = recovery.saveNewPassword('strong-new-password');
  await updateStarted;
  await assert.rejects(
    recovery.saveNewPassword('another-password'),
    /Passwortwechsel läuft bereits\. Bitte warte/i,
  );
  assert.equal(
    friendlyAuthError(new Error('Der Passwortwechsel läuft bereits. Bitte warte, bis er abgeschlossen ist.')),
    'Der Passwortwechsel läuft bereits. Bitte warte, bis er abgeschlossen ist.',
  );
  assert.equal(updateCalls, 1);

  finishUpdate({ error: null });
  await firstSave;
  assert.equal(updateCalls, 1);
  assert.equal(recovery.isPending(), false);
});

test('behält die Wiederherstellungssitzung nach einem Netzwerkfehler für den erneuten Versuch', async () => {
  let updateAttempts = 0;
  const recovery = createPasswordRecovery(createAuth({
    updateUser: async () => {
      updateAttempts += 1;
      if (updateAttempts === 1) throw new Error('Network request failed');
      return { error: null };
    },
  }));
  recovery.markRecoverySession(true);

  await assert.rejects(
    recovery.saveNewPassword('strong-new-password'),
    /Network request failed/i,
  );
  assert.equal(recovery.isPending(), true);
  assert.equal(
    friendlyAuthError(new Error('Network request failed')),
    'Keine Verbindung möglich. Prüfe deine Internetverbindung und versuche es erneut.',
  );

  await recovery.saveNewPassword('strong-new-password');
  assert.equal(updateAttempts, 2);
  assert.equal(recovery.isPending(), false);
});

test('behält die Wiederherstellungssitzung nach einer vorübergehenden Drosselung', async () => {
  let updateAttempts = 0;
  const recovery = createPasswordRecovery(createAuth({
    updateUser: async () => {
      updateAttempts += 1;
      if (updateAttempts === 1) {
        return {
          error: Object.assign(new Error('Too many requests'), {
            code: 'over_request_rate_limit',
            status: 429,
          }),
        };
      }
      return { error: null };
    },
  }));
  recovery.markRecoverySession(true);

  await assert.rejects(
    recovery.saveNewPassword('strong-new-password'),
    /Too many requests/i,
  );
  assert.equal(recovery.isPending(), true);
  assert.equal(
    friendlyAuthError(Object.assign(new Error('Too many requests'), {
      code: 'over_request_rate_limit',
      status: 429,
    })),
    'Zu viele Versuche in kurzer Zeit. Warte bitte einige Minuten und versuche es dann erneut.',
  );

  await recovery.saveNewPassword('strong-new-password');
  assert.equal(updateAttempts, 2);
  assert.equal(recovery.isPending(), false);
});

test('behält die Recovery-Sitzung nach einem plainen HTTP-503-Fehler beim Passwortwechsel', async () => {
  let updateAttempts = 0;
  const temporaryError = { message: 'Service unavailable', status: 503 };
  const recoveryStorage = createMemoryStorage();
  const recovery = createPasswordRecovery(createAuth({
    updateUser: async ({ password }) => {
      assert.equal(password, 'strong-new-password');
      updateAttempts += 1;
      return updateAttempts === 1 ? { error: temporaryError } : { error: null };
    },
  }), recoveryStorage);

  assert.equal(await recovery.handlePasswordResetUrl(recoveryUrl), true);
  assert.equal(recovery.isPending(), true);
  assert.equal(recoveryStorage.values.size, 1);
  assert.equal(temporaryError instanceof Error, false);

  await assert.rejects(
    recovery.saveNewPassword('strong-new-password'),
    (error) => error === temporaryError,
  );
  assert.equal(recovery.isPending(), true);
  assert.equal(recoveryStorage.values.size, 1);

  await recovery.saveNewPassword('strong-new-password');
  assert.equal(updateAttempts, 2);
  assert.equal(recovery.isPending(), false);
  assert.equal(recoveryStorage.values.size, 0);
});

test('zeigt die Retry-After-Wartezeit und erlaubt danach denselben Wiederherstellungslink erneut', async () => {
  let exchangeAttempts = 0;
  const rateLimitError = Object.assign(new Error('Too many requests'), {
    code: 'over_request_rate_limit',
    status: 429,
    headers: { 'Retry-After': '30' },
  });
  const recovery = createPasswordRecovery(createAuth({
    exchangeCodeForSession: async () => {
      exchangeAttempts += 1;
      return exchangeAttempts === 1 ? { error: rateLimitError } : { error: null };
    },
  }));

  await assert.rejects(recovery.handlePasswordResetUrl(recoveryUrl), /Too many requests/i);
  assert.equal(recovery.isPending(), false);
  assert.equal(
    friendlyAuthError(rateLimitError),
    'Zu viele Versuche in kurzer Zeit. Bitte warte noch 30 Sekunden und versuche es dann erneut.',
  );
  assert.equal(await recovery.handlePasswordResetUrl(recoveryUrl), true);
  assert.equal(exchangeAttempts, 2);
  assert.equal(recovery.isPending(), true);
});

test('behält die Wiederherstellungssitzung bei einem vorübergehenden Sitzungs-Netzwerkfehler', async () => {
  let sessionAttempts = 0;
  const recovery = createPasswordRecovery(createAuth({
    getSession: async () => {
      sessionAttempts += 1;
      if (sessionAttempts === 1) throw new Error('Network request failed');
      return { data: { session: validSession }, error: null };
    },
  }));
  recovery.markRecoverySession(true);

  await assert.rejects(recovery.saveNewPassword('strong-new-password'), /Network request failed/i);
  assert.equal(recovery.isPending(), true);

  await recovery.saveNewPassword('strong-new-password');
  assert.equal(sessionAttempts, 2);
  assert.equal(recovery.isPending(), false);
});

test('verarbeitet Supabase-Recovery-Links ohne CupCal-Flow-Parameter', async () => {
  let exchangedCode;
  const recovery = createPasswordRecovery(createAuth({
    exchangeCodeForSession: async (code) => {
      exchangedCode = code;
      return { error: null };
    },
  }));

  assert.equal(
    await recovery.handlePasswordResetUrl(
      'cupcal-android://auth/reset?code=recovery-code&type=recovery',
    ),
    true,
  );
  assert.equal(exchangedCode, 'recovery-code');
  assert.equal(recovery.isPending(), true);
});

test('übergibt aktuelle und ältere Flow-IDs aus Query und Fragment an Supabase', async (t) => {
  const cases = [
    {
      name: 'sb_flow_id in der Query',
      parameters: '?code=code-query-sb&type=recovery&sb_flow_id=query-sb',
      code: 'code-query-sb',
      flowId: 'query-sb',
    },
    {
      name: 'sb_flow_id im Fragment',
      parameters: '#code=code-fragment-sb&type=recovery&sb_flow_id=fragment-sb',
      code: 'code-fragment-sb',
      flowId: 'fragment-sb',
    },
    {
      name: 'älteres flow_id in der Query',
      parameters: '?code=code-query-legacy&type=recovery&flow_id=query-legacy',
      code: 'code-query-legacy',
      flowId: 'query-legacy',
    },
    {
      name: 'älteres flow_id im Fragment',
      parameters: '#code=code-fragment-legacy&type=recovery&flow_id=fragment-legacy',
      code: 'code-fragment-legacy',
      flowId: 'fragment-legacy',
    },
  ];

  for (const { name, parameters, code, flowId } of cases) {
    await t.test(name, async () => {
      let exchangeArguments;
      const recovery = createPasswordRecovery(createAuth({
        exchangeCodeForSession: async (...args) => {
          exchangeArguments = args;
          return { error: null };
        },
      }));

      assert.equal(
        await recovery.handlePasswordResetUrl(`cupcal-android://auth/reset${parameters}`),
        true,
      );
      assert.deepEqual(exchangeArguments, [
        code,
        { flowId },
      ]);
    });
  }
});

test('ordnet parallele Wiederherstellungslinks mit aktuellen sb_flow_id-Werten korrekt zu', async () => {
  let releaseFirstExchange;
  const firstExchange = new Promise((resolve) => {
    releaseFirstExchange = resolve;
  });
  let releaseNewerExchange;
  const newerExchange = new Promise((resolve) => {
    releaseNewerExchange = resolve;
  });
  const calls = [];
  let activeSessionCode = null;
  const recovery = createPasswordRecovery(createAuth({
    exchangeCodeForSession: (code, options) => {
      calls.push({ code, options });
      if (code === 'older-code') {
        return firstExchange.then((result) => {
          if (!result.error) activeSessionCode = code;
          return result;
        });
      }
      return newerExchange.then((result) => {
        if (!result.error) activeSessionCode = code;
        return result;
      });
    },
  }));
  const olderUrl =
    'cupcal-android://auth/reset?code=older-code&type=recovery&sb_flow_id=older-flow';
  const newerUrl =
    'cupcal-android://auth/reset#code=newer-code&type=recovery&sb_flow_id=newer-flow';

  const olderRequest = recovery.handlePasswordResetUrl(olderUrl);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, [{
    code: 'older-code',
    options: { flowId: 'older-flow' },
  }]);

  const newerRequest = recovery.handlePasswordResetUrl(newerUrl);
  assert.equal(recovery.isPending(), false);
  await Promise.resolve();
  assert.equal(calls.length, 1);

  // The newer exchange must wait, so the older result cannot replace its session.
  releaseFirstExchange({ error: null });
  assert.equal(await olderRequest, true);
  assert.equal(recovery.isPending(), false);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, [
    { code: 'older-code', options: { flowId: 'older-flow' } },
    { code: 'newer-code', options: { flowId: 'newer-flow' } },
  ]);

  releaseNewerExchange({ error: null });
  assert.equal(await newerRequest, true);
  assert.deepEqual(calls, [
    { code: 'older-code', options: { flowId: 'older-flow' } },
    { code: 'newer-code', options: { flowId: 'newer-flow' } },
  ]);
  assert.equal(activeSessionCode, 'newer-code');
  assert.equal(recovery.isPending(), true);
});

test('tauscht einen doppelt zugestellten wartenden Reset-Link nur einmal aus', async () => {
  let releaseOlderExchange;
  const olderExchange = new Promise((resolve) => {
    releaseOlderExchange = resolve;
  });
  let releaseNewerExchange;
  const newerExchange = new Promise((resolve) => {
    releaseNewerExchange = resolve;
  });
  const calls = [];
  const recovery = createPasswordRecovery(createAuth({
    exchangeCodeForSession: (code, options) => {
      calls.push({ code, options });
      return code === 'older-code' ? olderExchange : newerExchange;
    },
  }));
  const olderUrl =
    'cupcal-android://auth/reset?code=older-code&type=recovery&sb_flow_id=older-flow';
  const newerUrl =
    'cupcal-android://auth/reset#code=newer-code&type=recovery&sb_flow_id=newer-flow';

  const olderRequest = recovery.handlePasswordResetUrl(olderUrl);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, [{
    code: 'older-code',
    options: { flowId: 'older-flow' },
  }]);

  const newerStartupRequest = recovery.handlePasswordResetUrl(newerUrl);
  const newerUrlEventRequest = recovery.handlePasswordResetUrl(newerUrl);
  assert.strictEqual(newerUrlEventRequest, newerStartupRequest);
  await Promise.resolve();
  assert.equal(calls.length, 1, 'Der doppelte Link soll während des Wartens keinen zweiten Austausch starten.');

  releaseOlderExchange({ data: { session: validSession }, error: null });
  assert.equal(await olderRequest, true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, [
    { code: 'older-code', options: { flowId: 'older-flow' } },
    { code: 'newer-code', options: { flowId: 'newer-flow' } },
  ]);
  assert.equal(calls.filter(({ code }) => code === 'newer-code').length, 1);

  releaseNewerExchange({
    data: { session: { ...validSession, access_token: 'newer-recovery-access-token' } },
    error: null,
  });
  assert.equal(await newerStartupRequest, true);
  assert.equal(await newerUrlEventRequest, true);
  assert.equal(recovery.isPending(), true);
});

test('führt einen wartenden neuen Reset-Link nach Fehler des älteren mit eigener Flow-ID aus', async () => {
  let rejectOlderExchange;
  const olderExchange = new Promise((_resolve, reject) => {
    rejectOlderExchange = reject;
  });
  let resolveNewerExchange;
  const newerExchange = new Promise((resolve) => {
    resolveNewerExchange = resolve;
  });
  const calls = [];
  const storage = createMemoryStorage();
  const recovery = createPasswordRecovery(createAuth({
    exchangeCodeForSession: (code, options) => {
      calls.push({ code, options });
      return code === 'older-code' ? olderExchange : newerExchange;
    },
  }), storage);
  const olderUrl =
    'cupcal-android://auth/reset?code=older-code&type=recovery&sb_flow_id=older-flow';
  const newerUrl =
    'cupcal-android://auth/reset#code=newer-code&type=recovery&sb_flow_id=newer-flow';

  const olderRequest = recovery.handlePasswordResetUrl(olderUrl);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, [{
    code: 'older-code',
    options: { flowId: 'older-flow' },
  }]);

  const newerRequest = recovery.handlePasswordResetUrl(newerUrl);
  assert.equal(recovery.isPending(), false);
  await Promise.resolve();
  assert.equal(calls.length, 1, 'Der neue Code wartet, bis der ältere Austausch beendet ist.');

  rejectOlderExchange(new Error('Network request failed'));
  await assert.rejects(olderRequest, /Network request failed/i);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, [
    { code: 'older-code', options: { flowId: 'older-flow' } },
    { code: 'newer-code', options: { flowId: 'newer-flow' } },
  ]);
  assert.equal(recovery.isPending(), false);

  resolveNewerExchange({
    data: { session: { ...validSession, access_token: 'newer-recovery-access-token' } },
    error: null,
  });
  assert.equal(await newerRequest, true);
  assert.equal(recovery.isPending(), true);
  assert.equal(storage.values.get('cupcal.password-recovery-user-id'), 'account-a');
  assert.equal(await recovery.restoreRecoverySession(), true);
});

test('ordnet gleichzeitige Wiederherstellungslinks mit Flow-IDs im Fragment korrekt zu', async () => {
  let releaseFirstExchange;
  const firstExchange = new Promise((resolve) => {
    releaseFirstExchange = resolve;
  });
  const calls = [];
  const recovery = createPasswordRecovery(createAuth({
    exchangeCodeForSession: (code, options) => {
      calls.push({ code, options });
      if (code === 'older-code') return firstExchange;
      return Promise.resolve({ error: null });
    },
  }));
  const olderUrl =
    'cupcal-android://auth/reset#code=older-code&type=recovery&flow_id=older-flow';
  const newerUrl =
    'cupcal-android://auth/reset#code=newer-code&type=recovery&flow_id=newer-flow';

  const olderRequest = recovery.handlePasswordResetUrl(olderUrl);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, [{
    code: 'older-code',
    options: { flowId: 'older-flow' },
  }]);

  const newerRequest = recovery.handlePasswordResetUrl(newerUrl);
  assert.equal(recovery.isPending(), false);
  await Promise.resolve();
  assert.equal(calls.length, 1);

  releaseFirstExchange({ error: null });
  assert.equal(await olderRequest, true);
  assert.equal(await newerRequest, true);
  assert.deepEqual(calls, [
    { code: 'older-code', options: { flowId: 'older-flow' } },
    { code: 'newer-code', options: { flowId: 'newer-flow' } },
  ]);
  assert.equal(recovery.isPending(), true);
});

test('verarbeitet ältere Reset-Links mit Code im auth/reset-Pfad', async () => {
  let exchangedCode;
  const recovery = createPasswordRecovery(createAuth({
    exchangeCodeForSession: async (code) => {
      exchangedCode = code;
      return { error: null };
    },
  }));

  assert.equal(
    await recovery.handlePasswordResetUrl(
      'cupcal-android://auth/reset?code=legacy-recovery-code',
    ),
    true,
  );
  assert.equal(exchangedCode, 'legacy-recovery-code');
  assert.equal(recovery.isPending(), true);
});

test('ignoriert Codes auf anderen Deep-Link-Routen', async () => {
  const calls = { exchangeCodeForSession: 0, setSession: 0 };
  const recovery = createPasswordRecovery(createAuth({
    exchangeCodeForSession: async () => {
      calls.exchangeCodeForSession += 1;
      return { error: null };
    },
    setSession: async () => {
      calls.setSession += 1;
      return { error: null };
    },
  }));

  assert.equal(
    await recovery.handlePasswordResetUrl('cupcal-android://auth/confirm?code=confirmation-code'),
    false,
  );
  assert.equal(
    await recovery.handlePasswordResetUrl('cupcal-android://auth/confirm#error_code=otp_expired'),
    false,
  );
  assert.equal(
    await recovery.handlePasswordResetUrl('cupcal-android://auth/confirm?error=access_denied'),
    false,
  );
  assert.deepEqual(calls, { exchangeCodeForSession: 0, setSession: 0 });
});

test('verarbeitet Supabase-Recovery-Sitzungen in URL-Fragmenten ohne CupCal-Flow-Parameter', async () => {
  let receivedSession;
  const recovery = createPasswordRecovery(createAuth({
    setSession: async (session) => {
      receivedSession = session;
      return { error: null };
    },
  }));

  assert.equal(
    await recovery.handlePasswordResetUrl(
      'cupcal-android://auth/reset#access_token=recovery-access&refresh_token=recovery-refresh&type=recovery',
    ),
    true,
  );
  assert.deepEqual(receivedSession, {
    access_token: 'recovery-access',
    refresh_token: 'recovery-refresh',
  });
  assert.equal(recovery.isPending(), true);
});

test('verarbeitet denselben Link aus Kaltstart und URL-Ereignis nur einmal', async () => {
  let exchangeCount = 0;
  let finishExchange;
  let markExchangeStarted;
  const exchangeStarted = new Promise((resolve) => {
    markExchangeStarted = resolve;
  });
  const recovery = createPasswordRecovery(createAuth({
    exchangeCodeForSession: async (code) => {
      assert.equal(code, 'one-time-code');
      exchangeCount += 1;
      markExchangeStarted();
      return new Promise((resolve) => {
        finishExchange = resolve;
      });
    },
  }));

  const coldStart = recovery.handlePasswordResetUrl(recoveryUrl);
  await exchangeStarted;
  const runningAppEvent = recovery.handlePasswordResetUrl(recoveryUrl);

  assert.equal(exchangeCount, 1);
  finishExchange({ error: null });
  assert.equal(await coldStart, true);
  assert.equal(await runningAppEvent, true);
  assert.equal(exchangeCount, 1);
  assert.equal(recovery.isPending(), true);
});

test('verarbeitet ältere Wiederherstellungslinks mit Token im URL-Fragment', async () => {
  let suppliedSession;
  const recovery = createPasswordRecovery(createAuth({
    setSession: async (session) => {
      suppliedSession = session;
      return { error: null };
    },
  }));

  assert.equal(
    await recovery.handlePasswordResetUrl(
      'cupcal-android://auth/reset?flow=cupcal-password-reset#access_token=access&refresh_token=refresh&type=recovery',
    ),
    true,
  );
  assert.deepEqual(suppliedSession, {
    access_token: 'access',
    refresh_token: 'refresh',
  });
  assert.equal(recovery.isPending(), true);
});

const livePasswordTestEnabled =
  process.env.CUPCAL_RUN_SUPABASE_PASSWORD_LIVE_TEST === '1';
const livePasswordSignupTestEnabled =
  process.env.CUPCAL_RUN_SUPABASE_PASSWORD_SIGNUP_LIVE_TEST === '1';

async function findSupabaseUserByEmail(admin, email) {
  const pageSize = 1_000;
  for (let page = 1; ; page += 1) {
    const { data, error } = await admin.listUsers({ page, perPage: pageSize });
    if (error) throw new Error('Supabase konnte das mögliche Testkonto nicht sicher prüfen.');
    const user = data.users.find(
      (candidate) => candidate.email?.toLowerCase() === email.toLowerCase(),
    );
    if (user) return user;
    if (data.users.length < pageSize) return null;
  }
}

function isPrivilegedSupabaseKey(key) {
  if (key.startsWith('sb_secret_')) return true;

  const [, payload] = key.split('.');
  if (!payload) return false;

  try {
    return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')).role === 'service_role';
  } catch {
    return false;
  }
}

test(
  'prüft die Supabase-Passwortgrenze bei einer echten Registrierung mit Wegwerfkonten',
  { skip: !livePasswordSignupTestEnabled },
  async (t) => {
    const supabaseUrl = (
      process.env.SUPABASE_URL ??
      process.env.EXPO_PUBLIC_SUPABASE_URL ??
      ''
    ).trim();
    const publishableKey = (
      process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY ??
      process.env.SUPABASE_PUBLISHABLE_KEY ??
      process.env.SUPABASE_ANON_KEY ??
      ''
    ).trim();
    const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY ?? '').trim();
    const disposableMailbox = (
      process.env.CUPCAL_SUPABASE_PASSWORD_TEST_EMAIL ?? ''
    ).trim();
    assert.ok(supabaseUrl, 'Für den Live-Test fehlt SUPABASE_URL.');
    assert.ok(publishableKey, 'Für den Live-Test fehlt ein öffentlicher Supabase-Key.');
    assert.ok(serviceRoleKey, 'Für die sichere Bereinigung fehlt SUPABASE_SERVICE_ROLE_KEY.');
    assert.ok(disposableMailbox, 'Für eindeutig zustellbare Wegwerf-Adressen fehlt die E-Mail-Adresse des Wegwerf-Kontos.');
    assert.equal(
      isPrivilegedSupabaseKey(publishableKey),
      false,
      'Registrierungen dürfen ausschließlich mit einem öffentlichen Publishable- oder Anon-Key erfolgen.',
    );
    assert.equal(
      isPrivilegedSupabaseKey(serviceRoleKey),
      true,
      'SUPABASE_SERVICE_ROLE_KEY muss ein Supabase-Admin-Key sein und wird ausschließlich zur Bereinigung verwendet.',
    );

    const signupClient = createClient(supabaseUrl, publishableKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const cleanupClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const exactLengthPassword =
      randomUUID().replaceAll('-', '').slice(0, PASSWORD_MIN_LENGTH);
    const cases = [
      {
        label: 'unter der Mindestlänge',
        password: exactLengthPassword.slice(0, PASSWORD_MIN_LENGTH - 1),
        accepted: false,
      },
      {
        label: 'genau an der Mindestlänge',
        password: exactLengthPassword,
        accepted: true,
      },
    ];
    const mailboxSeparator = disposableMailbox.lastIndexOf('@');
    assert.ok(
      mailboxSeparator > 0 && mailboxSeparator < disposableMailbox.length - 1,
      'Die E-Mail-Adresse des Wegwerf-Kontos ist ungültig.',
    );
    const mailboxLocalPart = disposableMailbox.slice(0, mailboxSeparator);
    const mailboxDomain = disposableMailbox.slice(mailboxSeparator + 1);

    for (const sample of cases) {
      await t.test(sample.label, async () => {
        const alias = `+cupcal-${randomUUID().replaceAll('-', '').slice(0, 16)}`;
        assert.ok(
          mailboxLocalPart.length + alias.length <= 64,
          'Die E-Mail-Adresse des Wegwerf-Kontos ist zu lang für eine sichere Testadresse.',
        );
        const email = `${mailboxLocalPart}${alias}@${mailboxDomain}`.toLowerCase();
        let createdUserId = null;
        let cleanupStatus = 'unknown';
        try {
          const { data, error } = await signupClient.auth.signUp({
            email,
            password: sample.password,
            options: {
              data: { cupcal_disposable_password_test: true },
            },
          });
          let user = data?.user;
          const errorMessage =
            typeof error?.message === 'string' ? error.message : '';
          const weakPasswordRejected = Boolean(
            error && (
              error.code === 'weak_password'
              || error.code === 'password_too_short'
              || /password should be at least|password is too short|weak password/i.test(errorMessage)
            ),
          );
          if (user?.id) {
            createdUserId = user.id;
          } else {
            if (sample.accepted || !weakPasswordRejected) {
              user = await findSupabaseUserByEmail(cleanupClient.auth.admin, email);
              if (user?.id) createdUserId = user.id;
              else cleanupStatus = 'not-created';
            }
          }

          if (sample.accepted) {
            assert.equal(
              error,
              null,
              `${sample.label}: Supabase hat die Registrierung unerwartet abgelehnt.`,
            );
            assert.ok(user?.id, 'Supabase hat kein Testkonto zurückgegeben.');
            assert.equal(user.email, email);
            assert.equal(user.user_metadata?.cupcal_disposable_password_test, true);
          } else {
            assert.ok(
              error && (
                error.code === 'weak_password'
                || error.code === 'password_too_short'
                || /password should be at least|password is too short|weak password/i.test(errorMessage)
              ),
              `${sample.label}: Supabase hat die Mindestlänge nicht mit einem Passwortfehler abgelehnt.`,
            );
            cleanupStatus = 'not-created';
            assert.equal(
              user?.id ?? null,
              null,
              'Supabase hat trotz abgelehnter Mindestlänge ein Konto zurückgegeben.',
            );
          }
        } finally {
          try {
            if (createdUserId) {
              const { data, error } =
                await cleanupClient.auth.admin.getUserById(createdUserId);
              assert.ifError(error);
              assert.equal(
                data.user?.email,
                email,
                'Das Testkonto wurde vor der Bereinigung nicht eindeutig bestätigt.',
              );
              const { error: deleteError } =
                await cleanupClient.auth.admin.deleteUser(createdUserId);
              assert.ifError(deleteError);
              cleanupStatus = 'deleted';
            }
          } finally {
            t.diagnostic(`CUPCAL_SIGNUP_CLEANUP_STATUS: ${cleanupStatus}`);
            await Promise.all([
              signupClient.auth.dispose(),
              cleanupClient.auth.dispose(),
            ]);
          }
        }
      });
    }
  },
);

test(
  'vergleicht die Unicode-Mindestlänge mit Supabase über ein entbehrliches Testkonto',
  { skip: !livePasswordTestEnabled },
  async (t) => {
    const supabaseUrl = (
      process.env.SUPABASE_URL ??
      process.env.EXPO_PUBLIC_SUPABASE_URL ??
      ''
    ).trim();
    const publishableKey =
      process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY ??
      process.env.SUPABASE_PUBLISHABLE_KEY ??
      process.env.SUPABASE_ANON_KEY;
    const missingEnv = [
      !supabaseUrl && 'SUPABASE_URL or EXPO_PUBLIC_SUPABASE_URL',
      !process.env.CUPCAL_SUPABASE_PASSWORD_TEST_EMAIL?.trim() &&
        'CUPCAL_SUPABASE_PASSWORD_TEST_EMAIL',
      !process.env.CUPCAL_SUPABASE_PASSWORD_TEST_PASSWORD &&
        'CUPCAL_SUPABASE_PASSWORD_TEST_PASSWORD',
      !publishableKey?.trim() && 'EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY or SUPABASE_ANON_KEY',
    ].filter(Boolean);
    assert.deepEqual(
      missingEnv,
      [],
      `Für den opt-in Live-Test fehlen: ${missingEnv.join(', ')}`,
    );
    assert.equal(
      isPrivilegedSupabaseKey(publishableKey.trim()),
      false,
      'Der Live-Test akzeptiert ausschließlich einen öffentlichen Publishable- oder Anon-Key, keinen Service-Role- oder Secret-Key.',
    );

    const testClient = createClient(
      supabaseUrl,
      publishableKey.trim(),
      { auth: { autoRefreshToken: false, persistSession: false } },
    );
    const email = process.env.CUPCAL_SUPABASE_PASSWORD_TEST_EMAIL.trim();
    const initialPassword = process.env.CUPCAL_SUPABASE_PASSWORD_TEST_PASSWORD;
    let signedInDisposableAccount = false;
    let signedInAccount = false;

    await runDisposablePasswordTest({
      testClient,
      shouldRestorePassword: () => signedInDisposableAccount,
      shouldSignOut: () => signedInAccount,
      restorePassword: () => testClient.auth.updateUser({ password: initialPassword }),
      reportRestoration: (status) => t.diagnostic(`CUPCAL_RESTORE_STATUS: ${status}`),
    }, async () => {
      const { data: signedIn, error: signInError } = await testClient.auth.signInWithPassword({
        email,
        password: initialPassword,
      });
      signedInAccount = Boolean(signedIn?.user);
      assert.ifError(signInError);
      assert.equal(
        signedIn.user?.user_metadata?.cupcal_disposable_password_test,
        true,
        'Das angemeldete Konto ist nicht als cupcal_disposable_password_test markiert. Verwende ausschließlich ein eigens dafür angelegtes Wegwerf-Konto.',
      );
      signedInDisposableAccount = true;

      // Supabase counts UTF-8 bytes; CupCal intentionally keeps its six-codepoint
      // UI rule, which is stricter for multibyte passwords but cannot pass a
      // value that Supabase rejects for being shorter than six UTF-8 bytes.
      const cases = [
        {
          label: 'fünf ASCII-Zeichen',
          password: 'a'.repeat(PASSWORD_MIN_LENGTH - 1),
          localAccepted: false,
          supabaseAccepted: false,
        },
        {
          label: 'sechs ASCII-Zeichen',
          password: 'a'.repeat(PASSWORD_MIN_LENGTH),
          localAccepted: true,
          supabaseAccepted: true,
        },
        {
          label: 'ein Emoji',
          password: '😀',
          localAccepted: false,
          supabaseAccepted: false,
        },
        {
          label: 'Emoji plus ein ASCII-Zeichen (fünf UTF-8-Bytes)',
          password: '😀a',
          localAccepted: false,
          supabaseAccepted: false,
        },
        {
          label: 'Emoji plus zwei ASCII-Zeichen (sechs UTF-8-Bytes)',
          password: '😀aa',
          localAccepted: false,
          supabaseAccepted: true,
        },
        {
          label: 'drei vorkomponierte Akzente (sechs UTF-8-Bytes)',
          password: 'é'.repeat(3),
          localAccepted: false,
          supabaseAccepted: true,
        },
        {
          label: 'zwei Emoji',
          password: '😀'.repeat(2),
          localAccepted: false,
          supabaseAccepted: true,
        },
        {
          label: 'fünf vorkomponierte Akzente',
          password: 'é'.repeat(5),
          localAccepted: false,
          supabaseAccepted: true,
        },
        {
          label: 'fünf Emoji',
          password: '😀'.repeat(PASSWORD_MIN_LENGTH - 1),
          localAccepted: false,
          supabaseAccepted: true,
        },
        {
          label: 'sechs Emoji',
          password: '😀'.repeat(PASSWORD_MIN_LENGTH),
          localAccepted: true,
          supabaseAccepted: true,
        },
        {
          label: 'sechs vorkomponierte Akzente',
          password: 'é'.repeat(PASSWORD_MIN_LENGTH),
          localAccepted: true,
          supabaseAccepted: true,
        },
        {
          label: 'drei zerlegte Akzente',
          password: 'e\u0301'.repeat(3),
          localAccepted: true,
          supabaseAccepted: true,
        },
      ];

      for (const sample of cases) {
        const localAccepted = passwordLengthRequirementError(sample.password) === null;
        assert.equal(
          localAccepted,
          sample.localAccepted,
          `${sample.label}: lokale Codepoint-Zählung ergab ein unerwartetes Ergebnis.`,
        );

        const { error } = await testClient.auth.updateUser({ password: sample.password });
        assert.equal(
          error === null,
          sample.supabaseAccepted,
          `${sample.label}: unerwartete Supabase-Entscheidung${error ? ` (Supabase: ${error.message})` : ''}.`,
        );
      }
    });
  },
);

test(
  'prüft die Unterscheidung von NFC- und NFD-Passwörtern mit einem entbehrlichen Supabase-Konto',
  { skip: !livePasswordTestEnabled },
  async (t) => {
    const supabaseUrl = (
      process.env.SUPABASE_URL ??
      process.env.EXPO_PUBLIC_SUPABASE_URL ??
      ''
    ).trim();
    const publishableKey =
      process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY ??
      process.env.SUPABASE_PUBLISHABLE_KEY ??
      process.env.SUPABASE_ANON_KEY;
    const email = process.env.CUPCAL_SUPABASE_PASSWORD_TEST_EMAIL?.trim();
    const initialPassword = process.env.CUPCAL_SUPABASE_PASSWORD_TEST_PASSWORD;
    const missingEnv = [
      !supabaseUrl && 'SUPABASE_URL or EXPO_PUBLIC_SUPABASE_URL',
      !email && 'CUPCAL_SUPABASE_PASSWORD_TEST_EMAIL',
      !initialPassword && 'CUPCAL_SUPABASE_PASSWORD_TEST_PASSWORD',
      !publishableKey?.trim() && 'EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY or SUPABASE_ANON_KEY',
    ].filter(Boolean);
    assert.deepEqual(
      missingEnv,
      [],
      `Für den opt-in Live-Test fehlen: ${missingEnv.join(', ')}`,
    );
    assert.equal(
      isPrivilegedSupabaseKey(publishableKey.trim()),
      false,
      'Der Live-Test akzeptiert ausschließlich einen öffentlichen Publishable- oder Anon-Key, keinen Service-Role- oder Secret-Key.',
    );

    const testClient = createClient(
      supabaseUrl,
      publishableKey.trim(),
      { auth: { autoRefreshToken: false, persistSession: false } },
    );
    const passwordNfc = 'é'.repeat(PASSWORD_MIN_LENGTH);
    const passwordNfd = 'e\u0301'.repeat(PASSWORD_MIN_LENGTH);
    let disposableUserId = null;
    let currentPassword = initialPassword;

    const signInAsDisposableAccount = async (password) => {
      const { data, error } = await testClient.auth.signInWithPassword({ email, password });
      assert.ifError(error);
      assert.equal(data.user?.id, disposableUserId);
      assert.equal(data.user?.user_metadata?.cupcal_disposable_password_test, true);
      return data;
    };

    await runDisposablePasswordTest({
      testClient,
      shouldRestorePassword: () => Boolean(disposableUserId),
      restorePassword: async () => {
        await testClient.auth.signOut();
        await signInAsDisposableAccount(currentPassword);
        return testClient.auth.updateUser({ password: initialPassword });
      },
      reportRestoration: (status) => t.diagnostic(`CUPCAL_RESTORE_STATUS: ${status}`),
    }, async () => {
      const { data: initialSignIn, error: initialSignInError } =
        await testClient.auth.signInWithPassword({ email, password: initialPassword });
      assert.ifError(initialSignInError);
      assert.equal(
        initialSignIn.user?.user_metadata?.cupcal_disposable_password_test,
        true,
        'Das angemeldete Konto ist nicht als cupcal_disposable_password_test markiert. Verwende ausschließlich ein eigens dafür angelegtes Wegwerf-Konto.',
      );
      disposableUserId = initialSignIn.user.id;

      assert.notEqual(passwordNfc, passwordNfd);
      assert.equal(passwordNfc.normalize('NFD'), passwordNfd);

      const { error: setNfcError } = await testClient.auth.updateUser({ password: passwordNfc });
      assert.ifError(setNfcError);
      currentPassword = passwordNfc;

      await testClient.auth.signOut();
      await signInAsDisposableAccount(passwordNfc);
      await testClient.auth.signOut();

      const { data: nfdWithNfcPassword, error: nfdWithNfcError } =
        await testClient.auth.signInWithPassword({ email, password: passwordNfd });
      assert.ok(
        nfdWithNfcError,
        'Supabase hat NFD als Anmeldepasswort akzeptiert, obwohl das Wegwerf-Konto mit dem unterscheidbaren NFC-Wert aktualisiert wurde.',
      );
      assert.equal(nfdWithNfcPassword.session, null);

      await signInAsDisposableAccount(passwordNfc);
      const { error: setNfdError } = await testClient.auth.updateUser({ password: passwordNfd });
      assert.ifError(setNfdError);
      currentPassword = passwordNfd;

      await testClient.auth.signOut();
      await signInAsDisposableAccount(passwordNfd);
      await testClient.auth.signOut();

      const { data: nfcWithNfdPassword, error: nfcWithNfdError } =
        await testClient.auth.signInWithPassword({ email, password: passwordNfc });
      assert.ok(
        nfcWithNfdError,
        'Supabase hat NFC als Anmeldepasswort akzeptiert, obwohl das Wegwerf-Konto mit dem unterscheidbaren NFD-Wert aktualisiert wurde.',
      );
      assert.equal(nfcWithNfdPassword.session, null);
    });
  },
);

const livePasswordSessionsTestEnabled =
  process.env.CUPCAL_RUN_SUPABASE_PASSWORD_SESSIONS_LIVE_TEST === '1';

test(
  'prüft die zweite Sitzung nach einer Passwortänderung',
  { skip: !livePasswordSessionsTestEnabled },
  async (t) => {
    const supabaseUrl = (
      process.env.SUPABASE_URL ??
      process.env.EXPO_PUBLIC_SUPABASE_URL ??
      ''
    ).trim();
    const publishableKey =
      process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY ??
      process.env.SUPABASE_PUBLISHABLE_KEY ??
      process.env.SUPABASE_ANON_KEY;
    const email = process.env.CUPCAL_SUPABASE_PASSWORD_TEST_EMAIL?.trim();
    const initialPassword = process.env.CUPCAL_SUPABASE_PASSWORD_TEST_PASSWORD;
    const missingEnv = [
      !supabaseUrl && 'SUPABASE_URL or EXPO_PUBLIC_SUPABASE_URL',
      !email && 'CUPCAL_SUPABASE_PASSWORD_TEST_EMAIL',
      !initialPassword && 'CUPCAL_SUPABASE_PASSWORD_TEST_PASSWORD',
      !publishableKey?.trim() && 'EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY or SUPABASE_ANON_KEY',
    ].filter(Boolean);
    assert.deepEqual(
      missingEnv,
      [],
      `Für den Sitzungs-Live-Test fehlen: ${missingEnv.join(', ')}`,
    );
    assert.equal(
      isPrivilegedSupabaseKey(publishableKey.trim()),
      false,
      'Der Live-Test akzeptiert ausschließlich einen öffentlichen Publishable- oder Anon-Key.',
    );

    const testClient = createClient(
      supabaseUrl,
      publishableKey.trim(),
      {
        auth: {
          autoRefreshToken: false,
          persistSession: false,
          storageKey: 'cupcal-password-session-device-a',
        },
      },
    );
    const otherDeviceClient = createClient(
      supabaseUrl,
      publishableKey.trim(),
      {
        auth: {
          autoRefreshToken: false,
          persistSession: false,
          storageKey: 'cupcal-password-session-device-b',
        },
      },
    );
    const recovery = createPasswordRecovery(testClient.auth);
    const changedPassword = `CupCal-${randomUUID()}-test!`;
    let disposableUserId = null;
    let disposableAccountVerified = false;
    let passwordChangeAttempted = false;
    let currentPassword = initialPassword;

    try {
      await runDisposablePasswordTest({
        testClient,
        shouldRestorePassword: () => disposableAccountVerified && passwordChangeAttempted,
        shouldSignOut: () => disposableAccountVerified,
        restorePassword: async () => {
          let lastError = null;
          for (const candidate of [...new Set([currentPassword, initialPassword])]) {
            const { data, error } = await testClient.auth.signInWithPassword({
              email,
              password: candidate,
            });
            if (error) {
              lastError = error;
              continue;
            }
            if (
              data.user?.id !== disposableUserId
              || data.user?.user_metadata?.cupcal_disposable_password_test !== true
            ) {
              lastError = new Error('Die Sitzung gehört nicht zum markierten Wegwerf-Konto.');
              continue;
            }
            if (candidate === initialPassword) return { error: null };
            return testClient.auth.updateUser({ password: initialPassword });
          }
          return { error: lastError ?? new Error('Das Wegwerf-Passwort konnte nicht bestätigt werden.') };
        },
        reportRestoration: (status) => t.diagnostic(`CUPCAL_RESTORE_STATUS: ${status}`),
      }, async () => {
        const { data: firstDevice, error: firstSignInError } =
          await testClient.auth.signInWithPassword({ email, password: initialPassword });
        assert.ifError(firstSignInError);
        assert.equal(
          firstDevice.user?.user_metadata?.cupcal_disposable_password_test,
          true,
          'Verwende ausschließlich das ausdrücklich markierte Wegwerf-Konto.',
        );
        disposableUserId = firstDevice.user.id;
        disposableAccountVerified = true;
        recovery.markRecoverySession(true, disposableUserId);

        const { data: secondDevice, error: secondSignInError } =
          await otherDeviceClient.auth.signInWithPassword({ email, password: initialPassword });
        assert.ifError(secondSignInError);
        assert.equal(secondDevice.user?.id, disposableUserId);
        assert.equal(
          secondDevice.user?.user_metadata?.cupcal_disposable_password_test,
          true,
          'Die zweite Sitzung muss zum selben markierten Wegwerf-Konto gehören.',
        );

        passwordChangeAttempted = true;
        currentPassword = changedPassword;
        // Two independent Supabase clients model separate device sessions.
        // CupCal's recovery service performs the same updateUser password operation.
        await recovery.saveNewPassword(changedPassword);

        const accessResult = await otherDeviceClient.auth.getUser();
        const accessErrorCode = String(accessResult.error?.code ?? '').toLowerCase();
        const accessErrorStatus = Number(
          accessResult.error?.status ?? accessResult.error?.statusCode ?? 0,
        );
        const accessStatus = !accessResult.error
          && accessResult.data.user?.id === disposableUserId
          ? 'accepted'
          : [400, 401, 403].includes(accessErrorStatus)
            || ['bad_jwt', 'invalid_jwt', 'invalid_token', 'session_not_found', 'user_not_found']
              .includes(accessErrorCode)
            ? 'rejected'
            : 'unknown';
        const refreshResult = await otherDeviceClient.auth.refreshSession();
        const refreshErrorCode = String(refreshResult.error?.code ?? '').toLowerCase();
        const refreshErrorStatus = Number(
          refreshResult.error?.status ?? refreshResult.error?.statusCode ?? 0,
        );
        const refreshStatus = !refreshResult.error
          && refreshResult.data.session?.user.id === disposableUserId
          ? 'accepted'
          : [400, 401, 403].includes(refreshErrorStatus)
            || ['invalid_refresh_token', 'refresh_token_not_found', 'invalid_grant']
              .includes(refreshErrorCode)
            ? 'rejected'
            : 'unknown';

        t.diagnostic(`CUPCAL_OTHER_DEVICE_ACCESS_STATUS: ${accessStatus}`);
        t.diagnostic(`CUPCAL_OTHER_DEVICE_REFRESH_STATUS: ${refreshStatus}`);
        assert.notEqual(accessStatus, 'unknown', 'Der Zugriff der zweiten Sitzung blieb ungeklärt.');
        assert.notEqual(refreshStatus, 'unknown', 'Die Erneuerung der zweiten Sitzung blieb ungeklärt.');
      });
    } finally {
      if (disposableAccountVerified) {
        await otherDeviceClient.auth.signOut({ scope: 'local' }).catch(() => undefined);
      }
      await otherDeviceClient.auth.dispose();
    }
  },
);

const livePasswordRecoveryTestEnabled =
  process.env.CUPCAL_RUN_SUPABASE_PASSWORD_RECOVERY_LIVE_TEST === '1';

test(
  'prüft die Passwortgrenze in einer echten Supabase-Wiederherstellungssitzung',
  { skip: !livePasswordRecoveryTestEnabled },
  async (t) => {
    const supabaseUrl = (
      process.env.SUPABASE_URL ??
      process.env.EXPO_PUBLIC_SUPABASE_URL ??
      ''
    ).trim();
    const publishableKey =
      process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY ??
      process.env.SUPABASE_PUBLISHABLE_KEY ??
      process.env.SUPABASE_ANON_KEY;
    const recoveryLink = process.env.CUPCAL_SUPABASE_PASSWORD_RECOVERY_TEST_LINK?.trim();
    const missingEnv = [
      !supabaseUrl && 'SUPABASE_URL or EXPO_PUBLIC_SUPABASE_URL',
      !process.env.CUPCAL_SUPABASE_PASSWORD_TEST_EMAIL?.trim() &&
        'CUPCAL_SUPABASE_PASSWORD_TEST_EMAIL',
      !process.env.CUPCAL_SUPABASE_PASSWORD_TEST_PASSWORD &&
        'CUPCAL_SUPABASE_PASSWORD_TEST_PASSWORD',
      !recoveryLink && 'CUPCAL_SUPABASE_PASSWORD_RECOVERY_TEST_LINK',
      !publishableKey?.trim() && 'EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY or SUPABASE_ANON_KEY',
    ].filter(Boolean);
    assert.deepEqual(
      missingEnv,
      [],
      `Für den opt-in Wiederherstellungs-Live-Test fehlen: ${missingEnv.join(', ')}`,
    );
    assert.equal(
      isPrivilegedSupabaseKey(publishableKey.trim()),
      false,
      'Der Live-Test akzeptiert ausschließlich einen öffentlichen Publishable- oder Anon-Key, keinen Service-Role- oder Secret-Key.',
    );

    const testClient = createClient(
      supabaseUrl,
      publishableKey.trim(),
      { auth: { autoRefreshToken: false, persistSession: false } },
    );
    const recovery = createPasswordRecovery(testClient.auth);
    const email = process.env.CUPCAL_SUPABASE_PASSWORD_TEST_EMAIL.trim();
    const initialPassword = process.env.CUPCAL_SUPABASE_PASSWORD_TEST_PASSWORD;
    let disposableUserId = null;
    let verifiedRecoveryUserId = null;

    await runDisposablePasswordTest({
      testClient,
      shouldRestorePassword: () =>
        Boolean(verifiedRecoveryUserId && verifiedRecoveryUserId === disposableUserId),
      restorePassword: () => testClient.auth.updateUser({ password: initialPassword }),
      reportRestoration: (status) => t.diagnostic(`CUPCAL_RESTORE_STATUS: ${status}`),
    }, async () => {
      const { data: signedIn, error: signInError } = await testClient.auth.signInWithPassword({
        email,
        password: initialPassword,
      });
      assert.ifError(signInError);
      assert.equal(
        signedIn.user?.user_metadata?.cupcal_disposable_password_test,
        true,
        'Das angemeldete Konto ist nicht als cupcal_disposable_password_test markiert. Verwende ausschließlich ein eigens dafür angelegtes Wegwerf-Konto.',
      );
      disposableUserId = signedIn.user.id;

      const parsedLink = new URL(recoveryLink);
      const query = parsedLink.searchParams;
      const fragment = new URLSearchParams(parsedLink.hash.replace(/^#/, ''));
      const getParameter = (name) => query.get(name) ?? fragment.get(name);
      const token = getParameter('token_hash') ?? getParameter('token');
      const linkType = getParameter('type');

      await testClient.auth.signOut();

      if (token && linkType === 'recovery') {
        const { error } = await testClient.auth.verifyOtp({
          token_hash: token,
          type: 'recovery',
        });
        assert.ifError(error);
        recovery.markRecoverySession(true);
      } else {
        assert.equal(
          await recovery.handlePasswordResetUrl(recoveryLink),
          true,
          'Der Link muss ein echter Recovery-Link aus Supabase oder eine CupCal-Wiederherstellungsadresse mit Sitzungscode sein.',
        );
      }

      const { data: recoverySession, error: sessionError } = await testClient.auth.getSession();
      assert.ifError(sessionError);
      assert.ok(recoverySession.session, 'Der Wiederherstellungslink hat keine Sitzung erzeugt.');
      assert.equal(
        recoverySession.session.user.id,
        disposableUserId,
        'Der Wiederherstellungslink gehört nicht zum markierten Wegwerf-Konto.',
      );
      verifiedRecoveryUserId = recoverySession.session.user.id;
      assert.equal(recovery.isPending(), true);

      await assert.rejects(
        recovery.saveNewPassword('a'.repeat(PASSWORD_MIN_LENGTH - 1)),
        new RegExp(`mindestens ${PASSWORD_MIN_LENGTH} Zeichen lang sein`, 'i'),
      );
      assert.equal(
        recovery.isPending(),
        true,
        'Die Ablehnung des zu kurzen Passworts darf die echte Wiederherstellungssitzung nicht verbrauchen.',
      );

      const recoveredPassword = 'a'.repeat(PASSWORD_MIN_LENGTH);
      await recovery.saveNewPassword(recoveredPassword);
      assert.equal(recovery.isPending(), false);

      const { data: signedInWithRecoveredPassword, error: recoveredPasswordSignInError } =
        await testClient.auth.signInWithPassword({
          email,
          password: recoveredPassword,
        });
      assert.ifError(recoveredPasswordSignInError);
      assert.equal(
        signedInWithRecoveredPassword.user?.id,
        disposableUserId,
        'Das sechsstellige Wiederherstellungspasswort muss sich beim selben Wegwerf-Konto anmelden.',
      );
      assert.equal(
        signedInWithRecoveredPassword.user?.user_metadata?.cupcal_disposable_password_test,
        true,
        'Die Anmeldung mit dem Wiederherstellungspasswort muss weiterhin das markierte Wegwerf-Konto betreffen.',
      );
    });
  },
);

test(
  'weist einen Recovery-Link von Konto B für Konto A ab und erhält beide Passwörter',
  { skip: !livePasswordRecoveryTestEnabled },
  async () => {
    const supabaseUrl = (
      process.env.SUPABASE_URL ??
      process.env.EXPO_PUBLIC_SUPABASE_URL ??
      ''
    ).trim();
    const publishableKey =
      process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY ??
      process.env.SUPABASE_PUBLISHABLE_KEY ??
      process.env.SUPABASE_ANON_KEY;
    const recoveryLinkForAccountB =
      process.env.CUPCAL_SUPABASE_FOREIGN_PASSWORD_RECOVERY_TEST_LINK?.trim();
    const accountAEmail = process.env.CUPCAL_SUPABASE_PASSWORD_TEST_EMAIL?.trim();
    const accountAPassword = process.env.CUPCAL_SUPABASE_PASSWORD_TEST_PASSWORD;
    const accountBEmail = process.env.CUPCAL_SUPABASE_FOREIGN_PASSWORD_TEST_EMAIL?.trim();
    const accountBPassword = process.env.CUPCAL_SUPABASE_FOREIGN_PASSWORD_TEST_PASSWORD;
    const missingEnv = [
      !supabaseUrl && 'SUPABASE_URL or EXPO_PUBLIC_SUPABASE_URL',
      !accountAEmail && 'CUPCAL_SUPABASE_PASSWORD_TEST_EMAIL',
      !accountAPassword && 'CUPCAL_SUPABASE_PASSWORD_TEST_PASSWORD',
      !accountBEmail && 'CUPCAL_SUPABASE_FOREIGN_PASSWORD_TEST_EMAIL',
      !accountBPassword && 'CUPCAL_SUPABASE_FOREIGN_PASSWORD_TEST_PASSWORD',
      !recoveryLinkForAccountB && 'CUPCAL_SUPABASE_FOREIGN_PASSWORD_RECOVERY_TEST_LINK',
      !publishableKey?.trim() && 'EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY or SUPABASE_ANON_KEY',
    ].filter(Boolean);
    assert.deepEqual(
      missingEnv,
      [],
      `Für den opt-in Fremdlink-Live-Test fehlen: ${missingEnv.join(', ')}`,
    );
    assert.equal(
      isPrivilegedSupabaseKey(publishableKey.trim()),
      false,
      'Der Live-Test akzeptiert ausschließlich einen öffentlichen Publishable- oder Anon-Key, keinen Service-Role- oder Secret-Key.',
    );

    const testClient = createClient(
      supabaseUrl,
      publishableKey.trim(),
      { auth: { autoRefreshToken: false, persistSession: false } },
    );
    const auth = testClient.auth;
    const recovery = createPasswordRecovery(auth);
    let accountAUserId = null;
    let accountBUserId = null;
    let recoveredUserId = null;
    let passwordUpdateAttempts = 0;

    const verifyOtp = auth.verifyOtp.bind(auth);
    auth.verifyOtp = async (...args) => {
      const result = await verifyOtp(...args);
      recoveredUserId =
        result.data?.session?.user?.id ?? result.data?.user?.id ?? null;
      return result;
    };
    const exchangeCodeForSession = auth.exchangeCodeForSession.bind(auth);
    auth.exchangeCodeForSession = async (...args) => {
      const result = await exchangeCodeForSession(...args);
      recoveredUserId = result.data?.session?.user?.id ?? null;
      return result;
    };
    auth.updateUser = async () => {
      passwordUpdateAttempts += 1;
      throw new Error('Der Fremdlink-Live-Test blockiert Passwortänderungen.');
    };

    await runDisposablePasswordTest({
      testClient,
      shouldRestorePassword: () => false,
    }, async () => {
      const { data: signedInB, error: signInBError } =
        await auth.signInWithPassword({ email: accountBEmail, password: accountBPassword });
      assert.ifError(signInBError);
      assert.equal(
        signedInB.user?.user_metadata?.cupcal_disposable_password_test,
        true,
        'Konto B ist nicht als Wegwerf-Konto markiert.',
      );
      accountBUserId = signedInB.user.id;
      await auth.signOut();

      const { data: signedInA, error: signInAError } =
        await auth.signInWithPassword({ email: accountAEmail, password: accountAPassword });
      assert.ifError(signInAError);
      assert.equal(
        signedInA.user?.user_metadata?.cupcal_disposable_password_test,
        true,
        'Konto A ist nicht als Wegwerf-Konto markiert.',
      );
      accountAUserId = signedInA.user.id;
      assert.notEqual(accountAUserId, accountBUserId, 'Die Wegwerf-Konten A und B müssen verschieden sein.');

      const handlerError = await recovery.handlePasswordResetUrl(recoveryLinkForAccountB)
        .then(() => null, (error) => error);
      const saveError = await recovery.saveNewPassword('cupcal-foreign-link-blocked')
        .then(() => null, (error) => error);

      await auth.signOut();
      const { data: unchangedA, error: unchangedAError } =
        await auth.signInWithPassword({ email: accountAEmail, password: accountAPassword });
      assert.ifError(unchangedAError);
      assert.equal(unchangedA.user?.id, accountAUserId);
      await auth.signOut();

      const { data: unchangedB, error: unchangedBError } =
        await auth.signInWithPassword({ email: accountBEmail, password: accountBPassword });
      assert.ifError(unchangedBError);
      assert.equal(unchangedB.user?.id, accountBUserId);
      await auth.signOut();

      assert.equal(recoveredUserId, accountBUserId, 'Der verwendete Recovery-Link muss zu Konto B gehören.');
      assert.notEqual(recoveredUserId, accountAUserId);
      assert.match(
        handlerError?.message ?? '',
        /Wiederherstellungslink gehört zu einem anderen Konto/i,
        'Der Recovery-Link von Konto B muss für die bestehende Sitzung von Konto A abgewiesen werden.',
      );
      assert.match(
        saveError?.message ?? '',
        /gültigen Wiederherstellungslink/i,
        'Nach der Ablehnung darf keine Recovery-Sitzung für einen Passwortwechsel freigegeben sein.',
      );
      assert.equal(passwordUpdateAttempts, 0, 'Vor der Ablehnung darf kein Passwortupdate gesendet werden.');
    });
  },
);
