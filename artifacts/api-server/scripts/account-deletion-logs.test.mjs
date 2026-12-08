import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer as createHttpServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import test from "node:test";
import { createAccountDeletionToken } from "../src/services/accountDeletionToken.ts";

const serviceRoleKey = "test-service-role-key-never-log";
const signingKey = "test-account-deletion-signing-key-never-log";
const previousSigningKey = "test-previous-account-deletion-key-never-log";
const accessTokenForSuccess = "test-access-token-success-never-log";
const accessTokenForFailure = "test-access-token-failure-never-log";
const successfulAccountId = "123e4567-e89b-12d3-a456-426614174010";
const failedAccountId = "123e4567-e89b-12d3-a456-426614174011";

async function getAvailablePort() {
  const probe = createNetServer();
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

function sendJson(response, statusCode, body) {
  response.writeHead(statusCode, { "Content-Type": "application/json" });
  response.end(JSON.stringify(body));
}

function authUser(id) {
  return {
    id,
    aud: "authenticated",
    role: "authenticated",
    email: `${id}@example.invalid`,
    app_metadata: { provider: "email", providers: ["email"] },
    user_metadata: {},
    identities: [],
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
  };
}

function waitForStartup(child, getLogs) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      reject(new Error(`API server did not start. Logs: ${getLogs()}`));
    }, 10_000);
    timeout.unref();

    const check = () => {
      if (getLogs().includes('"msg":"Server listening"')) {
        clearTimeout(timeout);
        resolve();
      }
    };
    child.stdout.on("data", check);
    child.stderr.on("data", check);
    child.once("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    child.once("close", (code) => {
      clearTimeout(timeout);
      reject(new Error(`API server exited before becoming ready (${code}). Logs: ${getLogs()}`));
    });
  });
}

async function waitForLogText(getLogs, text) {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    if (getLogs().includes(text)) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Expected log output was not captured: ${text}`);
}

test("Kontolöschungslogs enthalten keine Schlüssel oder vollständigen Bestätigungstoken", async () => {
  const accessTokenIds = new Map([
    [accessTokenForSuccess, successfulAccountId],
    [accessTokenForFailure, failedAccountId],
  ]);
  let failNextDeleteForAccountId = null;
  const users = new Set([successfulAccountId, failedAccountId]);
  const supabaseServer = createHttpServer((request, response) => {
    const requestUrl = new URL(request.url ?? "/", "http://127.0.0.1");
    const authorization = request.headers.authorization ?? "";

    if (requestUrl.pathname === "/auth/v1/user") {
      const accessToken = authorization.replace(/^Bearer\s+/i, "");
      const userId = accessTokenIds.get(accessToken);
      if (!userId) {
        sendJson(response, 401, { message: "Invalid session" });
        return;
      }
      sendJson(response, 200, authUser(userId));
      return;
    }

    const adminUserMatch = requestUrl.pathname.match(/^\/auth\/v1\/admin\/users\/([^/]+)$/);
    if (adminUserMatch) {
      const userId = decodeURIComponent(adminUserMatch[1]);
      if (request.method === "GET") {
        sendJson(response, 200, authUser(userId));
        return;
      }
      if (request.method === "DELETE") {
        if (failNextDeleteForAccountId === userId) {
          failNextDeleteForAccountId = null;
          sendJson(response, 500, {
            code: "test_delete_failed",
            message: "Test-only database failure detail that must not be logged.",
          });
          return;
        }
        users.delete(userId);
        response.writeHead(204);
        response.end();
        return;
      }
    }

    sendJson(response, 404, { message: "Unexpected test request" });
  });

  await new Promise((resolve, reject) => {
    supabaseServer.once("error", reject);
    supabaseServer.listen(0, "127.0.0.1", resolve);
  });
  const supabaseAddress = supabaseServer.address();
  assert.ok(supabaseAddress && typeof supabaseAddress !== "string");

  const apiPort = await getAvailablePort();
  const child = spawn(process.execPath, ["--enable-source-maps", "./dist/index.mjs"], {
    cwd: process.cwd(),
    env: {
      PATH: process.env.PATH ?? "",
      NODE_ENV: "production",
      LOG_LEVEL: "info",
      PORT: String(apiPort),
      DATABASE_URL: "postgresql://127.0.0.1:1/account-deletion-log-test",
      SUPABASE_URL: `http://127.0.0.1:${supabaseAddress.port}`,
      SUPABASE_SERVICE_ROLE_KEY: serviceRoleKey,
      CUPCAL_ACCOUNT_DELETION_SIGNING_KEY: signingKey,
      CUPCAL_ACCOUNT_DELETION_PREVIOUS_SIGNING_KEY: previousSigningKey,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let logs = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => { logs += chunk; });
  child.stderr.on("data", (chunk) => { logs += chunk; });

  try {
    await waitForStartup(child, () => logs);
    const baseUrl = `http://127.0.0.1:${apiPort}/api/v1/account/deletion`;

    const issueSuccessResponse = await fetch(`${baseUrl}/request`, {
      method: "POST",
      headers: { Authorization: `Bearer ${accessTokenForSuccess}` },
    });
    assert.equal(issueSuccessResponse.status, 200);
    const successfulLink = await issueSuccessResponse.json();
    const previousKeyLink = createAccountDeletionToken(successfulAccountId, previousSigningKey);

    const successfulConfirmation = await fetch(`${baseUrl}/confirm`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessTokenForSuccess}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ confirmationToken: previousKeyLink.token }),
    });
    assert.equal(successfulConfirmation.status, 204);
    assert.equal(users.has(successfulAccountId), false);

    const issueFailureResponse = await fetch(`${baseUrl}/request`, {
      method: "POST",
      headers: { Authorization: `Bearer ${accessTokenForFailure}` },
    });
    assert.equal(issueFailureResponse.status, 200);
    const failedLink = await issueFailureResponse.json();

    failNextDeleteForAccountId = failedAccountId;
    const failedConfirmation = await fetch(`${baseUrl}/confirm`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessTokenForFailure}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ confirmationToken: failedLink.confirmationToken }),
    });
    assert.equal(failedConfirmation.status, 503);
    assert.equal(users.has(failedAccountId), true);

    await waitForLogText(() => logs, '"statusCode":503');
    child.kill("SIGTERM");
    await new Promise((resolve) => child.once("close", resolve));

    for (const sensitiveValue of [
      serviceRoleKey,
      signingKey,
      previousSigningKey,
      accessTokenForSuccess,
      accessTokenForFailure,
      successfulLink.confirmationToken,
      previousKeyLink.token,
      failedLink.confirmationToken,
    ]) {
      assert.equal(logs.includes(sensitiveValue), false, "Logs must not contain keys, access tokens, or full confirmation tokens.");
    }
    assert.ok(logs.includes("Supabase could not delete the confirmed account"), "The failed delete must retain a useful diagnostic.");
    assert.ok(logs.includes('"authStatus":500'));
    const loggedStatusCodes = [...logs.matchAll(/"statusCode":\s*(\d+)/g)].map((match) => Number(match[1]));
    assert.ok(loggedStatusCodes.includes(204), `Logs must retain the successful HTTP result. Observed: ${loggedStatusCodes}`);
    assert.ok(loggedStatusCodes.includes(503), `Logs must retain the failed HTTP result. Observed: ${loggedStatusCodes}`);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      await new Promise((resolve) => child.once("close", resolve));
    }
    await new Promise((resolve, reject) => {
      supabaseServer.close((error) => error ? reject(error) : resolve());
    });
  }
});
