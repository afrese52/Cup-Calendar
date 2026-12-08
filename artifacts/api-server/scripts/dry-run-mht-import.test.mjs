import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import test from "node:test";
import { build } from "esbuild";
import {
  extractMhtHtml,
  getSnapshotFreshness,
  MAX_SNAPSHOT_AGE_MS,
  mapTeamFormat,
  parseMhtSchedule,
} from "./dry-run-mht-import.mjs";

function makeMht(html, { region = "EU", date = "Mon, 09 Nov 2026 23:37:49 GMT" } = {}) {
  const boundary = "CupCalTestBoundary";
  return Buffer.from(
    [
      "From: <Saved by Blink>",
      `Snapshot-Content-Location: https://www.fortnite.com/competitive/schedule?region=${region}`,
      ...(date === null ? [] : [`Date: ${date}`]),
      `Content-Type: multipart/related; boundary="${boundary}"`,
      "",
      `--${boundary}`,
      "Content-Type: text/html; charset=utf-8",
      "Content-Transfer-Encoding: 8bit",
      "Content-Location: https://www.fortnite.com/competitive/schedule",
      "",
      html,
      `--${boundary}--`,
      "",
    ].join("\r\n"),
  );
}

// Anonymisierte Beispiele offizieller Fortnite-Eventkarten:
// - absolute WWW-URL mit /competitive/events/{slug}?round={round}
// - Apex-Domain mit optionalem Schrägstrich und zusätzlichen Query-Parametern
// - relativer Kartenlink mit round an einer anderen Query-Position
const OFFICIAL_EVENT_LINK_EXAMPLES = [
  {
    href: "https://www.fortnite.com/competitive/events/AnonCupAlpha?round=AnonRoundAlpha",
    slug: "AnonCupAlpha",
    round: "AnonRoundAlpha",
    title: "Battle Royale Solo Cash Cup Alpha",
  },
  {
    href: "https://fortnite.com/competitive/events/AnonCupBeta/?round=AnonRoundBeta&region=EU",
    slug: "AnonCupBeta",
    round: "AnonRoundBeta",
    title: "Zero Build Duos Victory Cup Beta",
  },
  {
    href: "/competitive/events/AnonCupGamma?region=EU&round=AnonRoundGamma",
    slug: "AnonCupGamma",
    round: "AnonRoundGamma",
    title: "Reload Trios Cash Cup Gamma",
  },
];

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve(`http://127.0.0.1:${server.address().port}`);
    });
  });
}

function closeServer(server) {
  return new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
}

async function loadApiApp() {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "cupcal-api-preview-test-"));
  const bundlePath = path.join(tempDir, "app.mjs");
  const previousRequire = globalThis.require;
  globalThis.require = createRequire(import.meta.url);
  try {
    await build({
      entryPoints: [fileURLToPath(new URL("../src/app.ts", import.meta.url))],
      bundle: true,
      format: "esm",
      platform: "node",
      outfile: bundlePath,
      logLevel: "silent",
      banner: {
        js: "import { createRequire as createBundleRequire } from 'node:module'; globalThis.require = createBundleRequire(import.meta.url);",
      },
    });
  } finally {
    if (previousRequire === undefined) delete globalThis.require;
    else globalThis.require = previousRequire;
  }

  try {
    const { default: app } = await import(pathToFileURL(bundlePath).href);
    return { app, tempDir };
  } catch (error) {
    await rm(tempDir, { recursive: true, force: true });
    throw error;
  }
}

test("liefert Snapshot-Alter und Warnstatus über den authentifizierten Admin-Vorschau-Endpunkt", async () => {
  const originalEnv = new Map(
    [
      "NODE_ENV",
      "SUPABASE_URL",
      "SUPABASE_SERVICE_ROLE_KEY",
      "CUPCAL_IMPORT_ADMIN_EMAILS",
      "CUPCAL_ADMIN_AUTH_TIMEOUT_MS",
    ]
      .map((key) => [key, process.env[key]]),
  );
  const previousRequire = globalThis.require;
  const databaseOperations = [];
  const importRpcRequests = [];
  const timedOutAuthResponses = [];
  let failExistingEventsQuery = false;
  const fakeSupabase = createServer((request, response) => {
    response.setHeader("Content-Type", "application/json");
    if (request.url === "/auth/v1/user") {
      if (request.headers.authorization === "Bearer auth-timeout-preview-token") {
        timedOutAuthResponses.push(response);
        return;
      }
      if (request.headers.authorization === "Bearer auth-disconnect-preview-token") {
        response.destroy();
        return;
      }
      if (request.headers.authorization === "Bearer auth-outage-preview-token") {
        response.statusCode = 503;
        response.end(JSON.stringify({
          message: "Auth provider temporarily unavailable",
          code: "server_error",
        }));
        return;
      }
      if (request.headers.authorization === "Bearer auth-missing-user-preview-token") {
        response.end(JSON.stringify({
          email: "admin@cupcal.test",
        }));
        return;
      }
      const usersByToken = {
        "Bearer valid-admin-preview-token": {
          id: "admin-preview-test-user",
          email: "admin@cupcal.test",
        },
        "Bearer valid-non-admin-preview-token": {
          id: "non-admin-preview-test-user",
          email: "player@cupcal.test",
        },
      };
      const user = usersByToken[request.headers.authorization];
      if (!user) {
        response.statusCode = 401;
        response.end(JSON.stringify({ message: "Invalid test session" }));
        return;
      }
      response.end(JSON.stringify(user));
      return;
    }
    if (request.url?.startsWith("/rest/v1/")) {
      databaseOperations.push({
        method: request.method,
        path: request.url,
      });
      if (request.url === "/rest/v1/rpc/commit_mht_import" && request.method === "POST") {
        const chunks = [];
        request.on("data", (chunk) => chunks.push(chunk));
        request.on("end", () => {
          const payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          importRpcRequests.push(payload);
          response.end(JSON.stringify({
            inserted_count: payload.p_events.length,
            updated_count: 0,
          }));
        });
        return;
      }
      if (request.url.startsWith("/rest/v1/fortnite_events") && request.method === "GET") {
        if (failExistingEventsQuery) {
          response.statusCode = 500;
          response.end(JSON.stringify({
            code: "XX000",
            message: "Sensitive database failure details",
            details: "Internal table diagnostic",
          }));
          return;
        }
        response.end(JSON.stringify([{
          id: "epic:PreviewAgeCup:PreviewAgeRound",
          title: "Battle Royale Solo Cash Cup",
          game_mode: "Battle Royale",
          game_ruleset: null,
          tournament_series: null,
          team_format: "Solo",
          tournament_type: null,
          category: null,
          start_time: null,
          end_time: null,
        }]));
        return;
      }
      response.statusCode = 405;
      response.end(JSON.stringify({ message: "Unexpected database operation" }));
      return;
    }
    response.statusCode = 404;
    response.end(JSON.stringify({ message: "Unexpected test request" }));
  });
  let fakeSupabaseUrl;
  let apiServer;
  let tempDir;

  try {
    fakeSupabaseUrl = await listen(fakeSupabase);
    process.env["NODE_ENV"] = "production";
    process.env["SUPABASE_URL"] = fakeSupabaseUrl;
    process.env["SUPABASE_SERVICE_ROLE_KEY"] = "test-service-role-key";
    process.env["CUPCAL_IMPORT_ADMIN_EMAILS"] = "admin@cupcal.test";
    process.env["CUPCAL_ADMIN_AUTH_TIMEOUT_MS"] = "25";

    const loaded = await loadApiApp();
    tempDir = loaded.tempDir;
    apiServer = loaded.app.listen(0, "127.0.0.1");
    await new Promise((resolve, reject) => {
      apiServer.once("error", reject);
      apiServer.once("listening", resolve);
    });
    const apiUrl = `http://127.0.0.1:${apiServer.address().port}`;
    const eventDate = new Intl.DateTimeFormat("de-DE", {
      timeZone: "UTC",
      day: "numeric",
      month: "long",
      year: "numeric",
    }).format(new Date(Date.now() + 7 * 24 * 60 * 60 * 1000));
    const html = `
      <html><body><h2>${eventDate}</h2>
        <a id="schedule-event-link-preview-unclosed"
          href="not a valid event link"
          aria-label="18:00–19:00 Uhr - Battle Royale Duos Cash Cup">
          <span>Battle Royale Duos Cash Cup mit fehlerhaftem Link</span>
        <a id="schedule-event-link-preview-age"
          href="/competitive/events/PreviewAgeCup?round=PreviewAgeRound"
          aria-label="19:00–20:00 Uhr - Battle Royale Solo Cash Cup">
          <span>Battle Royale Solo Cash Cup</span>
        </a>
        <a id="schedule-event-link-preview-age-duplicate"
          href="/competitive/events/PreviewAgeCup?round=PreviewAgeRound"
          aria-label="19:00–20:00 Uhr - Battle Royale Solo Cash Cup">
          <span>Battle Royale Solo Cash Cup – doppelte Karte</span>
        </a>
        <a id="schedule-event-link-preview-foreign"
          href="https://events.example/competitive/events/ForeignPreviewCup?round=ForeignPreviewRound"
          aria-label="20:00–21:00 Uhr - Battle Royale Duos Cash Cup">
          <span>Battle Royale Duos Cash Cup</span>
        </a>
        <a id="schedule-event-link-preview-missing-id"
          href="https://www.fortnite.com/competitive/events/PreviewMissingIdCup?region=EU&utm_source=private-test"
          aria-label="21:00–22:00 Uhr - Battle Royale Trios Cash Cup">
          <span>Battle Royale Trios Cash Cup</span>
        </a>
        <a id="schedule-event-link-preview-multiple-rounds"
          href="https://www.fortnite.com/competitive/events/PreviewMultipleRoundsCup?round=FirstRound&round=SecondRound"
          aria-label="22:00–23:00 Uhr - Battle Royale Squads Cash Cup">
          <span>Battle Royale Squads Cash Cup</span>
        </a>
        <a id="schedule-event-link-preview-empty-round"
          href="https://www.fortnite.com/competitive/events/PreviewEmptyRoundCup?round="
          aria-label="23:00–23:59 Uhr - Battle Royale Solo Cash Cup">
          <span>Battle Royale Solo Cash Cup</span>
        </a>
      </body></html>`;

    async function preview(date) {
      const startedAt = Date.now();
      const response = await fetch(`${apiUrl}/api/v1/admin/events/import/preview`, {
        method: "POST",
        headers: {
          Authorization: "Bearer valid-admin-preview-token",
          "Content-Type": "text/plain; charset=utf-8",
        },
        body: makeMht(html, { date }),
      });
      const completedAt = Date.now();
      const result = await response.json();
      assert.equal(response.status, 200, JSON.stringify(result));
      return {
        result,
        startedAt,
        completedAt,
      };
    }

    const freshDate = new Date().toUTCString();
    const fresh = await preview(freshDate);
    const freshSnapshot = Date.parse(fresh.result.snapshotAt);
    assert.equal(fresh.result.isSnapshotStale, false);
    assert.equal(fresh.result.cardCount, 7);
    assert.equal(fresh.result.importableCount, 1);
    assert.equal(fresh.result.events.length, 1);
    assert.equal(fresh.result.events[0].id, "epic:PreviewAgeCup:PreviewAgeRound");
    assert.equal(fresh.result.invalidCount, 6);
    assert.deepEqual(fresh.result.issues, [{
      id: null,
      title: "Battle Royale Duos Cash Cup mit fehlerhaftem Link",
      errors: ["Der Turnierlink ist nicht geschlossen."],
    }, {
      id: "epic:PreviewAgeCup:PreviewAgeRound",
      title: "Battle Royale Solo Cash Cup – doppelte Karte",
      errors: ["Doppelte Event-/Rundenkennung."],
    }, {
      id: "epic:ForeignPreviewCup:ForeignPreviewRound",
      title: "Battle Royale Duos Cash Cup",
      errors: ["Der Eventlink verweist nicht auf eine offizielle Fortnite-Domain."],
    }, {
      id: null,
      title: "Battle Royale Trios Cash Cup",
      eventUrl: "https://www.fortnite.com/competitive/events/PreviewMissingIdCup",
      errors: ["Die Rundenkennung fehlt oder heißt anders; prüfe den Parameter „round“ im Link."],
    }, {
      id: null,
      title: "Battle Royale Squads Cash Cup",
      errors: ["Der Link enthält mehrere Rundenkennungen und ist dadurch mehrdeutig."],
    }, {
      id: null,
      title: "Battle Royale Solo Cash Cup",
      errors: ["Die Rundenkennung im Link ist leer."],
    }]);
    assert.ok(fresh.result.snapshotAgeMs >= fresh.startedAt - freshSnapshot);
    assert.ok(fresh.result.snapshotAgeMs <= fresh.completedAt - freshSnapshot);
    assert.ok(fresh.result.snapshotAgeMs <= MAX_SNAPSHOT_AGE_MS);
    assert.equal(fresh.result.updateCount, 1);
    assert.equal(fresh.result.newCount, 0);
    assert.equal(
      fresh.result.events.find((event) => event.id === "epic:PreviewAgeCup:PreviewAgeRound").willUpdate,
      true,
    );

    const staleDate = new Date(Date.now() - MAX_SNAPSHOT_AGE_MS - 5_000).toUTCString();
    const stale = await preview(staleDate);
    const staleSnapshot = Date.parse(stale.result.snapshotAt);
    assert.equal(stale.result.isSnapshotStale, true);
    assert.ok(stale.result.snapshotAgeMs > MAX_SNAPSHOT_AGE_MS);
    assert.ok(stale.result.snapshotAgeMs >= stale.startedAt - staleSnapshot);
    assert.ok(stale.result.snapshotAgeMs <= stale.completedAt - staleSnapshot);

    const timeless = await preview(null);
    assert.equal(timeless.result.snapshotAt, null);
    assert.equal(timeless.result.snapshotAgeMs, null);
    assert.equal(timeless.result.isSnapshotStale, false);

    assert.equal(databaseOperations.length, 2, "Vorschauen mit importierbaren Terminen prüfen den gespeicherten Kalender.");
    assert.ok(
      databaseOperations.every((operation) => operation.method === "GET"),
      `Die Vorschau darf keine Datenbank-Schreiboperation ausführen: ${JSON.stringify(databaseOperations)}`,
    );
    assert.ok(databaseOperations.every((operation) => operation.path.startsWith("/rest/v1/fortnite_events?")));
    assert.ok(databaseOperations.every((operation) => (
      new URL(operation.path, fakeSupabaseUrl).searchParams
        .get("id")
        ?.includes("epic:PreviewAgeCup:PreviewAgeRound")
    )));

    failExistingEventsQuery = true;
    const operationsBeforeCalendarQueryFailure = databaseOperations.length;
    const calendarQueryFailureResponse = await fetch(`${apiUrl}/api/v1/admin/events/import/preview`, {
      method: "POST",
      headers: {
        Authorization: "Bearer valid-admin-preview-token",
        "Content-Type": "text/plain; charset=utf-8",
      },
      body: makeMht(html, { date: freshDate }),
    });
    const calendarQueryFailureResult = await calendarQueryFailureResponse.json();
    assert.equal(calendarQueryFailureResponse.status, 503, JSON.stringify(calendarQueryFailureResult));
    assert.deepEqual(calendarQueryFailureResult, {
      error: "Vorhandene Termine können gerade nicht geprüft werden.",
    });
    assert.ok(
      !JSON.stringify(calendarQueryFailureResult).includes("Sensitive database failure details"),
      "Die Vorschau darf keine Datenbankdetails preisgeben.",
    );
    assert.ok(databaseOperations.length > operationsBeforeCalendarQueryFailure);
    assert.ok(
      databaseOperations.slice(operationsBeforeCalendarQueryFailure)
        .every((operation) => operation.path.startsWith("/rest/v1/fortnite_events?")),
      "Der simulierte Fehler muss bei der Prüfung vorhandener Kalendertermine auftreten.",
    );
    failExistingEventsQuery = false;

    const operationsBeforeNonAdminPreview = databaseOperations.length;
    const deniedResponse = await fetch(`${apiUrl}/api/v1/admin/events/import/preview`, {
      method: "POST",
      headers: {
        Authorization: "Bearer valid-non-admin-preview-token",
        "Content-Type": "text/plain; charset=utf-8",
      },
      body: makeMht(html, { date: freshDate }),
    });
    const deniedResult = await deniedResponse.json();
    assert.equal(deniedResponse.status, 403, JSON.stringify(deniedResult));
    assert.equal(deniedResult.authorized, false);
    assert.equal(databaseOperations.length, operationsBeforeNonAdminPreview);

    const operationsBeforeNonAdminAccessCheck = databaseOperations.length;
    const nonAdminAccessResponse = await fetch(`${apiUrl}/api/v1/admin/import-access`, {
      headers: {
        Authorization: "Bearer valid-non-admin-preview-token",
      },
    });
    const nonAdminAccessResult = await nonAdminAccessResponse.json();
    assert.equal(nonAdminAccessResponse.status, 403);
    assert.deepEqual(nonAdminAccessResult, {
      authorized: false,
      reason: "not_admin",
    });
    assert.equal(databaseOperations.length, operationsBeforeNonAdminAccessCheck);

    const adminAccessResponse = await fetch(`${apiUrl}/api/v1/admin/import-access`, {
      headers: {
        Authorization: "Bearer valid-admin-preview-token",
      },
    });
    const adminAccessResult = await adminAccessResponse.json();
    assert.equal(adminAccessResponse.status, 200);
    assert.deepEqual(adminAccessResult, {
      authorized: true,
      reason: null,
    });

    const operationsBeforeMissingAuthUserCheck = databaseOperations.length;
    const missingAuthUserResponse = await fetch(`${apiUrl}/api/v1/admin/import-access`, {
      headers: {
        Authorization: "Bearer auth-missing-user-preview-token",
      },
    });
    const missingAuthUserResult = await missingAuthUserResponse.json();
    assert.equal(missingAuthUserResponse.status, 401);
    assert.deepEqual(missingAuthUserResult, {
      error: "Bitte melde dich zuerst an.",
    });
    assert.notEqual(missingAuthUserResult.authorized, true);
    assert.equal(databaseOperations.length, operationsBeforeMissingAuthUserCheck);

    const operationsBeforeAuthOutagePreview = databaseOperations.length;
    const unavailableResponse = await fetch(`${apiUrl}/api/v1/admin/events/import/preview`, {
      method: "POST",
      headers: {
        Authorization: "Bearer auth-outage-preview-token",
        "Content-Type": "text/plain; charset=utf-8",
      },
      body: makeMht(html, { date: freshDate }),
    });
    const unavailableResult = await unavailableResponse.json();
    assert.equal(unavailableResponse.status, 503, JSON.stringify(unavailableResult));
    assert.deepEqual(unavailableResult, {
      error: "Die Anmeldung kann gerade nicht geprüft werden.",
    });
    assert.equal(databaseOperations.length, operationsBeforeAuthOutagePreview);

    const operationsBeforeAuthDisconnectPreview = databaseOperations.length;
    const disconnectedResponse = await fetch(`${apiUrl}/api/v1/admin/events/import/preview`, {
      method: "POST",
      headers: {
        Authorization: "Bearer auth-disconnect-preview-token",
        "Content-Type": "text/plain; charset=utf-8",
      },
      body: makeMht(html, { date: freshDate }),
    });
    const disconnectedResult = await disconnectedResponse.json();
    assert.equal(disconnectedResponse.status, 503, JSON.stringify(disconnectedResult));
    assert.deepEqual(disconnectedResult, {
      error: "Die Anmeldung kann gerade nicht geprüft werden.",
    });
    assert.equal(databaseOperations.length, operationsBeforeAuthDisconnectPreview);

    const operationsBeforeAuthTimeoutPreview = databaseOperations.length;
    const timedOutResponse = await fetch(`${apiUrl}/api/v1/admin/events/import/preview`, {
      method: "POST",
      headers: {
        Authorization: "Bearer auth-timeout-preview-token",
        "Content-Type": "text/plain; charset=utf-8",
      },
      body: "invalid schedule body",
    });
    const timedOutResult = await timedOutResponse.json();
    assert.equal(timedOutResponse.status, 503, JSON.stringify(timedOutResult));
    assert.deepEqual(timedOutResult, {
      error: "Die Anmeldung kann gerade nicht geprüft werden.",
    });
    assert.equal(databaseOperations.length, operationsBeforeAuthTimeoutPreview);
    assert.equal(timedOutAuthResponses.length, 1);
    for (const response of timedOutAuthResponses) response.destroy();
    timedOutAuthResponses.length = 0;

    const importAccessUnavailableResponse = await fetch(`${apiUrl}/api/v1/admin/import-access`, {
      headers: {
        Authorization: "Bearer auth-outage-preview-token",
      },
    });
    const importAccessUnavailableResult = await importAccessUnavailableResponse.json();
    assert.equal(
      importAccessUnavailableResponse.status,
      503,
      JSON.stringify(importAccessUnavailableResult),
    );
    assert.deepEqual(importAccessUnavailableResult, {
      error: "Die Anmeldung kann gerade nicht geprüft werden.",
    });
    assert.notEqual(importAccessUnavailableResult.authorized, true);

    const operationsBeforeAuthDisconnectAccessCheck = databaseOperations.length;
    const disconnectedAccessResponse = await fetch(`${apiUrl}/api/v1/admin/import-access`, {
      headers: {
        Authorization: "Bearer auth-disconnect-preview-token",
      },
    });
    const disconnectedAccessResult = await disconnectedAccessResponse.json();
    assert.equal(
      disconnectedAccessResponse.status,
      503,
      JSON.stringify(disconnectedAccessResult),
    );
    assert.deepEqual(disconnectedAccessResult, {
      error: "Die Anmeldung kann gerade nicht geprüft werden.",
    });
    assert.notEqual(disconnectedAccessResult.authorized, true);
    assert.equal(databaseOperations.length, operationsBeforeAuthDisconnectAccessCheck);

    const importResponse = await fetch(`${apiUrl}/api/v1/admin/events/import`, {
      method: "POST",
      headers: {
        Authorization: "Bearer valid-admin-preview-token",
        "Content-Type": "text/plain; charset=utf-8",
        "Idempotency-Key": "dry-run-mht-import-test",
      },
      body: makeMht(html, { date: freshDate }),
    });
    const importResult = await importResponse.json();
    assert.equal(importResponse.status, 200, JSON.stringify(importResult));
    assert.equal(importResult.importedCount, 1);
    assert.equal(importResult.skippedInvalidCount, 6);
    assert.equal(importRpcRequests.length, 1);
    assert.equal(importRpcRequests[0].p_events.length, 1);
    assert.deepEqual(
      importRpcRequests[0].p_events.map((event) => event.id),
      ["epic:PreviewAgeCup:PreviewAgeRound"],
      "Der Import übernimmt gültige Termine, aber keine fehlerhaften Karten.",
    );
    assert.equal(
      importRpcRequests[0].p_history.skipped_cards.some(
        (card) => card.title === "Battle Royale Duos Cash Cup mit fehlerhaftem Link",
      ),
      true,
      "Die fehlerhafte Karte wird im Importprotokoll als übersprungen festgehalten.",
    );
  } finally {
    if (apiServer?.listening) await closeServer(apiServer);
    for (const response of timedOutAuthResponses) response.destroy();
    if (fakeSupabase.listening) await closeServer(fakeSupabase);
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
    if (previousRequire === undefined) delete globalThis.require;
    else globalThis.require = previousRequire;
    for (const [key, value] of originalEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("liest Eventkarten und wandelt die Berliner Ortszeit nach UTC um", () => {
  const html = `
    <html><body>
      <h2>10. November 2026</h2>
      <a id="schedule-event-link-epicgames_S43_Cup_EU-S43_Cup_Event1_EU"
        href="https://www.fortnite.com/competitive/events/S43_Cup?round=S43_Cup_Event1_EU"
        aria-label="19:00–22:00 Uhr - Battle Royale Solo Cash Cup – Wettkampfabschnitt 1">
        <span>Battle Royale Solo Cash Cup</span>
      </a>
    </body></html>`;
  const result = parseMhtSchedule(makeMht(html));

  assert.equal(result.region, "EU");
  assert.equal(result.cardCount, 1);
  assert.equal(result.validCount, 1);
  assert.equal(result.upcomingAtSnapshot, 1);
  assert.equal(result.events[0].id, "epic:S43_Cup:S43_Cup_Event1_EU");
  assert.equal(result.events[0].title, "Battle Royale Solo Cash Cup");
  assert.equal(result.events[0].start_time, "2026-11-10T18:00:00.000Z");
  assert.equal(result.events[0].end_time, "2026-11-10T21:00:00.000Z");
  assert.equal(result.events[0].team_format, "Solo");
  assert.equal(result.events[0].tournament_type, "Cash Cup");
});

test("übernimmt dieselbe Eventkennung nur einmal und weist die zweite Karte aus", () => {
  const html = `
    <html><body>
      <h2>10. November 2026</h2>
      <a id="schedule-event-link-first"
        href="/competitive/events/DuplicateCup?round=DuplicateRound"
        aria-label="19:00–20:00 Uhr - Battle Royale Solo Cash Cup">
        <span>Battle Royale Solo Cash Cup</span>
      </a>
      <a id="schedule-event-link-second"
        href="/competitive/events/DuplicateCup?round=DuplicateRound"
        aria-label="19:00–20:00 Uhr - Battle Royale Solo Cash Cup">
        <span>Battle Royale Solo Cash Cup – zweite Karte</span>
      </a>
    </body></html>`;
  const result = parseMhtSchedule(makeMht(html));

  assert.equal(result.cardCount, 2);
  assert.equal(result.validCount, 1);
  assert.equal(result.invalidCount, 1);
  assert.deepEqual(result.events.map(({ id }) => id), ["epic:DuplicateCup:DuplicateRound"]);
  assert.deepEqual(result.issues.map(({ id, title, errors }) => ({ id, title, errors })), [{
    id: "epic:DuplicateCup:DuplicateRound",
    title: "Battle Royale Solo Cash Cup – zweite Karte",
    errors: ["Doppelte Event-/Rundenkennung."],
  }]);
});

test("lässt eine gültige Karte nach einer ungültigen Karte mit gleicher Kennung zu", () => {
  const html = `
    <html><body>
      <h2>10. November 2026</h2>
      <a id="schedule-event-link-invalid-first"
        href="/competitive/events/RecoverDuplicateCup?round=RecoverDuplicateRound"
        aria-label="19:00–20:00 Uhr - Battle Royale Solo">
        <span>Battle Royale Solo</span>
      </a>
      <a id="schedule-event-link-valid-second"
        href="/competitive/events/RecoverDuplicateCup?round=RecoverDuplicateRound"
        aria-label="19:00–20:00 Uhr - Battle Royale Solo Cash Cup">
        <span>Battle Royale Solo Cash Cup</span>
      </a>
    </body></html>`;
  const result = parseMhtSchedule(makeMht(html));

  assert.equal(result.validCount, 1);
  assert.equal(result.invalidCount, 1);
  assert.equal(result.events[0].id, "epic:RecoverDuplicateCup:RecoverDuplicateRound");
  assert.deepEqual(result.issues.map(({ id, errors }) => ({ id, errors })), [{
    id: "epic:RecoverDuplicateCup:RecoverDuplicateRound",
    errors: ["Turnierart fehlt oder ist nicht eindeutig angegeben."],
  }]);
});

test("erkennt dokumentierte, anonymisierte offizielle Eventlink-Muster", () => {
  const cards = OFFICIAL_EVENT_LINK_EXAMPLES.map(({ href, title }, index) => `
    <a id="schedule-event-link-format-example-${index}"
      href="${href}"
      aria-label="19:00–20:00 Uhr - ${title}">
      <span>${title}</span>
    </a>`).join("");
  const result = parseMhtSchedule(makeMht(`
    <html><body><h2>10. November 2026</h2>${cards}</body></html>
  `));

  assert.equal(result.cardCount, OFFICIAL_EVENT_LINK_EXAMPLES.length);
  assert.equal(result.validCount, OFFICIAL_EVENT_LINK_EXAMPLES.length);
  assert.equal(result.invalidCount, 0);
  assert.deepEqual(result.events.map(({ id, title }) => ({ id, title })),
    OFFICIAL_EVENT_LINK_EXAMPLES.map(({ slug, round, title }) => ({
      id: `epic:${slug}:${round}`,
      title,
    })),
  );
  assert.deepEqual(result.issues, []);
});

test("zeigt nicht unterstützte offizielle Eventlink-Varianten mit Prüfhinweis", () => {
  const examples = [
    {
      href: "https://www.fortnite.com/competition/events/AnonLegacyCup?round=AnonLegacyRound&region=EU&utm_source=private-test#top",
      title: "Battle Royale Solo Cash Cup mit abweichendem Pfad",
    },
    {
      href: "https://www.fortnite.com/competitive/events/AnonQueryCup?eventRound=AnonQueryRound&tracking=private-test",
      title: "Battle Royale Duos Cash Cup mit abweichender Rundenangabe",
    },
    {
      href: "http://www.fortnite.com/competitive/events/AnonHttpCup?round=AnonHttpRound",
      title: "Battle Royale Trios Cash Cup mit unsicherem Protokoll",
    },
    {
      href: "https://www.fortnite.com/competitive/events/Anon%2FNestedCup?round=AnonNestedRound",
      title: "Battle Royale Squads Cash Cup mit mehrdeutigem Pfad",
    },
  ];
  const cards = examples.map(({ href, title }, index) => `
    <a id="schedule-event-link-unsupported-${index}"
      href="${href}"
      aria-label="19:00–20:00 Uhr - ${title}">
      <span>${title}</span>
    </a>`).join("");
  const result = parseMhtSchedule(makeMht(`
    <html><body><h2>10. November 2026</h2>${cards}</body></html>
  `));

  assert.equal(result.cardCount, examples.length);
  assert.equal(result.validCount, 0);
  assert.equal(result.invalidCount, examples.length);
  assert.deepEqual(result.events, []);
  assert.deepEqual(
    result.issues.map(({ id, title, eventUrl, errors }) => ({ id, title, eventUrl, errors })),
    examples.map(({ title }, index) => ({
      id: null,
      title,
      eventUrl: [
        "https://www.fortnite.com/competition/events/AnonLegacyCup?round=AnonLegacyRound",
        "https://www.fortnite.com/competitive/events/AnonQueryCup?eventRound=AnonQueryRound",
        "http://www.fortnite.com/competitive/events/AnonHttpCup?round=AnonHttpRound",
        "https://www.fortnite.com/competitive/events/Anon%2FNestedCup?round=AnonNestedRound",
      ][index],
      errors: [[
        "Der Eventpfad ist unbekannt; prüfe, ob Fortnite den Pfad geändert hat.",
      ], [
        "Die Rundenkennung fehlt oder heißt anders; prüfe den Parameter „round“ im Link.",
      ], [
        "Das Protokoll wird nicht unterstützt; prüfe, ob Fortnite weiterhin HTTPS-Links verwendet.",
      ], [
        "Der Eventpfad ist unbekannt; prüfe, ob Fortnite den Pfad geändert hat.",
      ]][index],
    })),
  );
});

test("gibt offizielle Eventlinks mit fremdem Protokoll nicht als prüfbare URL aus", () => {
  const examples = [
    {
      href: "ftp://www.fortnite.com/competitive/events/FtpCup?round=FtpRound",
      title: "Battle Royale Solo Cash Cup mit FTP-Protokoll",
    },
    {
      href: "fortnite-event://www.fortnite.com/competitive/events/CustomCup?round=CustomRound",
      title: "Battle Royale Duos Cash Cup mit benutzerdefiniertem Protokoll",
    },
  ];
  const cards = examples.map(({ href, title }, index) => `
    <a id="schedule-event-link-foreign-protocol-${index}"
      href="${href}"
      aria-label="19:00–20:00 Uhr - ${title}">
      <span>${title}</span>
    </a>`).join("");
  const result = parseMhtSchedule(makeMht(`
    <html><body><h2>10. November 2026</h2>${cards}</body></html>
  `));

  assert.equal(result.cardCount, examples.length);
  assert.equal(result.validCount, 0);
  assert.equal(result.invalidCount, examples.length);
  assert.deepEqual(result.events, []);
  assert.equal(result.issues.length, examples.length);
  for (const issue of result.issues) {
    assert.equal(issue.id, null);
    assert.equal("eventUrl" in issue, false);
    assert.deepEqual(issue.errors, [
      "Das Protokoll wird nicht unterstützt; prüfe, ob Fortnite weiterhin HTTPS-Links verwendet.",
    ]);
  }
});

test("lehnt mehrfache oder leere Rundenkennungen mit Kennung, Titel und Grund ab", () => {
  const html = `
    <html><body>
      <h2>10. November 2026</h2>
      <a id="schedule-event-link-multiple-rounds"
        href="/competitive/events/MultipleRoundsCup?round=FirstRound&round=SecondRound"
        aria-label="19:00–20:00 Uhr - Battle Royale Solo Cash Cup">
        <span>Battle Royale Solo Cash Cup mit mehreren Runden</span>
      </a>
      <a id="schedule-event-link-empty-round"
        href="/competitive/events/EmptyRoundCup?round="
        aria-label="20:00–21:00 Uhr - Battle Royale Duos Cash Cup">
        <span>Battle Royale Duos Cash Cup ohne Runde</span>
      </a>
    </body></html>`;
  const result = parseMhtSchedule(makeMht(html));

  assert.equal(result.cardCount, 2);
  assert.equal(result.validCount, 0);
  assert.equal(result.invalidCount, 2);
  assert.deepEqual(result.events, []);
  assert.deepEqual(
    result.issues.map(({ id, title, errors }) => ({ id, title, errors })),
    [{
      id: null,
      title: "Battle Royale Solo Cash Cup mit mehreren Runden",
      errors: ["Der Link enthält mehrere Rundenkennungen und ist dadurch mehrdeutig."],
    }, {
      id: null,
      title: "Battle Royale Duos Cash Cup ohne Runde",
      errors: ["Die Rundenkennung im Link ist leer."],
    }],
  );
});

test("ordnet nur ausdrücklich erkennbare Turnierarten zu", () => {
  const titles = [
    ["Battle Royale Solo FNCS", "FNCS"],
    ["Battle Royale Solo Cash Cup", "Cash Cup"],
    ["Battle Royale Solo Ranked Cup", "Ranked Cup"],
    ["Battle Royale Solo Community Cup", "Community"],
  ];
  const cards = titles.map(([title], index) => `
    <a id="schedule-event-link-type-${index}"
      href="/competitive/events/Type${index}?round=TypeRound${index}"
      aria-label="19:00–20:00 Uhr - ${title}">
      <span>${title}</span>
    </a>`).join("");
  const result = parseMhtSchedule(makeMht(`
    <html><body><h2>10. November 2026</h2>${cards}</body></html>
  `));

  assert.equal(result.validCount, titles.length);
  assert.deepEqual(result.events.map((event) => event.tournament_type), titles.map(([, type]) => type));
  assert.deepEqual(result.issues, []);
});

test("zeigt unbekannte und widersprüchliche Turnierarten als nicht importierte Karten", () => {
  const titles = [
    "Battle Royale Solo Invitational",
    "Battle Royale Solo FNCS Cash Cup",
  ];
  const cards = titles.map((title, index) => `
    <a id="schedule-event-link-unknown-type-${index}"
      href="/competitive/events/UnknownType${index}?round=UnknownTypeRound${index}"
      aria-label="19:00–20:00 Uhr - ${title}">
      <span>${title}</span>
    </a>`).join("");
  const result = parseMhtSchedule(makeMht(`
    <html><body><h2>10. November 2026</h2>${cards}</body></html>
  `));

  assert.equal(result.cardCount, 2);
  assert.equal(result.validCount, 0);
  assert.equal(result.invalidCount, 2);
  assert.deepEqual(result.events, []);
  assert.deepEqual(
    result.issues.map(({ id, title, errors }) => ({ id, title, errors })),
    titles.map((title, index) => ({
      id: `epic:UnknownType${index}:UnknownTypeRound${index}`,
      title,
      errors: ["Turnierart fehlt oder ist nicht eindeutig angegeben."],
    })),
  );
});

test("ordnet mehrere Karten dem jeweils zuletzt gelesenen Datum zu", () => {
  const html = `
    <html><body>
      <h2>10. November 2026</h2>
      <a id="schedule-event-link-a" href="/competitive/events/CupA?round=RoundA"
        aria-label="19:00–20:00 Uhr - Battle Royale Solo Cash Cup A"><span>Battle Royale Solo Cash Cup A</span></a>
      <h2>12. November 2026</h2>
      <a id="schedule-event-link-b" href="/competitive/events/CupB?round=RoundB"
        aria-label="18:00–20:00 Uhr - Duos Reload Cash Cup"><span>Duos Reload Cash Cup</span></a>
    </body></html>`;
  const result = parseMhtSchedule(makeMht(html));

  assert.equal(result.validCount, 2);
  assert.equal(result.events[0].start_time, "2026-11-10T18:00:00.000Z");
  assert.equal(result.events[1].start_time, "2026-11-12T17:00:00.000Z");
  assert.equal(result.events[1].game_mode, "Reload");
  assert.equal(result.events[1].team_format, "Duos");
});

test("erkennt FNCS Reload Solos als eindeutiges Solo-Format", () => {
  const html = `
    <html><body>
      <h2>10. November 2026</h2>
      <a id="schedule-event-link-fncs-solos"
        href="/competitive/events/FNCS_Reload?round=FNCS_Reload_Solos"
        aria-label="19:00–22:00 Uhr - FNCS Reload Solos – Runden">
        <span>FNCS Reload Solos – Runden</span>
      </a>
    </body></html>`;
  const result = parseMhtSchedule(makeMht(html));

  assert.equal(result.validCount, 1);
  assert.equal(result.events[0].team_format, "Solo");
  assert.deepEqual(result.events[0].review_warnings, []);
});

test("erkennt ausdrücklich angegebene Solo-, Duo-, Trio- und Squads-Formate", () => {
  const formats = [
    ["Battle Royale Solo Cash Cup", "Solo"],
    ["Reload Duos Cash Cup", "Duos"],
    ["Zero Build Trio Victory Cup", "Trios"],
    ["Creative Squads Community Cup", "Squads"],
  ];
  const cards = formats.map(([title], index) => `
    <a id="schedule-event-link-format-${index}"
      href="/competitive/events/Format${index}?round=Round${index}"
      aria-label="19:00–20:00 Uhr - ${title}">
      <span>${title}</span>
    </a>`).join("");
  const result = parseMhtSchedule(makeMht(`
    <html><body><h2>10. November 2026</h2>${cards}</body></html>
  `));

  assert.equal(result.validCount, formats.length);
  assert.deepEqual(result.events.map((event) => event.team_format), formats.map(([, format]) => format));
  assert.deepEqual(result.issues, []);
});

test("importiert explizite Formate nur mit offiziellen Fortnite-Eventlinks", () => {
  const html = `
    <html><body>
      <h2>10. November 2026</h2>
      <a id="schedule-event-link-external"
        href="https://fortnite.com.attacker.example/competitive/events/ForeignCup?round=ForeignRound"
        aria-label="19:00–20:00 Uhr - Battle Royale Solo Cash Cup">
        <span>Battle Royale Solo Cash Cup</span>
      </a>
      <a id="schedule-event-link-official"
        href="https://www.fortnite.com/competitive/events/OfficialCup?round=OfficialRound"
        aria-label="19:00–20:00 Uhr - Battle Royale Solo Cash Cup">
        <span>Battle Royale Solo Cash Cup</span>
      </a>
    </body></html>`;
  const result = parseMhtSchedule(makeMht(html));

  assert.equal(result.cardCount, 2);
  assert.equal(result.validCount, 1);
  assert.equal(result.invalidCount, 1);
  assert.deepEqual(result.events.map((event) => event.id), [
    "epic:OfficialCup:OfficialRound",
  ]);
  assert.deepEqual(result.issues.map(({ id, title, errors }) => ({ id, title, errors })), [{
    id: "epic:ForeignCup:ForeignRound",
    title: "Battle Royale Solo Cash Cup",
    errors: ["Der Eventlink verweist nicht auf eine offizielle Fortnite-Domain."],
  }]);
});

test("importiert nur eindeutig erkennbare Spielmodi", () => {
  const cards = [
    "Battle Royale Solo Cash Cup",
    "Zero Build Duos Cash Cup",
    "Reload Trios Cash Cup",
    "Creative Squads Community Cup",
  ].map((title, index) => `
    <a id="schedule-event-link-mode-${index}"
      href="/competitive/events/Mode${index}?round=Round${index}"
      aria-label="19:00–20:00 Uhr - ${title}">
      <span>${title}</span>
    </a>`).join("") + `
    <a id="schedule-event-link-mode-in-label"
      href="/competitive/events/ModeInLabel?round=ModeInLabel"
      aria-label="19:00–20:00 Uhr - Reload Solos – Runden">
      <span>Solo Cash Cup</span>
    </a>`;
  const result = parseMhtSchedule(makeMht(`
    <html><body><h2>10. November 2026</h2>${cards}</body></html>
  `));

  assert.equal(result.validCount, 5);
  assert.deepEqual(
    result.events.map((event) => event.game_mode),
    ["Battle Royale", "Zero Build", "Reload", "Community", "Reload"],
  );
  assert.deepEqual(result.issues, []);
});

test("sperrt fehlende, allgemeine und widersprüchliche Spielmodusangaben", () => {
  const titles = [
    "Solo Cash Cup",
    "Duos Community Cup",
    "Zero Build Creative Trios Cash Cup",
    "Duos Team Rumble Cash Cup",
  ];
  const cards = titles.map((title, index) => `
    <a id="schedule-event-link-unknown-mode-${index}"
      href="/competitive/events/UnknownMode${index}?round=UnknownRound${index}"
      aria-label="19:00–20:00 Uhr - ${title}">
      <span>${title}</span>
    </a>`).join("");
  const result = parseMhtSchedule(makeMht(`
    <html><body><h2>10. November 2026</h2>${cards}</body></html>
  `));

  assert.equal(result.cardCount, 4);
  assert.equal(result.validCount, 0);
  assert.equal(result.invalidCount, 4);
  assert.deepEqual(result.events, []);
  assert.deepEqual(
    result.issues.map(({ id, title, errors }) => ({ id, title, errors })),
    titles.map((title, index) => ({
      id: `epic:UnknownMode${index}:UnknownRound${index}`,
      title,
      errors: ["Spielmodus fehlt oder ist nicht eindeutig angegeben."],
    })),
  );
});

test("sperrt ein unbekanntes oder widersprüchliches Spielformat mit Kennung und Titel", () => {
  const html = `
    <html><body>
      <h2>10. November 2026</h2>
      <a id="schedule-event-link-unknown"
        href="/competitive/events/UnknownCup?round=UnknownRound"
        aria-label="19:00–22:00 Uhr - Battle Royale Team Cash Cup">
        <span>Battle Royale Team Cash Cup</span>
      </a>
      <a id="schedule-event-link-conflict"
        href="/competitive/events/ConflictCup?round=ConflictRound"
        aria-label="19:00–22:00 Uhr - Zero Build Solo Duos Cash Cup">
        <span>Zero Build Solo Duos Cash Cup</span>
      </a>
    </body></html>`;
  const result = parseMhtSchedule(makeMht(html));

  assert.equal(result.cardCount, 2);
  assert.equal(result.validCount, 0);
  assert.equal(result.invalidCount, 2);
  assert.deepEqual(result.events, []);
  assert.deepEqual(
    result.issues.map(({ id, title, errors }) => ({ id, title, errors })),
    [
      {
        id: "epic:UnknownCup:UnknownRound",
        title: "Battle Royale Team Cash Cup",
        errors: ["Spielformat fehlt oder ist nicht eindeutig angegeben."],
      },
      {
        id: "epic:ConflictCup:ConflictRound",
        title: "Zero Build Solo Duos Cash Cup",
        errors: ["Spielformat fehlt oder ist nicht eindeutig angegeben."],
      },
    ],
  );
});

test("wertet Squad-Belege nur aus offiziellen und widerspruchsfreien Eventkennungen", () => {
  const html = `
    <html><body>
      <h2>10. November 2026</h2>
      <a id="schedule-event-link-unofficial-squads"
        href="https://not-fortnite.com/competitive/events/S43_SquadsVictoryCup?round=UnofficialRound"
        aria-label="19:00–22:00 Uhr - Battle Royale Team Cash Cup">
        <span>Battle Royale Team Cash Cup</span>
      </a>
      <a id="schedule-event-link-conflicting-squads"
        href="https://www.fortnite.com/competitive/events/S43_SquadsVictoryCup?round=ConflictingRound"
        aria-label="19:00–22:00 Uhr - Battle Royale Solo Cash Cup">
        <span>Battle Royale Solo Cash Cup</span>
      </a>
    </body></html>`;
  const result = parseMhtSchedule(makeMht(html));

  assert.equal(result.validCount, 0);
  assert.deepEqual(
    result.issues.map(({ id, title, errors }) => ({ id, title, errors })),
    [
      {
        id: "epic:S43_SquadsVictoryCup:UnofficialRound",
        title: "Battle Royale Team Cash Cup",
        errors: ["Der Eventlink verweist nicht auf eine offizielle Fortnite-Domain."],
      },
      {
        id: "epic:S43_SquadsVictoryCup:ConflictingRound",
        title: "Battle Royale Solo Cash Cup",
        errors: ["Spielformat fehlt oder ist nicht eindeutig angegeben."],
      },
    ],
  );
});

test("prüft Spielformate an echten, anonymisierten MHT-Turnierkarten", async () => {
  const fixture = await readFile(
    new URL("./fixtures/real-schedule-format-sample.mht", import.meta.url),
  );
  const result = parseMhtSchedule(fixture);
  const { html } = extractMhtHtml(fixture);
  const cards = [...html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)]
    .map(([, attributes, fragment]) => {
      const getAttribute = (name) =>
        attributes.match(new RegExp(`\\b${name}="([^"]*)"`, "i"))?.[1] ?? "";
      return {
        id: getAttribute("id"),
        title: fragment.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim(),
        ariaLabel: getAttribute("aria-label"),
        href: getAttribute("href"),
      };
    })
    .filter((card) => card.id.startsWith("schedule-event-link-"));
  const expectedFormats = new Map([
    ["schedule-event-link-solo", "Solo"],
    ["schedule-event-link-duo", "Duos"],
    ["schedule-event-link-trio", "Trios"],
    ["schedule-event-link-reload-zero-build", "Duos"],
    ["schedule-event-link-team-official-squads", "Squads"],
    ["schedule-event-link-team-unconfirmed", null],
    ["schedule-event-link-format-unknown", null],
    ["schedule-event-link-fncs", "Solo"],
    ["schedule-event-link-community", "Duos"],
  ]);

  assert.equal(result.cardCount, expectedFormats.size);
  for (const card of cards) {
    const expected = expectedFormats.get(card.id);
    assert.equal(expectedFormats.has(card.id), true, `Unerwartete Karte ${card.id}`);
    const eventSlug = new URL(card.href).pathname.match(/\/events\/([^/]+)/)?.[1] ?? "";
    assert.equal(
      mapTeamFormat(`${card.title} ${card.ariaLabel}`, eventSlug),
      expected,
      `${card.id}: Kartenname, aria-label und Eventkennung`,
    );
  }

  const acceptedByTitle = new Map(result.events.map((event) => [event.title, event]));
  assert.equal(acceptedByTitle.get("Trio Cash Cup Battle Royale")?.team_format, "Trios");
  assert.equal(
    acceptedByTitle.get("Reload ZB Duos Cash Cup Zero Build")?.game_mode,
    "Zero Build",
  );
  assert.equal(
    acceptedByTitle.get("Reload ZB Duos Cash Cup Zero Build")?.game_ruleset,
    "Zero Build",
  );
  assert.equal(
    acceptedByTitle.get("Reload ZB Duos Cash Cup Zero Build")?.tournament_series,
    "Reload",
  );
  assert.equal(
    acceptedByTitle.get("Victory Cash Cup (Team) Battle Royale")?.team_format,
    "Squads",
  );
  assert.equal(
    acceptedByTitle.get("Reload Ranked Cup (Duo) Battle Royale")?.game_mode,
    "Reload",
  );
  assert.equal(
    acceptedByTitle.get("Reload Ranked Cup (Duo) Battle Royale")?.game_ruleset,
    "Battle Royale",
  );
  assert.equal(
    acceptedByTitle.get("Reload Ranked Cup (Duo) Battle Royale")?.tournament_series,
    "Reload",
  );
  assert.equal(acceptedByTitle.get("FNCS Solos Reload Heats")?.tournament_type, "FNCS");
  assert.equal(acceptedByTitle.get("OG Community Cup")?.tournament_type, "Community");
  assert.deepEqual(
    [...new Set(result.events.map((event) => event.tournament_type))].sort(),
    ["Cash Cup", "Community", "FNCS", "Ranked Cup"],
  );
  assert.equal(result.issues.length, 3);
  assert.deepEqual(
    result.issues.map(({ id, title, errors }) => ({ id, title, errors })),
    [
      {
        id: "epic:S43_SoloReloadTestCup:S43_SoloReloadTestCup_EU",
        title: "Solo Reload Test Cup",
        errors: ["Turnierart fehlt oder ist nicht eindeutig angegeben."],
      },
      {
        id: "epic:S43_VictoryCup:S43_VictoryCup_Event1_EU",
        title: "Victory Cash Cup (Team) Battle Royale",
        errors: ["Spielformat fehlt oder ist nicht eindeutig angegeben."],
      },
      {
        id: "epic:S43_OnePieceZoroCup:S43_OnePieceZoroCup_EU",
        title: "ONE PIECE: „ZORRO“-CUP Battle Royale",
        errors: ["Turnierart fehlt oder ist nicht eindeutig angegeben."],
      },
    ],
  );
  assert.equal(result.events.length, 6);
});

test("meldet unvollständige Karten, statt sie als importierbar auszugeben", () => {
  const html = `
    <html><body>
      <h2>10. November 2026</h2>
      <a id="schedule-event-link-bad" href="/competitive/events/Cup?round=Round"
        aria-label="Zeit folgt"><span>Solo Cup</span></a>
    </body></html>`;
  const result = parseMhtSchedule(makeMht(html));

  assert.equal(result.cardCount, 1);
  assert.equal(result.validCount, 0);
  assert.equal(result.invalidCount, 1);
  assert.match(result.issues[0].errors.join(" "), /Start- und Endzeit fehlt/);
});

test("überspringt einen nicht geschlossenen Eventlink und liest die folgende gültige Karte", () => {
  const html = `
    <html><body>
      <h2>10. November 2026</h2>
      <a id="schedule-event-link-unclosed" href="/invalid"
        aria-label="18:00–19:00 Uhr - Battle Royale Duos Cash Cup">
        <span>Battle Royale Duos Cash Cup mit fehlerhaftem Link</span>
      <a id="schedule-event-link-after-unclosed"
        href="/competitive/events/FollowingCup?round=FollowingRound"
        aria-label="19:00–20:00 Uhr - Battle Royale Solo Cash Cup">
        <span>Battle Royale Solo Cash Cup</span>
      </a>
    </body></html>`;
  const result = parseMhtSchedule(makeMht(html));

  assert.equal(result.cardCount, 2);
  assert.equal(result.validCount, 1);
  assert.equal(result.invalidCount, 1);
  assert.deepEqual(result.events.map(({ id }) => id), ["epic:FollowingCup:FollowingRound"]);
  assert.deepEqual(result.issues, [{
    anchorId: "schedule-event-link-unclosed",
    title: "Battle Royale Duos Cash Cup mit fehlerhaftem Link",
    errors: ["Der Turnierlink ist nicht geschlossen."],
  }]);
});

test("weist eine ungültige Region zurück", () => {
  const html = "<html><body>leer</body></html>";
  assert.throws(() => parseMhtSchedule(makeMht(html, { region: "INVALID" })), /Region/);
});

test("warnt erst, wenn der Snapshot strikt älter als 24 Stunden ist", () => {
  const now = Date.parse("2026-11-13T12:00:00.000Z");
  const snapshotAtDeadline = new Date(now - MAX_SNAPSHOT_AGE_MS).toISOString();
  const snapshotJustTooOld = new Date(now - MAX_SNAPSHOT_AGE_MS - 1).toISOString();

  assert.deepEqual(getSnapshotFreshness(snapshotAtDeadline, now), {
    snapshotAgeMs: MAX_SNAPSHOT_AGE_MS,
    isSnapshotStale: false,
  });
  assert.deepEqual(getSnapshotFreshness(snapshotJustTooOld, now), {
    snapshotAgeMs: MAX_SNAPSHOT_AGE_MS + 1,
    isSnapshotStale: true,
  });
});

test("meldet unbekannte und zukünftige Snapshot-Zeitpunkte ohne falsche Alterswarnung", () => {
  const now = Date.parse("2026-11-13T12:00:00.000Z");

  assert.deepEqual(getSnapshotFreshness(null, now), {
    snapshotAgeMs: null,
    isSnapshotStale: false,
  });
  assert.deepEqual(getSnapshotFreshness("not-a-date", now), {
    snapshotAgeMs: null,
    isSnapshotStale: false,
  });
  assert.deepEqual(getSnapshotFreshness("2026-11-13T12:00:01.000Z", now), {
    snapshotAgeMs: -1000,
    isSnapshotStale: false,
  });
});

test("gibt Snapshot-Alter und Warnstatus auch im Parser-Ergebnis zurück", () => {
  const result = parseMhtSchedule(
    makeMht(`
      <html><body>
        <h2>14. November 2026</h2>
        <a id="schedule-event-link-freshness" href="/competitive/events/FreshnessCup?round=FreshnessRound"
          aria-label="19:00–20:00 Uhr - Battle Royale Solo Cash Cup">
          <span>Battle Royale Solo Cash Cup</span>
        </a>
      </body></html>`, {
      date: "Thu, 12 Nov 2026 11:59:59 GMT",
    }),
    { now: Date.parse("2026-11-13T12:00:00.000Z") },
  );

  assert.equal(result.snapshotAgeMs, MAX_SNAPSHOT_AGE_MS + 1000);
  assert.equal(result.isSnapshotStale, true);
});
