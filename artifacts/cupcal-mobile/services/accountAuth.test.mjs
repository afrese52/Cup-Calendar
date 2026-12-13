import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ACCOUNT_CONFIRMATION_RESEND_COOLDOWN_SECONDS,
  confirmEmailCode,
  emailConfirmationLinkError,
  friendlyAuthError,
  getRateLimitRetryAfterSeconds,
  resendAccountConfirmation,
  SESSION_PERSISTENCE_ERROR_CODE,
  signOutAccount,
  submitAccountAuth,
  watchAuthSession,
} from './accountAuth.ts';

const savedSession = {
  access_token: 'test-access-token',
  refresh_token: 'test-refresh-token',
  token_type: 'bearer',
  expires_in: 3600,
  expires_at: 1_900_000_000,
  user: { id: 'test-user-id', email: 'test@example.invalid' },
};

test('tauscht den Bestätigungscode nur mit einer gültigen Sitzung ein', async (t) => {
  await t.test('übergibt den Code an Supabase und liefert die Sitzung zurück', async () => {
    let exchangedCode;
    let exchangedOptions;
    const session = await confirmEmailCode({
      exchangeCodeForSession: async (code, options) => {
        exchangedCode = code;
        exchangedOptions = options;
        return { data: { session: savedSession }, error: null };
      },
    }, 'email-confirmation-code', 'confirmation-flow-id');

    assert.equal(exchangedCode, 'email-confirmation-code');
    assert.deepEqual(exchangedOptions, { flowId: 'confirmation-flow-id' });
    assert.equal(session, savedSession);
  });

  await t.test('lehnt einen fehlenden Code oder eine fehlende Sitzung ab', async () => {
    await assert.rejects(
      confirmEmailCode({ exchangeCodeForSession: async () => ({
        data: { session: null },
        error: null,
      }) }, ''),
      /Bestätigungslink enthält keinen gültigen Code/i,
    );
    await assert.rejects(
      confirmEmailCode({ exchangeCodeForSession: async () => ({
        data: { session: null },
        error: null,
      }) }, 'email-confirmation-code'),
      /keine gültige Sitzung/i,
    );
  });

  await t.test('reicht abgelaufene oder bereits verwendete Codes als Fehler durch', async () => {
    await assert.rejects(
      confirmEmailCode({ exchangeCodeForSession: async () => ({
        data: { session: null },
        error: new Error('Email link is invalid or has expired'),
      }) }, 'expired-code'),
      /invalid or has expired/i,
    );
  });
});

test('ermöglicht nach fehlgeschlagener Sitzungsablage eine normale Anmeldung', async () => {
  const persistenceError = Object.assign(
    new Error('Die Sitzung konnte nicht gespeichert werden.'),
    { code: 'cupcal_session_persistence_failed' },
  );
  let signInCalls = 0;
  const auth = createAuth({
    exchangeCodeForSession: async () => { throw persistenceError; },
    signInWithPassword: async () => {
      signInCalls += 1;
      return { error: null };
    },
  });

  await assert.rejects(
    confirmEmailCode(auth, 'already-consumed-confirmation-code'),
    (error) => error === persistenceError,
  );
  assert.deepEqual(await submitAccountAuth(auth, {
    mode: 'sign-in',
    email: 'test@example.invalid',
    password: 'test-password',
    requestPasswordReset: async () => {},
  }), {
    ok: true,
    message: 'Du bist angemeldet.',
  });
  assert.equal(signInCalls, 1);
});

test('übersetzt Fehler aus Bestätigungslinks in klare deutsche Hinweise', async (t) => {
  await t.test('abgelaufener oder wiederverwendeter Link', () => {
    assert.equal(
      emailConfirmationLinkError('access_denied', 'Email link is invalid or has expired'),
      'Der Bestätigungslink ist ungültig, abgelaufen oder wurde bereits verwendet. Bitte fordere einen neuen an.',
    );
  });
  await t.test('bereits bestätigte Adresse', () => {
    assert.equal(
      emailConfirmationLinkError('email_already_confirmed'),
      'Diese E-Mail-Adresse ist bereits bestätigt. Melde dich in CupCal an.',
    );
  });
  await t.test('fehlender PKCE-Nachweis bei anderem Gerät', () => {
    assert.match(
      emailConfirmationLinkError(
        'pkce_code_verifier_not_found',
        'PKCE code verifier not found in storage',
      ),
      /Gerät, auf dem du CupCal registriert hast/,
    );
  });
  await t.test('unbekannte Fehler bleiben allgemein verständlich', () => {
    assert.equal(emailConfirmationLinkError('unknown_error'), null);
  });
});

function createAuth(overrides = {}) {
  return {
    signInWithPassword: async () => ({ error: null }),
    signUp: async () => ({ data: { session: savedSession }, error: null }),
    signOut: async () => ({ error: null }),
    getSession: async () => ({ data: { session: null }, error: null }),
    onAuthStateChange: () => ({
      data: { subscription: { unsubscribe() {} } },
    }),
    ...overrides,
  };
}

test('bereinigt die E-Mail und lässt Passwort-Leerzeichen unverändert', async () => {
  let receivedCredentials;
  const result = await submitAccountAuth(createAuth({
    signInWithPassword: async (credentials) => {
      receivedCredentials = credentials;
      return { error: null };
    },
  }), {
    mode: 'sign-in',
    email: '  test@example.invalid ',
    password: '  test-password  ',
    requestPasswordReset: async () => {},
  });

  assert.deepEqual(receivedCredentials, {
    email: 'test@example.invalid',
    password: '  test-password  ',
  });
  assert.deepEqual(result, { ok: true, message: 'Du bist angemeldet.' });
});

test('übergibt NFC- und NFD-Passwörter bei der Anmeldung unverändert', async () => {
  const receivedPasswords = [];
  const passwordNfc = 'é'.repeat(6);
  const passwordNfd = 'e\u0301'.repeat(6);
  const auth = createAuth({
    signInWithPassword: async ({ password }) => {
      receivedPasswords.push(password);
      return { error: null };
    },
  });

  for (const password of [passwordNfc, passwordNfd]) {
    const result = await submitAccountAuth(auth, {
      mode: 'sign-in',
      email: 'test@example.invalid',
      password,
      requestPasswordReset: async () => {},
    });
    assert.equal(result.ok, true);
  }

  assert.notEqual(passwordNfc, passwordNfd);
  assert.equal(passwordNfc.normalize('NFD'), passwordNfd);
  assert.deepEqual(receivedPasswords, [passwordNfc, passwordNfd]);
});

test('übergibt NFC- und NFD-Passwörter bei der Registrierung unverändert', async () => {
  const receivedPasswords = [];
  const passwordNfc = 'é'.repeat(6);
  const passwordNfd = 'e\u0301'.repeat(6);
  const auth = createAuth({
    signUp: async ({ password }) => {
      receivedPasswords.push(password);
      return { data: { session: null }, error: null };
    },
  });

  for (const password of [passwordNfc, passwordNfd]) {
    const result = await submitAccountAuth(auth, {
      mode: 'sign-up',
      email: 'test@example.invalid',
      password,
      emailConfirmationRedirectTo: 'cupcal-android://auth/confirm',
      requestPasswordReset: async () => {},
    });
    assert.equal(result.ok, true);
  }

  assert.notEqual(passwordNfc, passwordNfd);
  assert.equal(passwordNfc.normalize('NFD'), passwordNfd);
  assert.deepEqual(receivedPasswords, [passwordNfc, passwordNfd]);
});

test('lässt bestehende Konten mit einem kurzen Passwort anmelden', async () => {
  let receivedCredentials;
  const result = await submitAccountAuth(createAuth({
    signInWithPassword: async (credentials) => {
      receivedCredentials = credentials;
      return { error: null };
    },
  }), {
    mode: 'sign-in',
    email: 'test@example.invalid',
    password: '12345',
    requestPasswordReset: async () => {},
  });

  assert.deepEqual(receivedCredentials, {
    email: 'test@example.invalid',
    password: '12345',
  });
  assert.deepEqual(result, { ok: true, message: 'Du bist angemeldet.' });
});

test('übersetzt Supabase-Fehler für kurze Bestandskennwörter als Anmeldefehler', async (t) => {
  const expectedError =
    'E-Mail-Adresse oder Passwort stimmen nicht. Prüfe deine Eingaben oder fordere einen neuen Passwort-Link an.';
  const cases = [
    ['Mindestlängenmeldung', new Error('Password should be at least 6 characters')],
    ['Supabase-Fehlercode', Object.assign(new Error('Invalid request'), { code: 'weak_password' })],
    ['älterer Supabase-Fehlercode', Object.assign(new Error('Invalid request'), { code: 'password_too_short' })],
  ];

  for (const [name, authError] of cases) {
    await t.test(name, async () => {
      let receivedCredentials;
      const result = await submitAccountAuth(createAuth({
        signInWithPassword: async (credentials) => {
          receivedCredentials = credentials;
          return { error: authError };
        },
      }), {
        mode: 'sign-in',
        email: 'test@example.invalid',
        password: '12345',
        requestPasswordReset: async () => {},
      });

      assert.deepEqual(receivedCredentials, {
        email: 'test@example.invalid',
        password: '12345',
      });
      assert.deepEqual(result, { ok: false, error: expectedError });
    });
  }
});

test('zeigt einen verständlichen Fehler bei abgelehnter Anmeldung', async () => {
  const result = await submitAccountAuth(createAuth({
    signInWithPassword: async () => ({
      error: new Error('Invalid login credentials'),
    }),
  }), {
    mode: 'sign-in',
    email: 'test@example.invalid',
    password: 'wrong-password',
    requestPasswordReset: async () => {},
  });

  assert.deepEqual(result, {
    ok: false,
    error: 'E-Mail-Adresse oder Passwort stimmen nicht. Prüfe deine Eingaben oder fordere einen neuen Passwort-Link an.',
  });
});

test('meldet bei fehlgeschlagener Sitzungsablage keine erfolgreiche Passwortanmeldung', async () => {
  const persistenceError = Object.assign(
    new Error('Die Sitzung konnte nicht gespeichert werden.'),
    { code: SESSION_PERSISTENCE_ERROR_CODE },
  );
  const result = await submitAccountAuth(createAuth({
    signInWithPassword: async () => { throw persistenceError; },
  }), {
    mode: 'sign-in',
    email: 'test@example.invalid',
    password: 'test-password',
    requestPasswordReset: async () => {},
  });

  assert.deepEqual(result, {
    ok: false,
    error: 'Die Anmeldung konnte auf diesem Gerät nicht gespeichert werden. Du bist nicht angemeldet. Prüfe den Gerätespeicher und versuche es erneut.',
  });
});

test('vereinheitlicht kontobezogene Ablehnungen und verbirgt Supabase-Details', async (t) => {
  const expectedError =
    'E-Mail-Adresse oder Passwort stimmen nicht. Prüfe deine Eingaben oder fordere einen neuen Passwort-Link an.';
  const cases = [
    [
      'falsches Passwort',
      Object.assign(new Error('Invalid login credentials'), {
        code: 'invalid_credentials',
        status: 400,
      }),
    ],
    [
      'unbekannte E-Mail-Adresse',
      Object.assign(new Error('User not found for private-probe@example.invalid'), {
        code: 'user_not_found',
        status: 400,
      }),
    ],
    [
      'nicht bestätigte E-Mail-Adresse',
      Object.assign(new Error('Email not confirmed for private-probe@example.invalid'), {
        code: 'email_not_confirmed',
        status: 400,
      }),
    ],
  ];

  for (const [name, authError] of cases) {
    await t.test(name, async () => {
      const result = await submitAccountAuth(createAuth({
        signInWithPassword: async () => ({ error: authError }),
      }), {
        mode: 'sign-in',
        email: 'test@example.invalid',
        password: 'wrong-password',
        requestPasswordReset: async () => {},
      });

      assert.deepEqual(result, { ok: false, error: expectedError });
      assert.doesNotMatch(
        result.error,
        /private-probe@example\.invalid|user_not_found|email_not_confirmed|invalid_credentials|HTTP 400|\b400\b/i,
      );
    });
  }
});

test('erkennt native und Supabase-spezifische Netzwerkfehler', async (t) => {
  const expected =
    'Keine Verbindung möglich. Prüfe deine Internetverbindung und versuche es erneut.';
  const cases = [
    ['iOS-Fehler ohne Netzwerkbegriff', new TypeError('Load failed')],
    ['Supabase-Wiederholungsfehler', Object.assign(new Error('Request failed'), {
      name: 'AuthRetryableFetchError',
    })],
  ];

  for (const [name, error] of cases) {
    await t.test(name, () => {
      assert.equal(friendlyAuthError(error), expected);
    });
  }
});

test('erlaubt nach einem abgelehnten Netzwerkversuch eine erneute Anmeldung', async () => {
  const receivedCredentials = [];
  const auth = createAuth({
    signInWithPassword: async (credentials) => {
      receivedCredentials.push(credentials);
      if (receivedCredentials.length === 1) {
        throw new TypeError('Network request failed');
      }
      return { error: null };
    },
  });
  const options = {
    mode: 'sign-in',
    email: 'test@example.invalid',
    password: 'test-password',
    requestPasswordReset: async () => {},
  };

  assert.deepEqual(await submitAccountAuth(auth, options), {
    ok: false,
    error: 'Keine Verbindung möglich. Prüfe deine Internetverbindung und versuche es erneut.',
  });
  assert.deepEqual(await submitAccountAuth(auth, options), {
    ok: true,
    message: 'Du bist angemeldet.',
  });
  assert.deepEqual(receivedCredentials, [
    { email: 'test@example.invalid', password: 'test-password' },
    { email: 'test@example.invalid', password: 'test-password' },
  ]);
});

test('registriert erfolgreich mit und ohne sofortige Sitzung', async (t) => {
  await t.test('Konto wird direkt angemeldet', async () => {
    let receivedSignUpOptions;
    const result = await submitAccountAuth(createAuth({
      signUp: async (credentials) => {
        receivedSignUpOptions = credentials;
        return { data: { session: savedSession }, error: null };
      },
    }), {
      mode: 'sign-up',
      email: 'test@example.invalid',
      password: 'test-password',
      emailConfirmationRedirectTo: 'cupcal-android://auth/confirm',
      requestPasswordReset: async () => {},
    });

    assert.deepEqual(receivedSignUpOptions, {
      email: 'test@example.invalid',
      password: 'test-password',
      options: { emailRedirectTo: 'cupcal-android://auth/confirm' },
    });
    assert.deepEqual(result, {
      ok: true,
      message: 'Dein Konto ist erstellt und du bist angemeldet.',
      clearPassword: true,
    });
  });

  await t.test('E-Mail-Bestätigung ist noch erforderlich', async () => {
    const result = await submitAccountAuth(createAuth({
      signUp: async () => ({ data: { session: null }, error: null }),
    }), {
      mode: 'sign-up',
      email: 'test@example.invalid',
      password: 'test-password',
      emailConfirmationRedirectTo: 'cupcal-android://auth/confirm',
      requestPasswordReset: async () => {},
    });

    assert.deepEqual(result, {
      ok: true,
      message: 'Dein Konto ist erstellt. Bitte bestätige deine E-Mail-Adresse über den Link in deinem Postfach.',
      clearPassword: true,
      emailConfirmationRequired: true,
    });
  });
});

test('prüft die Unicode-Mindestlänge vor der Registrierung', async (t) => {
  await t.test('weist fünf Emoji-Codepoints ohne Supabase-Aufruf ab', async () => {
    let called = false;
    const password = '😀'.repeat(5);
    const result = await submitAccountAuth(createAuth({
      signUp: async () => {
        called = true;
        return { data: { session: null }, error: null };
      },
    }), {
      mode: 'sign-up',
      email: 'test@example.invalid',
      password,
      emailConfirmationRedirectTo: 'cupcal-android://auth/confirm',
      requestPasswordReset: async () => {},
    });

    assert.deepEqual(result, {
      ok: false,
      error: 'Das Passwort muss mindestens 6 Zeichen lang sein. CupCal zählt einzelne Unicode-Zeichen. Ein zusammengesetztes Emoji kann aus mehreren Unicode-Zeichen bestehen. Ein Akzentbuchstabe kann je nach Schreibweise aus einem oder zwei Unicode-Zeichen bestehen.',
    });
    assert.equal(called, false);
  });

  await t.test('akzeptiert genau sechs Emoji-Codepoints', async () => {
    let receivedPassword;
    const password = '😀'.repeat(6);
    const result = await submitAccountAuth(createAuth({
      signUp: async ({ password }) => {
        receivedPassword = password;
        return { data: { session: savedSession }, error: null };
      },
    }), {
      mode: 'sign-up',
      email: 'test@example.invalid',
      password,
      emailConfirmationRedirectTo: 'cupcal-android://auth/confirm',
      requestPasswordReset: async () => {},
    });

    assert.equal(receivedPassword, password);
    assert.equal(result.ok, true);
  });
});

test('zählt zusammengesetzte Emojis bei der Registrierung nach Codepoints', async (t) => {
  const cases = [
    {
      name: 'Hautfarbton-Emojis unter der Grenze',
      password: '👍🏽👍🏽',
      codePoints: 4,
      accepted: false,
    },
    {
      name: 'Hautfarbton-Emojis genau an der Grenze',
      password: '👍🏽'.repeat(3),
      codePoints: 6,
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
      password: '👩‍💻'.repeat(2),
      codePoints: 6,
      accepted: true,
    },
    {
      name: 'Flaggen-Emoji unter der Grenze',
      password: '🇺🇸abc',
      codePoints: 5,
      accepted: false,
    },
    {
      name: 'Flaggen-Emoji genau an der Grenze',
      password: '🇺🇸abcd',
      codePoints: 6,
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
      codePoints: 6,
      accepted: true,
    },
  ];

  for (const { name, password, codePoints, accepted } of cases) {
    await t.test(name, async () => {
      assert.equal(Array.from(password).length, codePoints);
      assert.equal(codePoints < 6, !accepted);
      let receivedPassword;
      const result = await submitAccountAuth(createAuth({
        signUp: async ({ password: submittedPassword }) => {
          receivedPassword = submittedPassword;
          return { data: { session: savedSession }, error: null };
        },
      }), {
        mode: 'sign-up',
        email: 'test@example.invalid',
        password,
        emailConfirmationRedirectTo: 'cupcal-android://auth/confirm',
        requestPasswordReset: async () => {},
      });

      assert.equal(result.ok, accepted);
      assert.equal(receivedPassword, accepted ? password : undefined);
    });
  }
});

test('weist dasselbe kurze Passwort vor der Registrierungsanfrage ab', async () => {
  let called = false;
  const result = await submitAccountAuth(createAuth({
    signUp: async () => {
      called = true;
      return { data: { session: null }, error: null };
    },
  }), {
    mode: 'sign-up',
    email: 'test@example.invalid',
    password: '12345',
    emailConfirmationRedirectTo: 'cupcal-android://auth/confirm',
    requestPasswordReset: async () => {},
  });

  assert.deepEqual(result, {
    ok: false,
    error: 'Das Passwort muss mindestens 6 Zeichen lang sein. CupCal zählt einzelne Unicode-Zeichen. Ein zusammengesetztes Emoji kann aus mehreren Unicode-Zeichen bestehen. Ein Akzentbuchstabe kann je nach Schreibweise aus einem oder zwei Unicode-Zeichen bestehen.',
  });
  assert.equal(called, false);
});

test('zeigt Fehler bei abgelehnter Registrierung verständlich an', async () => {
  const result = await submitAccountAuth(createAuth({
    signUp: async () => ({ data: { session: null }, error: new Error('weak password') }),
  }), {
    mode: 'sign-up',
    email: 'test@example.invalid',
    password: '123456',
    emailConfirmationRedirectTo: 'cupcal-android://auth/confirm',
    requestPasswordReset: async () => {},
  });

  assert.deepEqual(result, {
    ok: false,
    error: 'Das Passwort ist zu kurz oder zu unsicher. Bitte wähle ein stärkeres Passwort.',
  });
});

test('erklärt typische Ursachen, wenn Supabase die Registrierung ablehnt', async (t) => {
  const cases = [
    [
      'User already registered',
      'Für diese E-Mail-Adresse gibt es bereits ein Konto. Melde dich an oder fordere einen neuen Passwort-Link an.',
    ],
    [
      'Signups not allowed for this instance',
      'Neue Registrierungen sind im Supabase-Projekt deaktiviert. Aktiviere E-Mail-Anmeldungen in den Auth-Einstellungen.',
    ],
    [
      'Email rate limit exceeded',
      'Zu viele Versuche in kurzer Zeit. Warte bitte einige Minuten und versuche es dann erneut.',
    ],
    [
      'Database error saving new user',
      'Supabase konnte das Konto nicht in der Datenbank anlegen. Prüfe die Auth-Datenbanktrigger und die Supabase-Protokolle.',
    ],
    [
      'Invalid API key',
      'Die Supabase-Verbindung wird abgelehnt. Die Projekt-URL muss auf die Projektbasis zeigen und darf keinen Endpfad wie /auth/v1 oder /rest/v1 enthalten. Prüfe außerdem den öffentlichen Schlüssel.',
    ],
    [
      'Invalid path specified in request URL',
      'Die Supabase-Verbindung wird abgelehnt. Die Projekt-URL muss auf die Projektbasis zeigen und darf keinen Endpfad wie /auth/v1 oder /rest/v1 enthalten. Prüfe außerdem den öffentlichen Schlüssel.',
    ],
    [
      'Password should be at least 10 characters',
      'Das Passwort muss mindestens 10 Zeichen lang sein.',
    ],
  ];

  for (const [serverMessage, expected] of cases) {
    await t.test(serverMessage, () => {
      assert.equal(friendlyAuthError(new Error(serverMessage)), expected);
    });
  }
});

test('erklärt vorübergehende Supabase-Drosselungen unabhängig von der Netzwerkverbindung', async (t) => {
  const expected = 'Zu viele Versuche in kurzer Zeit. Warte bitte einige Minuten und versuche es dann erneut.';
  const cases = [
    ['Auth-Rate-Limit-Code', Object.assign(new Error('Request rejected'), {
      code: 'over_request_rate_limit',
    })],
    ['HTTP 429 ohne aussagekräftige Fehlermeldung', Object.assign(new Error('Request rejected'), {
      status: 429,
    })],
    ['zu viele Anfragen im Nachrichtentext', new Error('Too many requests')],
  ];

  for (const [name, error] of cases) {
    await t.test(name, () => {
      assert.equal(friendlyAuthError(error), expected);
      assert.notEqual(
        friendlyAuthError(error),
        'Keine Verbindung möglich. Prüfe deine Internetverbindung und versuche es erneut.',
      );
    });
  }
});

test('liest eine verlässliche Wartezeit aus Supabase-Fehlerdetails', async (t) => {
  const now = Date.UTC(2026, 10, 16, 12);
  const cases = [
    ['Retry-After als Sekunden', { headers: { 'retry-after': '45' } }, 45],
    ['Retry-After als HTTP-Datum', {
      response: { headers: new Headers({ 'Retry-After': new Date(now + 90_000).toUTCString() }) },
    }, 90],
    ['Supabase-Angabe im Fehlertext', { message: 'Please retry after 2 minutes' }, 120],
    ['überspringt ungültiges retryAfter zugunsten des Headers', {
      retryAfter: 'später',
      headers: { 'retry-after': '45' },
    }, 45],
    ['überspringt Nullwert zugunsten von retry_after', {
      retryAfter: 0,
      retry_after: '75',
    }, 75],
    ['überspringt ungültiges retry_after zugunsten des Response-Headers', {
      retry_after: 'später',
      response: { headers: new Headers({ 'Retry-After': new Date(now + 90_000).toUTCString() }) },
    }, 90],
    ['überspringt ungültigen direkten Header zugunsten des Response-Headers', {
      headers: { 'retry-after': 'später' },
      response: { headers: { 'Retry-After': '105' } },
    }, 105],
    ['überspringt ungültige Felder zugunsten des Fehlertexts', {
      retryAfter: 'später',
      retry_after: 0,
      headers: { 'retry-after': 'ungültig' },
      message: 'Please retry after 2 minutes',
    }, 120],
  ];
  for (const [name, error, expected] of cases) {
    await t.test(name, () => {
      assert.equal(getRateLimitRetryAfterSeconds(error, now), expected);
    });
  }
  await t.test('akzeptiert die Obergrenze und verwirft fehlende, ungültige oder übergroße Werte', () => {
    assert.equal(getRateLimitRetryAfterSeconds({ retryAfter: 86_400 }, now), 86_400);
    assert.equal(getRateLimitRetryAfterSeconds({}, now), null);
    assert.equal(getRateLimitRetryAfterSeconds({ headers: { 'retry-after': 'soon' } }, now), null);
    assert.equal(getRateLimitRetryAfterSeconds({ retryAfter: 0 }, now), null);
    assert.equal(getRateLimitRetryAfterSeconds({ retryAfter: -1 }, now), null);
    assert.equal(getRateLimitRetryAfterSeconds({ retryAfter: Number.POSITIVE_INFINITY }, now), null);
    assert.equal(getRateLimitRetryAfterSeconds({ retryAfter: 86_401 }, now), null);
    assert.equal(getRateLimitRetryAfterSeconds({ retryAfter: '1e100' }, now), null);
    assert.equal(getRateLimitRetryAfterSeconds({ retryAfter: 90_000 }, now), null);
  });
  await t.test('fällt bei werfenden direkten und verschachtelten Headern sicher zurück', async (t) => {
    const expected =
      'Zu viele Versuche in kurzer Zeit. Warte bitte einige Minuten und versuche es dann erneut.';
    const throwHeaderRead = () => {
      throw new Error('Header können nicht gelesen werden.');
    };
    const throwingHeaders = {
      get(name) {
        assert.equal(name, 'retry-after');
        throwHeaderRead();
      },
    };
    const throwingGetProperty = Object.defineProperty({}, 'get', {
      get: throwHeaderRead,
    });
    const throwingRetryAfterProperty = Object.defineProperty({}, 'retry-after', {
      get: throwHeaderRead,
    });
    const throwingResponseHeaders = Object.defineProperty({}, 'headers', {
      get: throwHeaderRead,
    });
    const makeRateLimitError = () => Object.assign(new Error('Too many requests'), {
      code: 'over_request_rate_limit',
    });
    const cases = [
      ['direkte headers.get()-Methode', () => Object.assign(makeRateLimitError(), {
        headers: throwingHeaders,
      })],
      ['verschachtelte headers.get()-Methode', () => Object.assign(makeRateLimitError(), {
        response: { headers: throwingHeaders },
      })],
      ['werfende get-Property', () => Object.assign(makeRateLimitError(), {
        headers: throwingGetProperty,
      })],
      ['werfendes Retry-After-Feld', () => Object.assign(makeRateLimitError(), {
        headers: throwingRetryAfterProperty,
      })],
      ['werfende response.headers-Property', () => Object.assign(makeRateLimitError(), {
        response: throwingResponseHeaders,
      })],
      ['werfende error.headers-Property', () => {
        const error = makeRateLimitError();
        Object.defineProperty(error, 'headers', { get: throwHeaderRead });
        return error;
      }],
    ];

    for (const [name, createError] of cases) {
      await t.test(name, () => {
        const error = createError();

        assert.equal(getRateLimitRetryAfterSeconds(error, now), null);
        assert.equal(friendlyAuthError(error), expected);
      });
    }
  });
  await t.test('zeigt konkrete Sekunden im verständlichen Hinweis an', () => {
    assert.equal(
      friendlyAuthError(Object.assign(new Error('Too many requests'), {
        code: 'over_request_rate_limit',
        headers: { 'retry-after': '45' },
      })),
      'Zu viele Versuche in kurzer Zeit. Bitte warte noch 45 Sekunden und versuche es dann erneut.',
    );
  });
});

test('erklärt vorübergehende Supabase-Serverfehler ohne Netzwerkfehler zu melden', () => {
  const error = Object.assign(new Error('Service unavailable'), { status: 503 });
  assert.equal(
    friendlyAuthError(error),
    'Supabase ist vorübergehend nicht verfügbar. Warte bitte kurz und versuche es dann erneut.',
  );
  assert.notEqual(
    friendlyAuthError(error),
    'Keine Verbindung möglich. Prüfe deine Internetverbindung und versuche es erneut.',
  );
});

test('zeigt unbekannte Supabase-Fehler bereinigt mit Code und HTTP-Status', () => {
  const error = Object.assign(new Error('Fehler für person@example.com bei https://example.com'), {
    code: 'unexpected_auth_error',
    status: 400,
  });

  assert.equal(
    friendlyAuthError(error),
    'Supabase hat die Anfrage abgelehnt: Fehler für [E-Mail] bei [URL] · Code: unexpected_auth_error · HTTP 400',
  );
  const safeMessage = friendlyAuthError(error, 'Die Anmeldung ist fehlgeschlagen. Bitte versuche es erneut.', {
    includeUnknownDetails: false,
  });
  assert.equal(safeMessage, 'Die Anmeldung ist fehlgeschlagen. Bitte versuche es erneut.');
  assert.doesNotMatch(safeMessage, /person@example\.com|example\.com|unexpected_auth_error|HTTP 400/);
});

test('erklärt eine abgelaufene Sitzung und fordert zur erneuten Anmeldung auf', () => {
  assert.equal(
    friendlyAuthError(new Error('Invalid Refresh Token: Already Used')),
    'Deine Sitzung ist abgelaufen. Bitte melde dich erneut an.',
  );
});

test('validiert leere Anmeldedaten ohne Serveraufruf', async () => {
  let called = false;
  const result = await submitAccountAuth(createAuth({
    signInWithPassword: async () => {
      called = true;
      return { error: null };
    },
  }), {
    mode: 'sign-in',
    email: ' ',
    password: '',
    requestPasswordReset: async () => {},
  });

  assert.deepEqual(result, {
    ok: false,
    error: 'Bitte gib E-Mail-Adresse und Passwort ein.',
  });
  assert.equal(called, false);
});

test('fordert einen Wiederherstellungslink an und zeigt Fehler an', async (t) => {
  await t.test('Anfrage erfolgreich', async () => {
    let requestedEmail;
    const result = await submitAccountAuth(createAuth(), {
      mode: 'forgot-password',
      email: ' test@example.invalid ',
      password: '',
      requestPasswordReset: async (email) => { requestedEmail = email; },
    });

    assert.equal(requestedEmail, 'test@example.invalid');
    assert.deepEqual(result, {
      ok: true,
      message: 'Wenn zu dieser E-Mail ein CupCal-Konto besteht, erhältst du in Kürze einen Wiederherstellungslink. Der Versand kann etwas dauern. Prüfe auch deinen Spam-Ordner.',
    });
  });

  await t.test('Netzwerkfehler verständlich', async () => {
    const result = await submitAccountAuth(createAuth(), {
      mode: 'forgot-password',
      email: 'test@example.invalid',
      password: '',
      requestPasswordReset: async () => { throw new Error('network request failed'); },
    });

    assert.deepEqual(result, {
      ok: false,
      error: 'Keine Verbindung möglich. Prüfe deine Internetverbindung und versuche es erneut.',
    });
  });

  await t.test('unbekannte Fehler ohne technische Details und mit Wiederholungshinweis', async () => {
    const technicalMessage = 'private@example.invalid: unexpected_auth_error at https://auth.example.invalid (HTTP 400)';
    let requestedEmail;
    const result = await submitAccountAuth(createAuth(), {
      mode: 'forgot-password',
      email: ' test@example.invalid ',
      password: '',
      requestPasswordReset: async (email) => {
        requestedEmail = email;
        throw Object.assign(new Error(technicalMessage), {
          code: 'unexpected_auth_error',
          status: 400,
        });
      },
    });

    assert.deepEqual(result, {
      ok: false,
      error: 'Der Passwortlink konnte nicht angefordert werden. Bitte prüfe deine Verbindung und versuche es erneut.',
    });
    assert.equal(requestedEmail, 'test@example.invalid');
    assert.doesNotMatch(result.error, /private@example\.invalid|unexpected_auth_error|auth\.example\.invalid|HTTP 400/);
  });

  await t.test('gibt die Serverfrist eines HTTP-429-Fehlers an den Bildschirm weiter', async () => {
    const result = await submitAccountAuth(createAuth(), {
      mode: 'forgot-password',
      email: 'test@example.invalid',
      password: '',
      requestPasswordReset: async () => {
        throw Object.assign(new Error('Too many requests'), {
          code: 'over_email_send_rate_limit',
          status: 429,
          retryAfter: 5,
        });
      },
    });

    assert.deepEqual(result, {
      ok: false,
      error: 'Zu viele Versuche in kurzer Zeit. Bitte warte noch 5 Sekunden und versuche es dann erneut.',
      retryAfterSeconds: 5,
    });
  });

  for (const [status, serverMessage, expected] of [
    [
      408,
      'Request timed out',
      'Die Anfrage hat zu lange gedauert. Bitte prüfe deine Verbindung und versuche es erneut.',
    ],
    [
      425,
      'Too Early',
      'Der Server kann die Anfrage gerade noch nicht bearbeiten. Bitte warte kurz und versuche es erneut.',
    ],
  ]) {
    await t.test(`HTTP ${status} mit verständlichem Wiederholungshinweis`, async () => {
      const result = await submitAccountAuth(createAuth(), {
        mode: 'forgot-password',
        email: 'test@example.invalid',
        password: '',
        requestPasswordReset: async () => {
          throw Object.assign(new Error(serverMessage), { status });
        },
      });

      assert.deepEqual(result, { ok: false, error: expected });
      assert.doesNotMatch(result.error, /HTTP 408|HTTP 425|Request timed out|Too Early/);
      assert.match(result.error, /erneut/);
    });
  }
});

test('fordert einen Bestätigungslink mit der CupCal-Rücksprungadresse erneut an', async (t) => {
  await t.test('E-Mail und Weiterleitung werden bereinigt und übergeben', async () => {
    let request;
    const result = await resendAccountConfirmation({
      email: ' test@example.invalid ',
      emailConfirmationRedirectTo: ' cupcal-android://auth/confirm ',
      requestEmailConfirmation: async (email, emailRedirectTo) => {
        request = { email, emailRedirectTo };
      },
    });

    assert.deepEqual(request, {
      email: 'test@example.invalid',
      emailRedirectTo: 'cupcal-android://auth/confirm',
    });
    assert.deepEqual(result, {
      ok: true,
      message: 'Wenn dein Konto noch nicht bestätigt ist, erhältst du in Kürze einen neuen Bestätigungslink.',
      resendCooldownSeconds: ACCOUNT_CONFIRMATION_RESEND_COOLDOWN_SECONDS,
    });
  });

  await t.test('leere E-Mail oder fehlende Weiterleitung löst keine Anfrage aus', async () => {
    let called = false;
    const requestEmailConfirmation = async () => { called = true; };

    assert.deepEqual(await resendAccountConfirmation({
      email: ' ',
      emailConfirmationRedirectTo: 'cupcal-android://auth/confirm',
      requestEmailConfirmation,
    }), {
      ok: false,
      error: 'Bitte gib deine E-Mail-Adresse ein.',
    });
    assert.deepEqual(await resendAccountConfirmation({
      email: 'test@example.invalid',
      requestEmailConfirmation,
    }), {
      ok: false,
      error: 'Der Bestätigungslink ist nicht konfiguriert. Bitte versuche es später erneut.',
    });
    assert.equal(called, false);
  });

  await t.test('zeigt Versandfehler verständlich an', async () => {
    const result = await resendAccountConfirmation({
      email: 'test@example.invalid',
      emailConfirmationRedirectTo: 'cupcal-android://auth/confirm',
      requestEmailConfirmation: async () => { throw new Error('Email rate limit exceeded'); },
    });

    assert.deepEqual(result, {
      ok: false,
      error: 'Zu viele Versuche in kurzer Zeit. Warte bitte einige Minuten und versuche es dann erneut.',
    });
  });

  await t.test('gibt die Serverfrist aus HTTP 429 an den Bildschirm weiter', async () => {
    const result = await resendAccountConfirmation({
      email: 'test@example.invalid',
      emailConfirmationRedirectTo: 'cupcal-android://auth/confirm',
      requestEmailConfirmation: async () => {
        throw Object.assign(new Error('Too many requests'), {
          code: 'over_email_send_rate_limit',
          status: 429,
          retryAfter: 5,
        });
      },
    });

    assert.deepEqual(result, {
      ok: false,
      error: 'Zu viele Versuche in kurzer Zeit. Bitte warte noch 5 Sekunden und versuche es dann erneut.',
      retryAfterSeconds: 5,
    });
  });
});

test('meldet zuverlässig ab und unterscheidet lokale von globaler Abmeldung', async (t) => {
  await t.test('Abmeldung erfolgreich', async () => {
    assert.deepEqual(await signOutAccount(createAuth(), savedSession.access_token), {
      ok: true,
      message: 'Du bist abgemeldet.',
      clearPassword: true,
    });
  });

  await t.test('fällt bei einem Offline-Fehler auf die lokale Abmeldung zurück', async () => {
    const calls = [];
    let sessionReads = 0;
    const result = await signOutAccount(createAuth({
      signOut: async (options) => {
        calls.push(options);
        return calls.length === 1
          ? { error: new TypeError('Network request failed') }
          : { error: new TypeError('Network request failed') };
      },
      getSession: async () => {
        sessionReads += 1;
        return {
          data: { session: sessionReads === 1 ? savedSession : null },
          error: null,
        };
      },
    }), savedSession.access_token);

    assert.deepEqual(calls, [undefined, { scope: 'local' }]);
    assert.deepEqual(result, {
      ok: true,
      message: 'Du bist auf diesem Gerät abgemeldet. Die Abmeldung auf anderen Geräten konnte nicht bestätigt werden.',
      clearPassword: true,
    });
  });

  await t.test('meldet nach einem Kontowechsel nicht die neue Sitzung ab', async () => {
    const calls = [];
    const nextSession = {
      ...savedSession,
      access_token: 'new-session-access-token',
    };
    const result = await signOutAccount(createAuth({
      signOut: async (options) => {
        calls.push(options);
        return { error: new TypeError('Network request failed') };
      },
      getSession: async () => ({ data: { session: nextSession }, error: null }),
    }), savedSession.access_token);

    assert.deepEqual(calls, [undefined]);
    assert.deepEqual(result, {
      ok: false,
      error: 'Die Sitzung hat sich während der Abmeldung geändert oder konnte nicht geprüft werden. Bitte prüfe den aktuellen Kontostatus; eine neue Sitzung wurde nicht abgemeldet.',
    });
  });

  await t.test('zeigt einen klaren Fehler, wenn die lokale Sitzung bestehen bleibt', async () => {
    const result = await signOutAccount(createAuth({
      signOut: async () => ({ error: new TypeError('Network request failed') }),
      getSession: async () => ({ data: { session: savedSession }, error: null }),
    }), savedSession.access_token);

    assert.deepEqual(result, {
      ok: false,
      error: 'Die lokale Sitzung konnte nicht sicher gelöscht werden. Sie kann beim nächsten Start wiederhergestellt werden. Bitte versuche es erneut.',
    });
  });
});

test('stellt die gespeicherte Sitzung beim Start wieder her', async () => {
  const sessions = [];
  let readyCount = 0;
  const stop = watchAuthSession(createAuth({
    getSession: async () => ({ data: { session: savedSession }, error: null }),
  }), {
    onSession: (session) => sessions.push(session),
    onError: (error) => assert.fail(`Unerwarteter Fehler: ${error}`),
    onReady: () => { readyCount += 1; },
  });

  await new Promise((resolve) => setImmediate(resolve));
  stop();

  assert.deepEqual(sessions, [savedSession]);
  assert.equal(sessions[0].user.email, 'test@example.invalid');
  assert.equal(readyCount, 1);
});

test('ignoriert ein veraltetes gespeichertes Ergebnis nach einem Auth-Ereignis', async () => {
  let emitAuthEvent;
  let resolveStoredSession;
  const sessions = [];
  const storedSessionPromise = new Promise((resolve) => {
    resolveStoredSession = resolve;
  });
  const stop = watchAuthSession(createAuth({
    getSession: () => storedSessionPromise,
    onAuthStateChange: (callback) => {
      emitAuthEvent = callback;
      return { data: { subscription: { unsubscribe() {} } } };
    },
  }), {
    onSession: (session) => sessions.push(session),
    onError: (error) => assert.fail(`Unerwarteter Fehler: ${error}`),
    onReady: () => {},
  });
  const latestSession = { ...savedSession, user: { ...savedSession.user, id: 'new-user' } };

  emitAuthEvent('SIGNED_IN', latestSession);
  resolveStoredSession({ data: { session: null }, error: null });
  await new Promise((resolve) => setImmediate(resolve));
  stop();

  assert.deepEqual(sessions, [latestSession]);
});

test('lässt SIGNED_OUT Vorrang vor einer verspäteten gespeicherten Sitzung', async () => {
  let emitAuthEvent;
  let resolveStoredSession;
  const sessions = [];
  const storedSessionPromise = new Promise((resolve) => {
    resolveStoredSession = resolve;
  });
  const stop = watchAuthSession(createAuth({
    getSession: () => storedSessionPromise,
    onAuthStateChange: (callback) => {
      emitAuthEvent = callback;
      return { data: { subscription: { unsubscribe() {} } } };
    },
  }), {
    onSession: (session) => sessions.push(session),
    onError: (error) => assert.fail(`Unerwarteter Fehler: ${error}`),
    onReady: () => {},
  });

  emitAuthEvent('SIGNED_OUT', null);
  resolveStoredSession({ data: { session: savedSession }, error: null });
  await new Promise((resolve) => setImmediate(resolve));
  stop();

  assert.deepEqual(sessions, [null]);
});

test('ignoriert Auth-Ereignisse und Sitzungsantworten nach dem Beenden des Beobachters', async () => {
  let emitAuthEvent;
  let resolveStoredSession;
  const sessions = [];
  const storedSessionPromise = new Promise((resolve) => {
    resolveStoredSession = resolve;
  });
  const stop = watchAuthSession(createAuth({
    getSession: () => storedSessionPromise,
    onAuthStateChange: (callback) => {
      emitAuthEvent = callback;
      return { data: { subscription: { unsubscribe() {} } } };
    },
  }), {
    onSession: (session) => sessions.push(session),
    onError: (error) => assert.fail(`Unerwarteter Fehler: ${error}`),
    onReady: () => {},
  });

  stop();
  emitAuthEvent('SIGNED_IN', savedSession);
  resolveStoredSession({ data: { session: savedSession }, error: null });
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(sessions, []);
});

test('beendet den Ladezustand auch bei Fehlern beim Sitzungsabruf', async () => {
  const errors = [];
  let readyCount = 0;
  const stop = watchAuthSession(createAuth({
    getSession: async () => { throw new Error('storage unavailable'); },
  }), {
    onSession: () => assert.fail('Keine Sitzung erwartet'),
    onError: (error) => errors.push(error),
    onReady: () => { readyCount += 1; },
  });

  await new Promise((resolve) => setImmediate(resolve));
  stop();

  assert.equal(errors[0].message, 'storage unavailable');
  assert.equal(readyCount, 1);
});

test('zeigt einen von Supabase gemeldeten Sitzungsfehler an', async () => {
  const errors = [];
  let readyCount = 0;
  const stop = watchAuthSession(createAuth({
    getSession: async () => ({
      data: { session: null },
      error: new Error('stored session could not be refreshed'),
    }),
  }), {
    onSession: () => assert.fail('Keine Sitzung erwartet'),
    onError: (error) => errors.push(error),
    onReady: () => { readyCount += 1; },
  });

  await new Promise((resolve) => setImmediate(resolve));
  stop();

  assert.equal(errors[0].message, 'stored session could not be refreshed');
  assert.equal(readyCount, 1);
});
