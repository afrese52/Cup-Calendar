import assert from "node:assert/strict";
import { createServer } from "node:net";
import test from "node:test";
import { createAccountDeletionToken, verifyAccountDeletionToken } from "../src/services/accountDeletionToken.ts";

const supabaseUrl = "https://account-deletion-test.supabase.invalid";
const serviceRoleKey = "test-service-role-key";
const currentSigningKey = "current-test-signing-key-for-account-deletion";
const previousSigningKey = "previous-test-signing-key-for-account-deletion";
const authenticatedUserId = "123e4567-e89b-12d3-a456-426614174000";
const secondAuthenticatedUserId = "123e4567-e89b-12d3-a456-426614174001";
const thirdAuthenticatedUserId = "123e4567-e89b-12d3-a456-426614174002";
const accountIdsByAccessToken = new Map([
  ["test-user-access-token", authenticatedUserId],
  ["account-a-access-token", authenticatedUserId],
  ["account-b-access-token", secondAuthenticatedUserId],
  ["account-c-access-token", thirdAuthenticatedUserId],
]);

function saveEnvironmentValue(name) {
  return [name, process.env[name]];
}

function restoreEnvironmentValue([name, value]) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

async function getAvailablePort() {
  const probe = createServer();
  await new Promise((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", resolve);
  });
  const address = probe.address();
  if (!address || typeof address === "string") {
    throw new Error("Could not determine an available test port.");
  }
  await new Promise((resolve, reject) => {
    probe.close((error) => error ? reject(error) : resolve());
  });
  return address.port;
}

test("beide Kontolösch-Endpunkte antworten mit fehlendem oder zu schwachem Schlüssel mit 503", async () => {
  const originalFetch = globalThis.fetch;
  const savedEnvironment = [
    saveEnvironmentValue("PORT"),
    saveEnvironmentValue("SUPABASE_URL"),
    saveEnvironmentValue("SUPABASE_SERVICE_ROLE_KEY"),
    saveEnvironmentValue("CUPCAL_ACCOUNT_DELETION_SIGNING_KEY"),
    saveEnvironmentValue("CUPCAL_ACCOUNT_DELETION_PREVIOUS_SIGNING_KEY"),
  ];
  const deletionRequests = [];
  const mockAccounts = new Set([
    authenticatedUserId,
    secondAuthenticatedUserId,
    thirdAuthenticatedUserId,
  ]);
  const mockFavoritesByAccount = new Map([
    [authenticatedUserId, ["favorite-a-one", "favorite-a-two"]],
    [secondAuthenticatedUserId, ["favorite-b-one"]],
    [thirdAuthenticatedUserId, ["favorite-c-one"]],
  ]);
  let failNextDeleteWithNetworkError = false;
  let failNextDeleteWithSupabaseError = false;
  let failNextSessionVerificationWithResponse = false;
  let failNextSessionVerificationWithException = false;
  let rejectDeletedAccountSessions = false;
  let concurrentDeleteTarget = null;
  let concurrentDeleteArrivals = 0;
  let releaseConcurrentDeletes;
  const concurrentDeleteBarrier = new Promise((resolve) => {
    releaseConcurrentDeletes = resolve;
  });
  let effectiveConcurrentDeletions = 0;
  const captureMockState = () => ({
    accounts: [...mockAccounts].sort(),
    favorites: [...mockFavoritesByAccount.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([userId, eventIds]) => [userId, [...eventIds].sort()]),
  });
  const port = await getAvailablePort();

  process.env.PORT = String(port);
  process.env.SUPABASE_URL = supabaseUrl;
  process.env.SUPABASE_SERVICE_ROLE_KEY = serviceRoleKey;
  delete process.env.CUPCAL_ACCOUNT_DELETION_SIGNING_KEY;

  globalThis.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    const authorization = new Headers(init?.headers).get("authorization") ?? "";
    if (url.startsWith(supabaseUrl)) {
      const adminUserMatch = url.match(/\/auth\/v1\/admin\/users\/([^/]+)$/);
      if (adminUserMatch) {
        const requestedAccountId = decodeURIComponent(adminUserMatch[1]);
        if (method === "DELETE") {
          deletionRequests.push(url);
          if (requestedAccountId === concurrentDeleteTarget) {
            concurrentDeleteArrivals += 1;
            if (concurrentDeleteArrivals === 2) releaseConcurrentDeletes();
            await concurrentDeleteBarrier;
            if (!mockAccounts.delete(requestedAccountId)) {
              return Response.json(
                { code: "user_not_found", message: "User not found" },
                { status: 404 },
              );
            }
            effectiveConcurrentDeletions += 1;
            mockFavoritesByAccount.delete(requestedAccountId);
            return new Response(null, { status: 204 });
          }
          if (failNextDeleteWithNetworkError) {
            failNextDeleteWithNetworkError = false;
            throw new TypeError("fetch failed");
          }
          if (failNextDeleteWithSupabaseError) {
            failNextDeleteWithSupabaseError = false;
            return Response.json(
              { code: "unexpected_failure", message: "The account could not be deleted." },
              { status: 500 },
            );
          }
          mockAccounts.delete(requestedAccountId);
          mockFavoritesByAccount.delete(requestedAccountId);
        }
        return Response.json({
          id: requestedAccountId,
          aud: "authenticated",
          role: "authenticated",
          email: "account-deletion-test@example.invalid",
          app_metadata: { provider: "email", providers: ["email"] },
          user_metadata: {},
          identities: [],
          created_at: "2026-01-01T00:00:00.000Z",
          updated_at: "2026-01-01T00:00:00.000Z",
        });
      }
      if (url.endsWith("/auth/v1/user")) {
        if (failNextSessionVerificationWithResponse) {
          failNextSessionVerificationWithResponse = false;
          return Response.json({ message: "Auth service temporarily unavailable" }, { status: 503 });
        }
        if (failNextSessionVerificationWithException) {
          failNextSessionVerificationWithException = false;
          throw new TypeError("fetch failed");
        }
        const userId = accountIdsByAccessToken.get(authorization.replace(/^Bearer\s+/i, ""));
        if (!userId || (rejectDeletedAccountSessions && !mockAccounts.has(userId))) {
          return Response.json({ message: "Invalid session" }, { status: 401 });
        }
        return Response.json({
          id: userId,
          aud: "authenticated",
          role: "authenticated",
          email: `${userId}@example.invalid`,
          app_metadata: { provider: "email", providers: ["email"] },
          user_metadata: {},
          identities: [],
          created_at: "2026-01-01T00:00:00.000Z",
          updated_at: "2026-01-01T00:00:00.000Z",
        });
      }
      return Response.json({ message: "Unexpected Supabase request" }, { status: 500 });
    }
    return originalFetch(input, init);
  };

  let server;
  try {
    ({ server } = await import("../dist/index.mjs"));
    if (!server.listening) {
      await new Promise((resolve, reject) => {
        server.once("listening", resolve);
        server.once("error", reject);
      });
    }

    const baseUrl = `http://127.0.0.1:${port}/api/v1/account/deletion`;
    const headers = { Authorization: "Bearer test-user-access-token" };
    for (const invalidKey of [undefined, "too-short"]) {
      if (invalidKey === undefined) delete process.env.CUPCAL_ACCOUNT_DELETION_SIGNING_KEY;
      else process.env.CUPCAL_ACCOUNT_DELETION_SIGNING_KEY = invalidKey;

      const requestResponse = await originalFetch(`${baseUrl}/request`, {
        method: "POST",
        headers,
      });
      assert.equal(requestResponse.status, 503);
      assert.deepEqual(await requestResponse.json(), {
        error: "Der Kontodienst ist vorübergehend nicht verfügbar.",
      });

      const confirmResponse = await originalFetch(`${baseUrl}/confirm`, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ confirmationToken: "valid-shaped-but-unverifiable-token" }),
      });
      assert.equal(confirmResponse.status, 503);
      assert.deepEqual(await confirmResponse.json(), {
        error: "Das Konto konnte gerade nicht gelöscht werden.",
      });
    }

    process.env.CUPCAL_ACCOUNT_DELETION_SIGNING_KEY = currentSigningKey;
    process.env.CUPCAL_ACCOUNT_DELETION_PREVIOUS_SIGNING_KEY = previousSigningKey;

    const issueResponse = await originalFetch(`${baseUrl}/request`, {
      method: "POST",
      headers,
    });
    assert.equal(issueResponse.status, 200);
    const issued = await issueResponse.json();
    assert.equal(verifyAccountDeletionToken(issued.confirmationToken, currentSigningKey)?.sub, authenticatedUserId);
    assert.equal(verifyAccountDeletionToken(issued.confirmationToken, previousSigningKey), null);

    const stateBeforeIncompleteConfirmation = captureMockState();
    const deletionsBeforeIncompleteConfirmation = deletionRequests.length;
    for (const [label, body] of [
      ["fehlendes Token", {}],
      ["leeres Token", { confirmationToken: "" }],
      ["falsch formatiertes Token", { confirmationToken: "not-a-signed-token" }],
    ]) {
      const incompleteConfirmationResponse = await originalFetch(`${baseUrl}/confirm`, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      assert.equal(incompleteConfirmationResponse.status, 400, `${label} muss zurückgewiesen werden.`);
      assert.equal(
        deletionRequests.length,
        deletionsBeforeIncompleteConfirmation,
        `${label} darf keinen Supabase-DELETE-Aufruf auslösen.`,
      );
      assert.deepEqual(
        captureMockState(),
        stateBeforeIncompleteConfirmation,
        `${label} muss Konto und Favoriten unverändert lassen.`,
      );
    }

    const confirmationBody = JSON.stringify({ confirmationToken: issued.confirmationToken });
    const stateBeforeUnavailableSessionCheck = captureMockState();
    const deletionsBeforeUnavailableSessionCheck = deletionRequests.length;
    for (const failureMode of ["response", "exception"]) {
      if (failureMode === "response") failNextSessionVerificationWithResponse = true;
      else failNextSessionVerificationWithException = true;
      const unavailableSessionResponse = await originalFetch(`${baseUrl}/confirm`, {
        method: "POST",
        headers,
        body: confirmationBody,
      });
      assert.equal(unavailableSessionResponse.status, 503);
      assert.deepEqual(await unavailableSessionResponse.json(), {
        error: "Die Anmeldung kann gerade nicht geprüft werden.",
      });
      assert.equal(
        deletionRequests.length,
        deletionsBeforeUnavailableSessionCheck,
        "Ein Fehler bei der Sitzungsprüfung darf keinen Supabase-DELETE-Aufruf auslösen.",
      );
      assert.deepEqual(
        captureMockState(),
        stateBeforeUnavailableSessionCheck,
        "Ein Fehler bei der Sitzungsprüfung muss Konto und Favoriten unverändert lassen.",
      );
    }

    const stateBeforeUnauthenticatedConfirmation = captureMockState();
    const deletionsBeforeUnauthenticatedConfirmation = deletionRequests.length;
    const unauthenticatedConfirmation = await originalFetch(`${baseUrl}/confirm`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: confirmationBody,
    });
    assert.equal(unauthenticatedConfirmation.status, 401);
    assert.deepEqual(await unauthenticatedConfirmation.json(), {
      error: "Bitte melde dich zuerst an.",
    });
    assert.equal(
      deletionRequests.length,
      deletionsBeforeUnauthenticatedConfirmation,
      "Ein gültiger Bestätigungslink ohne Anmeldung darf keinen Supabase-DELETE-Aufruf auslösen.",
    );
    assert.deepEqual(
      captureMockState(),
      stateBeforeUnauthenticatedConfirmation,
      "Ein gültiger Bestätigungslink ohne Anmeldung muss Konto und Favoriten unverändert lassen.",
    );

    const rejectedSessionConfirmation = await originalFetch(`${baseUrl}/confirm`, {
      method: "POST",
      headers: {
        Authorization: "Bearer invalid-session-token",
        "Content-Type": "application/json",
      },
      body: confirmationBody,
    });
    assert.equal(rejectedSessionConfirmation.status, 401);
    assert.deepEqual(await rejectedSessionConfirmation.json(), {
      error: "Bitte melde dich zuerst an.",
    });
    assert.equal(
      deletionRequests.length,
      deletionsBeforeUnauthenticatedConfirmation,
      "Eine vom Auth-Dienst abgelehnte Sitzung darf keinen Supabase-DELETE-Aufruf auslösen.",
    );
    assert.deepEqual(
      captureMockState(),
      stateBeforeUnauthenticatedConfirmation,
      "Eine abgelehnte Sitzung muss Konto und Favoriten unverändert lassen.",
    );

    const deletionsBeforeExpiredConfirmation = deletionRequests.length;
    const expiredLink = createAccountDeletionToken(authenticatedUserId, currentSigningKey, 0);
    const expiredConfirmResponse = await originalFetch(`${baseUrl}/confirm`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ confirmationToken: expiredLink.token }),
    });
    assert.equal(expiredConfirmResponse.status, 400);
    assert.deepEqual(await expiredConfirmResponse.json(), {
      error: "Der Bestätigungslink ist ungültig oder abgelaufen. Fordere bitte einen neuen an.",
    });
    assert.equal(
      deletionRequests.length,
      deletionsBeforeExpiredConfirmation,
      "Ein abgelaufener Bestätigungslink darf keine Kontolöschung auslösen.",
    );

    const expiredOldLink = createAccountDeletionToken(authenticatedUserId, previousSigningKey, 0);
    assert.equal(verifyAccountDeletionToken(expiredOldLink.token, currentSigningKey, Date.now(), previousSigningKey), null);
    const deletionsBeforeExpiredOldConfirmation = deletionRequests.length;
    const expiredOldConfirmResponse = await originalFetch(`${baseUrl}/confirm`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ confirmationToken: expiredOldLink.token }),
    });
    assert.equal(expiredOldConfirmResponse.status, 400);
    assert.deepEqual(await expiredOldConfirmResponse.json(), {
      error: "Der Bestätigungslink ist ungültig oder abgelaufen. Fordere bitte einen neuen an.",
    });
    assert.equal(
      deletionRequests.length,
      deletionsBeforeExpiredOldConfirmation,
      "Ein abgelaufener, mit dem vorherigen Schlüssel signierter Link darf keinen Supabase-DELETE-Aufruf auslösen.",
    );

    const stateBeforeNetworkFailure = captureMockState();
    const deletionsBeforeNetworkFailure = deletionRequests.length;
    failNextDeleteWithNetworkError = true;
    const networkFailureResponse = await originalFetch(`${baseUrl}/confirm`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ confirmationToken: issued.confirmationToken }),
    });
    assert.equal(networkFailureResponse.status, 503);
    assert.deepEqual(await networkFailureResponse.json(), {
      error: "Das Konto konnte gerade nicht gelöscht werden. Bitte versuche es erneut.",
    });
    assert.equal(
      deletionRequests.length,
      deletionsBeforeNetworkFailure + 1,
      "Der Auth-DELETE muss den simulierten Netzwerkfehler erreicht haben.",
    );
    assert.deepEqual(
      captureMockState(),
      stateBeforeNetworkFailure,
      "Ein Netzwerkfehler beim Auth-DELETE muss beide Konten und alle Favoriten unverändert lassen.",
    );

    const stateBeforeSupabaseError = captureMockState();
    const deletionsBeforeSupabaseError = deletionRequests.length;
    failNextDeleteWithSupabaseError = true;
    const supabaseErrorResponse = await originalFetch(`${baseUrl}/confirm`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ confirmationToken: issued.confirmationToken }),
    });
    assert.equal(supabaseErrorResponse.status, 503);
    assert.deepEqual(await supabaseErrorResponse.json(), {
      error: "Das Konto konnte gerade nicht gelöscht werden. Bitte versuche es erneut.",
    });
    assert.equal(
      deletionRequests.length,
      deletionsBeforeSupabaseError + 1,
      "Der Auth-DELETE muss den zurückgegebenen Supabase-Fehler erreicht haben.",
    );
    assert.deepEqual(
      captureMockState(),
      stateBeforeSupabaseError,
      "Ein zurückgegebener Supabase-Fehler darf weder Konto noch Favoriten verändern.",
    );

    const oldLink = createAccountDeletionToken(authenticatedUserId, previousSigningKey);
    const confirmResponse = await originalFetch(`${baseUrl}/confirm`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ confirmationToken: oldLink.token }),
    });
    assert.equal(confirmResponse.status, 204);
    assert.ok(deletionRequests.length > 0);
    assert.ok(deletionRequests.every((url) => url.endsWith(`/${authenticatedUserId}`)));

    const accountAHeaders = { Authorization: "Bearer account-a-access-token" };
    const accountBHeaders = { Authorization: "Bearer account-b-access-token" };
    const accountCHeaders = { Authorization: "Bearer account-c-access-token" };
    const parallelResponses = await Promise.all([
      originalFetch(`${baseUrl}/request`, { method: "POST", headers: accountAHeaders }),
      originalFetch(`${baseUrl}/request`, { method: "POST", headers: accountBHeaders }),
      originalFetch(`${baseUrl}/request`, { method: "POST", headers: accountAHeaders }),
      originalFetch(`${baseUrl}/request`, { method: "POST", headers: accountBHeaders }),
    ]);
    assert.deepEqual(
      parallelResponses.map((response) => response.status),
      [200, 200, 200, 200],
      "Zwei unabhängige Sitzungen müssen gleichzeitig und wiederholt Links anfordern können.",
    );
    assert.ok(
      parallelResponses.every((response) => response.headers.get("cache-control") === "no-store"),
      "Bestätigungslinks dürfen nicht zwischengespeichert werden.",
    );

    const parallelLinks = await Promise.all(parallelResponses.map((response) => response.json()));
    assert.equal(
      new Set(parallelLinks.map((link) => link.confirmationToken)).size,
      parallelLinks.length,
      "Jede wiederholte Anforderung muss einen eigenen Bestätigungslink erhalten.",
    );
    assert.deepEqual(
      parallelLinks.map((link) => verifyAccountDeletionToken(link.confirmationToken, currentSigningKey)?.sub),
      [authenticatedUserId, secondAuthenticatedUserId, authenticatedUserId, secondAuthenticatedUserId],
      "Jeder parallele Link muss ausschließlich dem Konto seiner Sitzung gehören.",
    );
    assert.ok(parallelLinks.every((link) => Number.isFinite(Date.parse(link.expiresAt))));

    const deletionsBeforeMixedSessionRequests = deletionRequests.length;
    const stateBeforeMixedSessionRequests = captureMockState();
    const mixedSessionResponses = await Promise.all([
      originalFetch(`${baseUrl}/request`, {
        method: "POST",
        headers: accountBHeaders,
      }),
      originalFetch(`${baseUrl}/request`, {
        method: "POST",
        headers: { Authorization: "Bearer invalid-session-token" },
      }),
    ]);
    assert.deepEqual(
      mixedSessionResponses.map((response) => response.status),
      [200, 401],
      "Eine ungültige Sitzung darf die gleichzeitige gültige Linkanforderung nicht blockieren.",
    );
    const [validSessionLink, invalidSessionBody] = await Promise.all(
      mixedSessionResponses.map((response) => response.json()),
    );
    assert.equal(
      verifyAccountDeletionToken(validSessionLink.confirmationToken, currentSigningKey)?.sub,
      secondAuthenticatedUserId,
      "Der gültige Link muss ausschließlich dem Konto seiner Sitzung gehören.",
    );
    assert.ok(Number.isFinite(Date.parse(validSessionLink.expiresAt)));
    assert.deepEqual(invalidSessionBody, {
      error: "Bitte melde dich zuerst an.",
    });
    assert.equal(
      Object.hasOwn(invalidSessionBody, "confirmationToken"),
      false,
      "Eine ungültige Sitzung darf keinen Bestätigungslink erhalten.",
    );
    assert.equal(deletionRequests.length, deletionsBeforeMixedSessionRequests);
    assert.deepEqual(captureMockState(), stateBeforeMixedSessionRequests);

    const deletionsBeforeForeignConfirmations = deletionRequests.length;
    const stateBeforeForeignConfirmations = captureMockState();
    const foreignConfirmations = await Promise.all([
      originalFetch(`${baseUrl}/confirm`, {
        method: "POST",
        headers: { ...accountBHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ confirmationToken: parallelLinks[0].confirmationToken }),
      }),
      originalFetch(`${baseUrl}/confirm`, {
        method: "POST",
        headers: { ...accountAHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ confirmationToken: parallelLinks[1].confirmationToken }),
      }),
    ]);
    assert.deepEqual(
      foreignConfirmations.map((response) => response.status),
      [403, 403],
      "Ein Konto darf keinen parallel angeforderten Link des anderen Kontos bestätigen.",
    );
    assert.equal(
      deletionRequests.length,
      deletionsBeforeForeignConfirmations,
      "Abgelehnte fremde Links dürfen keine Kontolöschung auslösen.",
    );
    assert.deepEqual(
      captureMockState(),
      stateBeforeForeignConfirmations,
      "Abgelehnte fremde Links müssen beide Konten und alle Favoriten unverändert lassen.",
    );

    const concurrentToken = createAccountDeletionToken(thirdAuthenticatedUserId, currentSigningKey);
    const deletionsBeforeConcurrentConfirmations = deletionRequests.length;
    const stateBeforeConcurrentConfirmations = captureMockState();
    concurrentDeleteTarget = thirdAuthenticatedUserId;
    const concurrentConfirmations = await Promise.all([
      originalFetch(`${baseUrl}/confirm`, {
        method: "POST",
        headers: { ...accountCHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ confirmationToken: concurrentToken.token }),
      }),
      originalFetch(`${baseUrl}/confirm`, {
        method: "POST",
        headers: { ...accountCHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ confirmationToken: concurrentToken.token }),
      }),
    ]);
    concurrentDeleteTarget = null;

    assert.deepEqual(
      concurrentConfirmations.map((response) => response.status),
      [204, 204],
      "Parallele Bestätigungen desselben Links müssen beide als erledigt gelten.",
    );
    assert.equal(
      deletionRequests.length,
      deletionsBeforeConcurrentConfirmations + 2,
      "Der Test muss beide parallelen Aufrufe des Admin-Endpunkts tatsächlich erreicht haben.",
    );
    assert.equal(
      effectiveConcurrentDeletions,
      1,
      "Der parallele Wiederholungsversuch darf die Kontolöschung nur einmal wirksam ausführen.",
    );
    assert.equal(mockAccounts.has(thirdAuthenticatedUserId), false);
    assert.deepEqual(
      captureMockState(),
      {
        accounts: stateBeforeConcurrentConfirmations.accounts.filter(
          (accountId) => accountId !== thirdAuthenticatedUserId,
        ),
        favorites: stateBeforeConcurrentConfirmations.favorites.filter(
          ([accountId]) => accountId !== thirdAuthenticatedUserId,
        ),
      },
      "Die Kontolöschung und der Favoritenabgleich müssen trotz paralleler Bestätigung genau einmal wirksam sein.",
    );

    const replayHeaders = {
      ...accountBHeaders,
      "Content-Type": "application/json",
    };
    const replayToken = createAccountDeletionToken(secondAuthenticatedUserId, currentSigningKey);
    rejectDeletedAccountSessions = true;
    const deletionsBeforeFirstUse = deletionRequests.length;
    const firstUseResponse = await originalFetch(`${baseUrl}/confirm`, {
      method: "POST",
      headers: replayHeaders,
      body: JSON.stringify({ confirmationToken: replayToken.token }),
    });
    assert.equal(firstUseResponse.status, 204);
    assert.equal(deletionRequests.length, deletionsBeforeFirstUse + 1);
    assert.equal(mockAccounts.has(secondAuthenticatedUserId), false);

    const stateAfterFirstUse = captureMockState();
    const deletionsAfterFirstUse = deletionRequests.length;
    const replayResponse = await originalFetch(`${baseUrl}/confirm`, {
      method: "POST",
      headers: replayHeaders,
      body: JSON.stringify({ confirmationToken: replayToken.token }),
    });
    assert.equal(replayResponse.status, 401);
    assert.deepEqual(await replayResponse.json(), {
      error: "Bitte melde dich zuerst an.",
    });
    assert.equal(
      deletionRequests.length,
      deletionsAfterFirstUse,
      "Ein nach erfolgreicher Löschung wiederverwendeter Link darf keinen zweiten Supabase-DELETE-Aufruf auslösen.",
    );
    assert.deepEqual(captureMockState(), stateAfterFirstUse);
  } finally {
    if (server?.listening) {
      await new Promise((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
      });
    }
    globalThis.fetch = originalFetch;
    savedEnvironment.forEach(restoreEnvironmentValue);
  }
});
