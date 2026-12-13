import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import test from "node:test";
import { build } from "esbuild";
import { createClient } from "@supabase/supabase-js";
import {
  GetAdminImportHistoryResponse,
  ImportMhtScheduleResponse,
  PreviewMhtImportResponse,
} from "../../../../lib/api-zod/src/generated/api.ts";
import { parseMhtSchedule } from "../../scripts/dry-run-mht-import.mjs";
import {
  buildMhtEventUpsertRows,
  EventMetadataMigrationRequiredError,
  MHT_IMPORT_HISTORY_LIMIT,
  MhtImportDuplicateEventError,
  MhtImportTransactionError,
  commitMhtImport,
  getMhtEventChanges,
  listRecentMhtImports,
  recordMhtImportHistory,
  upsertMhtEvents,
} from "./supabase.ts";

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
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "cupcal-admin-import-api-test-"));
  const bundlePath = path.join(tempDir, "app.mjs");
  const previousRequire = globalThis.require;
  globalThis.require = createRequire(import.meta.url);
  try {
    await build({
      entryPoints: [fileURLToPath(new URL("../app.ts", import.meta.url))],
      bundle: true,
      format: "esm",
      platform: "node",
      outfile: bundlePath,
      logLevel: "silent",
      banner: {
        js: "import { createRequire as createBundleRequire } from 'node:module'; globalThis.require = createBundleRequire(import.meta.url);",
      },
    });
    const { default: app } = await import(pathToFileURL(bundlePath).href);
    return { app, tempDir };
  } catch (error) {
    await rm(tempDir, { recursive: true, force: true });
    throw error;
  } finally {
    if (previousRequire === undefined) delete globalThis.require;
    else globalThis.require = previousRequire;
  }
}

async function loadAdminImportApiApp({
  markAllEventsAsWarnings = false,
  scheduleParserError = null,
  historyQueryTimeoutMs = undefined,
} = {}) {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "cupcal-admin-import-counts-api-test-"));
  const bundlePath = path.join(tempDir, "app.mjs");
  const previousRequire = globalThis.require;
  globalThis.require = createRequire(import.meta.url);
  try {
    await build({
      stdin: {
        contents: `
          const logs = [];
          import express from "express";
          import { createAdminImportRouter } from "./routes/adminImport.ts";
          import { parseMhtSchedule } from "../scripts/dry-run-mht-import.mjs";

          const app = express();
          app.use(express.json());
          app.use((req, _res, next) => {
            req.log = {
              error(...args) { logs.push(args); },
              warn(...args) { logs.push(args); },
            };
            next();
          });
          app.use("/api", createAdminImportRouter({
            scheduleParser(sourceText) {
              if (${JSON.stringify(scheduleParserError)} !== null) {
                throw new Error(${JSON.stringify(scheduleParserError)});
              }
              const schedule = parseMhtSchedule(Buffer.from(sourceText, "utf8"), {
                timeZone: "Europe/Berlin",
              });
              if (${markAllEventsAsWarnings}) {
                for (const event of schedule.events) {
                  event.review_warnings = ["Zuordnung manuell prüfen"];
                }
                return schedule;
              }
              const warningEvent = schedule.events.find(
                (item) => item.id === "epic:WarningDuos:WarningRound",
              );
              if (warningEvent) warningEvent.review_warnings = ["Zuordnung manuell prüfen"];
              return schedule;
            },
            historyQueryTimeoutMs: ${historyQueryTimeoutMs},
          }));
          app.locals.testLogs = logs;
          export default app;
        `,
        resolveDir: path.dirname(fileURLToPath(new URL("../app.ts", import.meta.url))),
        sourcefile: "admin-import-counts-api-test.ts",
      },
      bundle: true,
      format: "esm",
      platform: "node",
      outfile: bundlePath,
      logLevel: "silent",
      banner: {
        js: "import { createRequire as createBundleRequire } from 'node:module'; globalThis.require = createBundleRequire(import.meta.url);",
      },
    });
    const { default: app } = await import(pathToFileURL(bundlePath).href);
    return { app, tempDir, logs: app.locals.testLogs };
  } catch (error) {
    await rm(tempDir, { recursive: true, force: true });
    throw error;
  } finally {
    if (previousRequire === undefined) delete globalThis.require;
    else globalThis.require = previousRequire;
  }
}

function event(overrides = {}) {
  return {
    id: "epic:cup:round-1",
    title: "Solo Cup",
    region: "EU",
    game_mode: "Battle Royale",
    game_ruleset: "Battle Royale",
    tournament_series: null,
    team_format: "Solo",
    tournament_type: "Cash Cup",
    category: "Turnier",
    start_time: "2026-11-12T18:00:00.000Z",
    end_time: "2026-11-12T20:00:00.000Z",
    description: "",
    poster_url: null,
    is_featured: false,
    review_warnings: [],
    ...overrides,
  };
}

test("lehnt negative erfolgreiche Importzähler im generierten API-Vertrag ab", () => {
  const validResult = {
    importedCount: 0,
    insertedCount: 0,
    updatedCount: 0,
    skippedWarningCount: 0,
    skippedPastCount: 0,
    skippedInvalidCount: 0,
    skippedCount: 0,
  };
  const countFields = Object.keys(validResult);

  assert.equal(ImportMhtScheduleResponse.safeParse(validResult).success, true);
  for (const field of countFields) {
    const result = ImportMhtScheduleResponse.safeParse({
      ...validResult,
      [field]: -1,
    });
    assert.equal(result.success, false, `${field} darf nicht negativ sein`);
  }
});

test("lehnt ungültige Admin-IDs und Zeitstempel im Verlaufsschema ab", () => {
  const validEntry = {
    id: 12,
    importedAt: "2026-11-15T12:00:00.000Z",
    adminUserId: "2d81b842-8d9c-4de3-8411-6787a91e68e9",
    adminEmail: "admin@cupcal.test",
    sourceHint: null,
    startDate: null,
    endDate: null,
    insertedCount: 2,
    updatedCount: 0,
    skippedCount: 0,
    skippedWarningCount: null,
    skippedPastCount: null,
    skippedInvalidCount: null,
    skippedCards: [],
  };

  assert.equal(GetAdminImportHistoryResponse.safeParse({ entries: [validEntry] }).success, true);
  assert.equal(
    GetAdminImportHistoryResponse.safeParse({
      entries: [{ ...validEntry, adminUserId: "not-a-uuid" }],
    }).success,
    false,
  );
  assert.equal(
    GetAdminImportHistoryResponse.safeParse({
      entries: [{ ...validEntry, importedAt: "not-a-timestamp" }],
    }).success,
    false,
  );
});

test("liefert die getrennten Felder zusätzlich zu den bisherigen API-Angaben", async () => {
  const originalEnv = new Map(
    ["NODE_ENV", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"]
      .map((key) => [key, process.env[key]]),
  );
  let useLegacySchema = false;
  const fakeSupabase = createServer((request, response) => {
    response.setHeader("Content-Type", "application/json");
    if (request.url?.startsWith("/rest/v1/fortnite_events")) {
      const url = new URL(request.url, "http://supabase.test");
      if (useLegacySchema && url.searchParams.get("select")?.includes("game_ruleset")) {
        response.statusCode = 400;
        response.end(JSON.stringify({
          code: "42703",
          message: "column fortnite_events.game_ruleset does not exist",
        }));
        return;
      }
      const row = {
        id: "epic:reload-zb:round",
        title: "Reload Zero Build Duos Cash Cup",
        description: "",
        region: "EU",
        game_mode: "Reload",
        game_ruleset: "Zero Build",
        tournament_series: "Reload",
        team_format: "Duos",
        tournament_type: "Cash Cup",
        start_time: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        end_time: new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString(),
        is_featured: false,
      };
      if (url.searchParams.get("select")?.includes("game_ruleset")) {
        response.end(JSON.stringify([row]));
      } else {
        const { game_ruleset: _ruleset, tournament_series: _series, ...legacyRow } = row;
        response.end(JSON.stringify([legacyRow]));
      }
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
    const loaded = await loadApiApp();
    tempDir = loaded.tempDir;
    apiServer = loaded.app.listen(0, "127.0.0.1");
    await new Promise((resolve, reject) => {
      apiServer.once("error", reject);
      apiServer.once("listening", resolve);
    });

    const response = await fetch(`http://127.0.0.1:${apiServer.address().port}/api/v1/events`);
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(result.data[0].gameMode, "Reload");
    assert.equal(result.data[0].gameRuleset, "Zero Build");
    assert.equal(result.data[0].tournamentSeries, "Reload");

    useLegacySchema = true;
    const legacyResponse = await fetch(
      `http://127.0.0.1:${apiServer.address().port}/api/v1/events`,
    );
    const legacyResult = await legacyResponse.json();
    assert.equal(legacyResponse.status, 200);
    assert.equal(legacyResult.data[0].gameMode, "Reload");
    assert.equal(legacyResult.data[0].gameRuleset, null);
    assert.equal(legacyResult.data[0].tournamentSeries, null);
  } finally {
    if (apiServer?.listening) await closeServer(apiServer);
    if (fakeSupabase.listening) await closeServer(fakeSupabase);
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
    for (const [key, value] of originalEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("importiert vergangene ICS-Termine nur im ausdrücklich gewählten Archivzeitraum", async () => {
  const originalEnv = new Map(
    ["NODE_ENV", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "CUPCAL_IMPORT_ADMIN_EMAILS"]
      .map((key) => [key, process.env[key]]),
  );
  const icsFile = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "X-WR-CALNAME:CupCal Archivtest",
    "BEGIN:VEVENT",
    "UID:archive-cup@example.invalid",
    "DTSTART:20261112T180000Z",
    "DTEND:20261112T200000Z",
    "SUMMARY:[EU] FNCS Solo Qualifier",
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ].join("\r\n");
  let committedPayload = null;
  const fakeSupabase = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString("utf8");
    response.setHeader("Content-Type", "application/json");

    if (request.url === "/auth/v1/user") {
      if (request.headers.authorization !== "Bearer valid-archive-import-token") {
        response.statusCode = 401;
        response.end(JSON.stringify({ message: "Invalid test session" }));
        return;
      }
      response.end(JSON.stringify({
        id: "archive-test-admin",
        email: "admin@cupcal.test",
      }));
      return;
    }
    if (request.url?.startsWith("/rest/v1/fortnite_events") && request.method === "GET") {
      response.end("[]");
      return;
    }
    if (request.url === "/rest/v1/rpc/commit_mht_import" && request.method === "POST") {
      committedPayload = JSON.parse(body);
      response.end(JSON.stringify({ inserted_count: 1, updated_count: 0 }));
      return;
    }

    response.statusCode = 404;
    response.end(JSON.stringify({ message: "Unexpected test request" }));
  });
  let apiServer;
  let tempDir;

  try {
    const fakeSupabaseUrl = await listen(fakeSupabase);
    process.env["NODE_ENV"] = "production";
    process.env["SUPABASE_URL"] = fakeSupabaseUrl;
    process.env["SUPABASE_SERVICE_ROLE_KEY"] = "test-service-role-key";
    process.env["CUPCAL_IMPORT_ADMIN_EMAILS"] = "admin@cupcal.test";

    const loaded = await loadAdminImportApiApp();
    tempDir = loaded.tempDir;
    apiServer = loaded.app.listen(0, "127.0.0.1");
    await new Promise((resolve, reject) => {
      apiServer.once("error", reject);
      apiServer.once("listening", resolve);
    });

    const baseUrl = `http://127.0.0.1:${apiServer.address().port}/api/v1/admin/events/import`;
    const selectedRange = "startDate=2026-11-12&endDate=2026-11-12&region=EU";
    const previewResponse = await fetch(`${baseUrl}/preview?${selectedRange}`, {
      method: "POST",
      headers: {
        Authorization: "Bearer valid-archive-import-token",
        "Content-Type": "text/plain; charset=utf-8",
      },
      body: icsFile,
    });
    const preview = await previewResponse.json();
    assert.equal(previewResponse.status, 200, JSON.stringify(preview));
    assert.equal(preview.upcomingCount, 0);
    assert.equal(preview.importableCount, 1);
    assert.equal(preview.warningCount, 0);
    assert.equal(preview.skippedPastCount, undefined);
    assert.equal(preview.events[0].title, "[EU] FNCS Solo Qualifier");

    const importResponse = await fetch(`${baseUrl}?${selectedRange}`, {
      method: "POST",
      headers: {
        Authorization: "Bearer valid-archive-import-token",
        "Content-Type": "text/plain; charset=utf-8",
        "Idempotency-Key": "archive-import-attempt",
      },
      body: icsFile,
    });
    const result = await importResponse.json();
    assert.equal(importResponse.status, 200, JSON.stringify(result));
    assert.equal(result.importedCount, 1);
    assert.equal(result.skippedPastCount, 0);
    assert.equal(committedPayload.p_events.length, 1);
    assert.equal(committedPayload.p_events[0].start_time, "2026-11-12T18:00:00.000Z");
  } finally {
    if (apiServer?.listening) await closeServer(apiServer);
    if (fakeSupabase.listening) await closeServer(fakeSupabase);
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
    for (const [key, value] of originalEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("liefert standardmäßig nur noch laufende und zukünftige Termine", async () => {
  const originalEnv = new Map(
    ["NODE_ENV", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"]
      .map((key) => [key, process.env[key]]),
  );
  const now = Date.now();
  const rows = [
    {
      id: "expired-event",
      title: "Abgelaufenes Turnier",
      description: "",
      region: "EU",
      game_mode: "Battle Royale",
      team_format: "Solo",
      tournament_type: "Cash Cup",
      start_time: new Date(now - 4 * 60 * 60 * 1000).toISOString(),
      end_time: new Date(now - 2 * 60 * 60 * 1000).toISOString(),
      is_featured: false,
    },
    {
      id: "available-event",
      title: "Verfügbares Turnier",
      description: "",
      region: "EU",
      game_mode: "Battle Royale",
      team_format: "Duos",
      tournament_type: "Cash Cup",
      start_time: new Date(now + 60 * 60 * 1000).toISOString(),
      end_time: new Date(now + 3 * 60 * 60 * 1000).toISOString(),
      is_featured: false,
    },
  ];
  let requestedEndTimeFilter = null;
  const fakeSupabase = createServer((request, response) => {
    response.setHeader("Content-Type", "application/json");
    const url = new URL(request.url, "http://supabase.test");
    if (url.pathname === "/rest/v1/fortnite_events") {
      requestedEndTimeFilter = url.searchParams.get("end_time");
      const [operator, cutoff] = requestedEndTimeFilter?.split(".", 2) ?? [];
      response.end(JSON.stringify(rows.filter((row) =>
        operator === "gt"
          ? Date.parse(row.end_time) > Date.parse(cutoff)
          : Date.parse(row.end_time) >= Date.parse(cutoff),
      )));
      return;
    }
    response.statusCode = 404;
    response.end(JSON.stringify({ message: "Unexpected test request" }));
  });
  let apiServer;
  let tempDir;

  try {
    const fakeSupabaseUrl = await listen(fakeSupabase);
    process.env["NODE_ENV"] = "production";
    process.env["SUPABASE_URL"] = fakeSupabaseUrl;
    process.env["SUPABASE_SERVICE_ROLE_KEY"] = "test-service-role-key";
    const loaded = await loadApiApp();
    tempDir = loaded.tempDir;
    apiServer = loaded.app.listen(0, "127.0.0.1");
    await new Promise((resolve, reject) => {
      apiServer.once("error", reject);
      apiServer.once("listening", resolve);
    });

    const response = await fetch(`http://127.0.0.1:${apiServer.address().port}/api/v1/events`);
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.match(requestedEndTimeFilter ?? "", /^gt\./);
    assert.deepEqual(result.data.map((event) => event.id), ["available-event"]);
  } finally {
    if (apiServer?.listening) await closeServer(apiServer);
    if (fakeSupabase.listening) await closeServer(fakeSupabase);
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
    for (const [key, value] of originalEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("liefert importierte Fixture-Termine über den passenden Turniertyp-Filter", async () => {
  const originalEnv = new Map(
    ["NODE_ENV", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "CUPCAL_IMPORT_ADMIN_EMAILS"]
      .map((key) => [key, process.env[key]]),
  );
  const fixturePath = new URL("../../scripts/fixtures/real-schedule-format-sample.mht", import.meta.url);
  const sourceText = (await readFile(fixturePath, "utf8"))
    .replace("19. Januar 2025", "16. November 2026");
  const storedRows = [];
  const requestedTypes = [];
  const fakeSupabase = createServer(async (request, response) => {
    response.setHeader("Content-Type", "application/json");
    if (request.url === "/auth/v1/user") {
      if (request.headers.authorization !== "Bearer valid-admin-import-token") {
        response.statusCode = 401;
        response.end(JSON.stringify({ message: "Invalid test session" }));
        return;
      }
      response.end(JSON.stringify({
        id: "tournament-filter-test-user",
        email: "admin@cupcal.test",
      }));
      return;
    }
    if (request.url?.startsWith("/rest/v1/rpc/commit_mht_import") && request.method === "POST") {
      let body = "";
      for await (const chunk of request) body += chunk;
      const { p_events: importedEvents } = JSON.parse(body);
      storedRows.push(...importedEvents);
      response.end(JSON.stringify({
        inserted_count: importedEvents.length,
        updated_count: 0,
      }));
      return;
    }
    if (request.url?.startsWith("/rest/v1/fortnite_events")) {
      const url = new URL(request.url, "http://supabase.test");
      const tournamentTypeFilter = url.searchParams.get("tournament_type");
      const regionFilter = url.searchParams.get("region")?.replace(/^eq\./, "");
      if (tournamentTypeFilter) {
        const requestedType = tournamentTypeFilter.replace(/^eq\./, "");
        requestedTypes.push(requestedType);
      }
      const parseTimeFilter = (filter) => {
        if (!filter) return null;
        const separator = filter.indexOf(".");
        if (separator < 0) return null;
        return {
          operator: filter.slice(0, separator),
          timestamp: Date.parse(filter.slice(separator + 1)),
        };
      };
      const endTimeFilter = parseTimeFilter(url.searchParams.get("end_time"));
      const startTimeFilter = parseTimeFilter(url.searchParams.get("start_time"));
      const matchingRows = storedRows.filter((row) => {
        if (tournamentTypeFilter && row.tournament_type !== tournamentTypeFilter.replace(/^eq\./, "")) {
          return false;
        }
        if (regionFilter && row.region !== regionFilter) return false;
        if (endTimeFilter) {
          const eventEndTime = Date.parse(row.end_time);
          if (endTimeFilter.operator === "gte" && eventEndTime < endTimeFilter.timestamp) return false;
          if (endTimeFilter.operator === "gt" && eventEndTime <= endTimeFilter.timestamp) return false;
        }
        if (startTimeFilter?.operator === "lte" && Date.parse(row.start_time) > startTimeFilter.timestamp) {
          return false;
        }
        return true;
      });
      response.end(JSON.stringify(matchingRows));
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

    const loaded = await loadApiApp();
    tempDir = loaded.tempDir;
    apiServer = loaded.app.listen(0, "127.0.0.1");
    await new Promise((resolve, reject) => {
      apiServer.once("error", reject);
      apiServer.once("listening", resolve);
    });
    const apiUrl = `http://127.0.0.1:${apiServer.address().port}/api`;

    const missingKeyResponse = await fetch(
      `${apiUrl}/v1/admin/events/import?confirmStaleSnapshot=true`,
      {
        method: "POST",
        headers: {
          Authorization: "Bearer valid-admin-import-token",
          "Content-Type": "text/plain; charset=utf-8",
        },
        body: sourceText,
      },
    );
    assert.equal(missingKeyResponse.status, 400);
    assert.deepEqual(await missingKeyResponse.json(), {
      error: "Der Importversuch-Schlüssel fehlt oder ist ungültig.",
    });
    assert.equal(storedRows.length, 0, "Ohne Versuchsschlüssel wird kein Import ausgeführt.");

    const importResponse = await fetch(
      `${apiUrl}/v1/admin/events/import?confirmStaleSnapshot=true`,
      {
        method: "POST",
        headers: {
          Authorization: "Bearer valid-admin-import-token",
          "Content-Type": "text/plain; charset=utf-8",
          "Idempotency-Key": "missing-migration-retry",
        },
        body: sourceText,
      },
    );
    const importResult = await importResponse.json();
    assert.equal(importResponse.status, 200, JSON.stringify(importResult));
    assert.equal(importResult.importedCount, storedRows.length);

    const expectedTypes = ["FNCS", "Cash Cup", "Ranked Cup", "Community"];
    assert.deepEqual(
      [...new Set(storedRows.map((row) => row.tournament_type))].sort(),
      [...expectedTypes].sort(),
    );
    assert.ok(
      storedRows.some((row) => row.id === "epic:S33_OGCommunityCup:S33_OGCommunityCup_EU"),
      "Der anonymisierte Community-Termin aus dem geparsten Fixture wurde gespeichert.",
    );

    for (const tournamentType of expectedTypes) {
      const response = await fetch(
        `${apiUrl}/v1/events?tournament_type=${encodeURIComponent(tournamentType)}&from=1900-01-01T00%3A00%3A00.000Z&to=2100-01-01T00%3A00%3A00.000Z`,
      );
      const result = await response.json();
      const expectedRows = storedRows.filter((row) => row.tournament_type === tournamentType);
      assert.equal(response.status, 200, JSON.stringify(result));
      assert.ok(expectedRows.length > 0, `Das Fixture enthält gespeicherte Termine vom Typ ${tournamentType}.`);
      assert.deepEqual(
        result.data.map((row) => row.tournamentType),
        expectedRows.map((row) => row.tournament_type),
        `Der Filter ${tournamentType} liefert nur passende importierte Termine.`,
      );
      assert.deepEqual(
        result.data.map((row) => row.id).sort(),
        expectedRows.map((row) => row.id).sort(),
      );
    }
    assert.deepEqual(requestedTypes, expectedTypes);

    const selectedEvent = storedRows.find((row) => row.tournament_type && row.region && row.start_time);
    assert.ok(selectedEvent, "Das Fixture enthält einen Termin mit Turnierart, Region und Startzeit.");
    const combinedTime = new Date(selectedEvent.start_time).toISOString();
    const combinedQuery = new URLSearchParams({
      tournament_type: selectedEvent.tournament_type,
      region: selectedEvent.region,
      from: combinedTime,
      to: combinedTime,
    });
    const combinedResponse = await fetch(`${apiUrl}/v1/events?${combinedQuery}`);
    const combinedResult = await combinedResponse.json();
    const expectedCombinedRows = storedRows.filter((row) => (
      row.tournament_type === selectedEvent.tournament_type
      && row.region === selectedEvent.region
      && Date.parse(row.end_time) >= Date.parse(combinedTime)
      && Date.parse(row.start_time) <= Date.parse(combinedTime)
    ));
    assert.equal(combinedResponse.status, 200, JSON.stringify(combinedResult));
    assert.ok(expectedCombinedRows.length > 0, "Der kombinierte Filter enthält mindestens den ausgewählten Termin.");
    assert.deepEqual(
      combinedResult.data.map((row) => row.id).sort(),
      expectedCombinedRows.map((row) => row.id).sort(),
      "Alle zurückgegebenen Termine erfüllen Turnierart, Region und beide Zeitgrenzen.",
    );
    assert.equal(requestedTypes.at(-1), selectedEvent.tournament_type);

    const allTypesResponse = await fetch(
      `${apiUrl}/v1/events?tournament_type=ALL&from=1900-01-01T00%3A00%3A00.000Z&to=2100-01-01T00%3A00%3A00.000Z`,
    );
    const allTypesResult = await allTypesResponse.json();
    assert.equal(allTypesResponse.status, 200, JSON.stringify(allTypesResult));
    assert.deepEqual(
      allTypesResult.data.map((row) => row.id).sort(),
      storedRows.map((row) => row.id).sort(),
      "Der gültige Filter ALL lässt weiterhin alle importierten Termine durch.",
    );

    const requestedTypesBeforeInvalid = [...requestedTypes];
    for (const invalidType of ["CashCup", "Unbekannter Cup"]) {
      const response = await fetch(
        `${apiUrl}/v1/events?tournament_type=${encodeURIComponent(invalidType)}`,
      );
      const result = await response.json();
      assert.equal(response.status, 400, JSON.stringify(result));
      assert.equal(
        result.error,
        "Ungültige Turnierart. Erlaubt sind FNCS, Cash Cup, Ranked Cup, Community oder ALL (alle Turnierarten).",
      );
    }
    assert.deepEqual(
      requestedTypes,
      requestedTypesBeforeInvalid,
      "Ungültige Turnierarten werden zurückgewiesen, bevor Supabase abgefragt wird.",
    );
  } finally {
    if (apiServer?.listening) await closeServer(apiServer);
    if (fakeSupabase.listening) await closeServer(fakeSupabase);
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
    for (const [key, value] of originalEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("meldet fehlende Importspalten am Admin-Endpunkt und speichert keine Teildaten", async () => {
  const originalEnv = new Map(
    ["NODE_ENV", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "CUPCAL_IMPORT_ADMIN_EMAILS"]
      .map((key) => [key, process.env[key]]),
  );
  const fixturePath = new URL("../../scripts/fixtures/real-schedule-format-sample.mht", import.meta.url);
  const sourceText = (await readFile(fixturePath, "utf8"))
    .replace("19. Januar 2025", "16. November 2026");
  const storedEvents = [];
  const storedHistory = [];
  let commitPayload;
  let migrationApplied = false;
  let commitCalls = 0;
  let directEventWriteCalls = 0;
  let historyWriteCalls = 0;
  const fakeSupabase = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString("utf8");
    response.setHeader("Content-Type", "application/json");

    if (request.url === "/auth/v1/user") {
      if (request.headers.authorization !== "Bearer missing-import-migration-token") {
        response.statusCode = 401;
        response.end(JSON.stringify({ message: "Invalid test session" }));
        return;
      }
      response.end(JSON.stringify({
        id: "missing-import-migration-test-user",
        email: "admin@cupcal.test",
      }));
      return;
    }

    if (request.url?.startsWith("/rest/v1/fortnite_events")) {
      if (request.method === "GET") {
        response.end(JSON.stringify(storedEvents));
        return;
      }
      directEventWriteCalls += 1;
      storedEvents.push(...JSON.parse(body));
      response.statusCode = 201;
      response.end(JSON.stringify(storedEvents));
      return;
    }

    if (request.url === "/rest/v1/rpc/commit_mht_import" && request.method === "POST") {
      commitCalls += 1;
      commitPayload = JSON.parse(body);
      if (!migrationApplied) {
        response.statusCode = 400;
        response.end(JSON.stringify({
          code: "42703",
          details: null,
          hint: null,
          message: "column fortnite_events.tournament_series does not exist",
        }));
        return;
      }

      const insertedCount = commitPayload.p_events.length;
      storedEvents.push(...commitPayload.p_events);
      storedHistory.push({
        ...commitPayload.p_history,
        inserted_count: insertedCount,
        updated_count: 0,
      });
      response.end(JSON.stringify({
        inserted_count: insertedCount,
        updated_count: 0,
      }));
      return;
    }

    if (request.url?.startsWith("/rest/v1/admin_import_history") && request.method === "POST") {
      historyWriteCalls += 1;
      storedHistory.push(JSON.parse(body));
      response.statusCode = 201;
      response.end("");
      return;
    }

    response.statusCode = 404;
    response.end(JSON.stringify({ message: "Unexpected test request" }));
  });
  let apiServer;
  let tempDir;

  try {
    const fakeSupabaseUrl = await listen(fakeSupabase);
    process.env["NODE_ENV"] = "production";
    process.env["SUPABASE_URL"] = fakeSupabaseUrl;
    process.env["SUPABASE_SERVICE_ROLE_KEY"] = "test-service-role-key";
    process.env["CUPCAL_IMPORT_ADMIN_EMAILS"] = "admin@cupcal.test";

    const loaded = await loadApiApp();
    tempDir = loaded.tempDir;
    apiServer = loaded.app.listen(0, "127.0.0.1");
    await new Promise((resolve, reject) => {
      apiServer.once("error", reject);
      apiServer.once("listening", resolve);
    });

    const importUrl =
      `http://127.0.0.1:${apiServer.address().port}/api/v1/admin/events/import?confirmStaleSnapshot=true`;
    const importRequest = {
      method: "POST",
      headers: {
        Authorization: "Bearer missing-import-migration-token",
        "Content-Type": "text/plain; charset=utf-8",
        "Idempotency-Key": "migration-retry-attempt",
      },
      body: sourceText,
    };
    const response = await fetch(importUrl, importRequest);
    const result = await response.json();

    assert.equal(response.status, 503);
    assert.deepEqual(result, {
      error: "Die Datenbank ist noch nicht für Turnierserie und Regelwerk migriert. Wende die neue Supabase-Migration an und wiederhole den Import.",
    });
    assert.ok(commitPayload?.p_events.length > 0, "Der Test hat den transaktionalen Import mit Terminen erreicht.");
    assert.equal(commitPayload.p_events[0].tournament_series, "Reload");
    assert.equal(result.importedCount, undefined, "Die Antwort meldet keinen erfolgreichen Import.");
    assert.equal(directEventWriteCalls, 0, "Es gab keinen einzelnen Schreibversuch für Termine.");
    assert.equal(historyWriteCalls, 0, "Es gab keinen einzelnen Schreibversuch für den Importverlauf.");
    assert.deepEqual(storedEvents, [], "Es wurden keine Termine teilweise gespeichert.");
    assert.deepEqual(storedHistory, [], "Es wurde kein Importverlauf teilweise gespeichert.");

    migrationApplied = true;
    const retryResponse = await fetch(importUrl, importRequest);
    const retryResult = await retryResponse.json();

    assert.equal(retryResponse.status, 200, JSON.stringify(retryResult));
    assert.equal(retryResult.importedCount, commitPayload.p_events.length);
    assert.equal(retryResult.insertedCount, commitPayload.p_events.length);
    assert.equal(retryResult.updatedCount, 0);
    assert.equal(commitCalls, 2, "Der fehlgeschlagene Versuch und der erneute Import verwenden denselben Commit-Aufruf.");
    assert.equal(storedEvents.length, commitPayload.p_events.length, "Die Termine wurden genau einmal gespeichert.");
    assert.deepEqual(
      [...new Set(storedEvents.map((storedEvent) => storedEvent.id))].sort(),
      storedEvents.map((storedEvent) => storedEvent.id).sort(),
      "Jeder importierte Termin ist nur einmal vorhanden.",
    );
    assert.equal(storedHistory.length, 1, "Der erfolgreiche Wiederholungsversuch speichert genau einen Verlaufseintrag.");
    assert.equal(storedHistory[0].inserted_count, commitPayload.p_events.length);
    assert.equal(storedHistory[0].updated_count, 0);
    assert.equal(directEventWriteCalls, 0, "Der erneute Import verwendet weiterhin keine einzelnen Schreibvorgänge.");
    assert.equal(historyWriteCalls, 0, "Der Verlauf wird nicht separat oder doppelt geschrieben.");
  } finally {
    if (apiServer?.listening) await closeServer(apiServer);
    if (fakeSupabase.listening) await closeServer(fakeSupabase);
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
    for (const [key, value] of originalEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("meldet bei neuen und unveränderten Terminen keine geänderten Details", () => {
  const imported = event();

  assert.deepEqual(getMhtEventChanges(imported, null), {
    previousTitle: null,
    previousGameMode: null,
    previousGameRuleset: null,
    previousTournamentSeries: null,
    previousTeamFormat: null,
    previousTournamentType: null,
    previousCategory: null,
    previousStartTime: null,
    previousEndTime: null,
  });
  assert.deepEqual(getMhtEventChanges(imported, {
    title: imported.title,
    game_mode: imported.game_mode,
    game_ruleset: imported.game_ruleset,
    tournament_series: imported.tournament_series,
    team_format: imported.team_format,
    tournament_type: imported.tournament_type,
    category: imported.category,
    start_time: "2026-11-12T19:00:00+01:00",
    end_time: "2026-11-12T21:00:00+01:00",
  }), {
    previousTitle: null,
    previousGameMode: null,
    previousGameRuleset: null,
    previousTournamentSeries: null,
    previousTeamFormat: null,
    previousTournamentType: null,
    previousCategory: null,
    previousStartTime: null,
    previousEndTime: null,
  });
});

test("liefert nur die bisherigen Werte geänderter Turnierdetails", () => {
  const imported = event();
  assert.deepEqual(getMhtEventChanges(imported, {
    title: "Alter Titel",
    game_mode: "Reload",
    game_ruleset: null,
    tournament_series: "Reload",
    team_format: "Duos",
    tournament_type: "FNCS",
    category: "Liga",
    start_time: "2026-11-12T18:00:00.000Z",
    end_time: "2026-11-12T20:00:00.000Z",
  }), {
    previousTitle: "Alter Titel",
    previousGameMode: "Reload",
    previousGameRuleset: "Nicht angegeben",
    previousTournamentSeries: "Reload",
    previousTeamFormat: "Duos",
    previousTournamentType: "FNCS",
    previousCategory: "Liga",
    previousStartTime: null,
    previousEndTime: null,
  });
});

test("zeigt Turnierartkorrekturen vorab und speichert nur den geprüften Feldwechsel", async () => {
  const originalEnv = new Map(
    ["NODE_ENV", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "CUPCAL_IMPORT_ADMIN_EMAILS"]
      .map((key) => [key, process.env[key]]),
  );
  const storedEvent = {
    id: "epic:correction-test:round-1",
    title: "Community Solo Cup",
    description: "Terminbeschreibung bleibt erhalten",
    region: "EU",
    game_mode: "Community",
    team_format: "Solo",
    tournament_type: "FNCS",
    category: "Turnier",
    start_time: "2026-12-01T18:00:00.000Z",
    end_time: "2026-12-01T20:00:00.000Z",
    updated_at: "2026-11-15T12:00:00.000Z",
  };
  const originalFields = { ...storedEvent };
  const updates = [];
  const correctionHistory = [];
  let failCorrectionLog = false;
  const fakeSupabase = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString("utf8");
    response.setHeader("Content-Type", "application/json");

    if (request.url === "/auth/v1/user") {
      const token = request.headers.authorization;
      if (
        token !== "Bearer valid-type-correction-token"
        && token !== "Bearer valid-ordinary-type-correction-token"
      ) {
        response.statusCode = 401;
        response.end(JSON.stringify({ message: "Invalid test session" }));
        return;
      }
      const isAdmin = token === "Bearer valid-type-correction-token";
      response.end(JSON.stringify({
        id: isAdmin ? "admin-type-correction-user" : "ordinary-type-correction-user",
        email: isAdmin ? "admin@cupcal.test" : "user@cupcal.test",
      }));
      return;
    }

    if (request.url === "/rest/v1/rpc/correct_event_tournament_type" && request.method === "POST") {
      const input = JSON.parse(body);
      updates.push({ update: { tournament_type: input.p_tournament_type }, filters: input });
      if (failCorrectionLog) {
        response.statusCode = 400;
        response.end(JSON.stringify({
          code: "P0001",
          details: null,
          hint: null,
          message: "Audit table unavailable",
        }));
        return;
      }
      if (
        input.p_event_id === storedEvent.id
        && input.p_expected_tournament_type === storedEvent.tournament_type
      ) {
        const previousTournamentType = storedEvent.tournament_type;
        Object.assign(storedEvent, { tournament_type: input.p_tournament_type });
        correctionHistory.unshift({
          id: correctionHistory.length + 1,
          event_id: storedEvent.id,
          event_title: storedEvent.title,
          previous_tournament_type: previousTournamentType,
          tournament_type: input.p_tournament_type,
          admin_user_id: input.p_admin_user_id,
          admin_email: input.p_admin_email,
          corrected_at: "2026-11-16T12:00:00.000Z",
        });
        response.end(JSON.stringify([{ history_id: correctionHistory[0].id, corrected_at: correctionHistory[0].corrected_at }]));
      } else {
        response.end("[]");
      }
      return;
    }

    if (request.url?.startsWith("/rest/v1/admin_tournament_type_correction_history")) {
      response.end(JSON.stringify(correctionHistory));
      return;
    }

    if (request.url?.startsWith("/rest/v1/fortnite_events")) {
      const url = new URL(request.url, "http://supabase.test");
      if (request.method === "GET") {
        const requestedId = url.searchParams.get("id");
        const titleFilter = url.searchParams.get("title");
        const titlePattern = titleFilter?.replace(/^ilike\./i, "");
        const titleSearch = titlePattern
          ?.replace(/^%|%$/g, "")
          .replace(/\\([\\%_])/g, "$1");
        const matchesId = requestedId === `eq.${storedEvent.id}`;
        const matchesTitle = Boolean(
          titleSearch
          && storedEvent.title.toLowerCase().includes(titleSearch.toLowerCase()),
        );
        response.end(JSON.stringify(
          matchesId || matchesTitle
            ? [{
                id: storedEvent.id,
                title: storedEvent.title,
                region: storedEvent.region,
                start_time: storedEvent.start_time,
                tournament_type: storedEvent.tournament_type,
              }]
            : [],
        ));
        return;
      }
    }

    response.statusCode = 404;
    response.end(JSON.stringify({ message: "Unexpected test request" }));
  });
  let apiServer;
  let tempDir;

  try {
    const fakeSupabaseUrl = await listen(fakeSupabase);
    process.env["NODE_ENV"] = "production";
    process.env["SUPABASE_URL"] = fakeSupabaseUrl;
    process.env["SUPABASE_SERVICE_ROLE_KEY"] = "test-service-role-key";
    process.env["CUPCAL_IMPORT_ADMIN_EMAILS"] = "admin@cupcal.test";

    const loaded = await loadAdminImportApiApp();
    tempDir = loaded.tempDir;
    apiServer = loaded.app.listen(0, "127.0.0.1");
    await new Promise((resolve, reject) => {
      apiServer.once("error", reject);
      apiServer.once("listening", resolve);
    });

    const baseUrl = `http://127.0.0.1:${apiServer.address().port}/api/v1/admin/events/tournament-type`;
    const headers = {
      Authorization: "Bearer valid-type-correction-token",
      "Content-Type": "application/json",
    };
    const searchUrl = `${baseUrl}/search`;
    const titleSearchResponse = await fetch(`${searchUrl}?q=Community`, { headers });
    assert.equal(titleSearchResponse.status, 200);
    assert.equal(titleSearchResponse.headers.get("cache-control"), "no-store");
    assert.deepEqual(await titleSearchResponse.json(), {
      events: [{
        id: storedEvent.id,
        title: storedEvent.title,
        region: storedEvent.region,
        startTime: storedEvent.start_time,
        tournamentType: "FNCS",
      }],
    });

    const idSearchResponse = await fetch(`${searchUrl}?q=${encodeURIComponent(storedEvent.id)}`, { headers });
    assert.equal(idSearchResponse.status, 200);
    assert.deepEqual(await idSearchResponse.json(), {
      events: [{
        id: storedEvent.id,
        title: storedEvent.title,
        region: storedEvent.region,
        startTime: storedEvent.start_time,
        tournamentType: "FNCS",
      }],
    });

    const shortSearchResponse = await fetch(`${searchUrl}?q=a`, { headers });
    assert.equal(shortSearchResponse.status, 400);

    const unauthorizedSearchResponse = await fetch(`${searchUrl}?q=Community`, {
      headers: { Authorization: "Bearer valid-ordinary-type-correction-token" },
    });
    assert.equal(unauthorizedSearchResponse.status, 403);

    const previewResponse = await fetch(`${baseUrl}/preview`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        eventId: storedEvent.id,
        tournamentType: "Community",
      }),
    });
    const preview = await previewResponse.json();
    assert.equal(previewResponse.status, 200, JSON.stringify(preview));
    assert.deepEqual(preview, {
      eventId: storedEvent.id,
      title: "Community Solo Cup",
      previousTournamentType: "FNCS",
      tournamentType: "Community",
    });
    assert.deepEqual(storedEvent, originalFields, "Die Vorschau ändert keine gespeicherten Felder.");

    const invalidPreviewResponse = await fetch(`${baseUrl}/preview`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        eventId: storedEvent.id,
        tournamentType: "Unsupported Cup",
      }),
    });
    assert.equal(invalidPreviewResponse.status, 400);

    const saveResponse = await fetch(baseUrl, {
      method: "PATCH",
      headers,
      body: JSON.stringify({
        eventId: preview.eventId,
        expectedTournamentType: preview.previousTournamentType,
        tournamentType: preview.tournamentType,
      }),
    });
    assert.equal(saveResponse.status, 200, JSON.stringify(await saveResponse.clone().json()));
    assert.deepEqual(await saveResponse.json(), {
      eventId: storedEvent.id,
      previousTournamentType: "FNCS",
      tournamentType: "Community",
    });
    assert.deepEqual(updates[0]?.update, { tournament_type: "Community" });
    assert.equal(updates[0]?.filters.p_admin_user_id, "admin-type-correction-user");
    assert.equal(updates[0]?.filters.p_admin_email, "admin@cupcal.test");
    assert.deepEqual(correctionHistory[0], {
      id: 1,
      event_id: storedEvent.id,
      event_title: "Community Solo Cup",
      previous_tournament_type: "FNCS",
      tournament_type: "Community",
      admin_user_id: "admin-type-correction-user",
      admin_email: "admin@cupcal.test",
      corrected_at: "2026-11-16T12:00:00.000Z",
    });
    assert.deepEqual(storedEvent, {
      ...originalFields,
      tournament_type: "Community",
    }, "Titel, Beschreibung, Zeit, Spielmodus und weitere Terminangaben bleiben unverändert.");

    const staleSaveResponse = await fetch(baseUrl, {
      method: "PATCH",
      headers,
      body: JSON.stringify({
        eventId: storedEvent.id,
        expectedTournamentType: "FNCS",
        tournamentType: "Cash Cup",
      }),
    });
    assert.equal(staleSaveResponse.status, 409);
    assert.deepEqual(await staleSaveResponse.json(), {
      error: "Der Termin wurde inzwischen geändert oder gelöscht. Bitte lade die Vorschau erneut.",
    });
    assert.equal(updates.length, 2);
    assert.equal(correctionHistory.length, 1);
    assert.deepEqual(storedEvent, {
      ...originalFields,
      tournament_type: "Community",
    }, "Ein veralteter Vorschauwert überschreibt keine spätere Änderung.");

    const historyUrl = `${baseUrl}/history`;
    const unauthorizedHistoryResponse = await fetch(historyUrl, {
      headers: { Authorization: "Bearer valid-ordinary-type-correction-token" },
    });
    assert.equal(unauthorizedHistoryResponse.status, 403);

    const historyResponse = await fetch(historyUrl, { headers });
    assert.equal(historyResponse.status, 200);
    assert.equal(historyResponse.headers.get("cache-control"), "no-store");
    assert.deepEqual(await historyResponse.json(), {
      entries: [{
        id: 1,
        eventId: storedEvent.id,
        eventTitle: "Community Solo Cup",
        previousTournamentType: "FNCS",
        tournamentType: "Community",
        adminUserId: "admin-type-correction-user",
        adminEmail: "admin@cupcal.test",
        correctedAt: "2026-11-16T12:00:00.000Z",
      }],
    });

    failCorrectionLog = true;
    const failedLogResponse = await fetch(baseUrl, {
      method: "PATCH",
      headers,
      body: JSON.stringify({
        eventId: storedEvent.id,
        expectedTournamentType: "Community",
        tournamentType: "Cash Cup",
      }),
    });
    assert.equal(failedLogResponse.status, 503, await failedLogResponse.clone().text());
    assert.match((await failedLogResponse.json()).error, /nicht geändert.*Änderungsprotokoll/);
    assert.equal(storedEvent.tournament_type, "Community", "Bei fehlgeschlagenem Protokoll bleibt die Terminart unverändert.");
    assert.equal(correctionHistory.length, 1, "Ein fehlgeschlagener Protokolleintrag wird nicht als Erfolg angezeigt.");

    const unauthenticatedResponse = await fetch(`${baseUrl}/preview`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        eventId: storedEvent.id,
        tournamentType: "Cash Cup",
      }),
    });
    assert.equal(unauthenticatedResponse.status, 401);
  } finally {
    if (apiServer?.listening) await closeServer(apiServer);
    if (fakeSupabase.listening) await closeServer(fakeSupabase);
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
    for (const [key, value] of originalEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("protokolliert Turnierkorrekturfehler ohne Provider- oder Abfragedetails", async () => {
  const originalEnv = new Map(
    ["NODE_ENV", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "CUPCAL_IMPORT_ADMIN_EMAILS"]
      .map((key) => [key, process.env[key]]),
  );
  const databaseRequests = [];
  const sensitiveError = {
    code: "XX000",
    message: "private provider failure detail",
    details: "postgres://admin:very-secret@db.internal:5432/cupcal; query=SELECT private_column",
    hint: "internal query information",
  };
  const fakeSupabase = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    response.setHeader("Content-Type", "application/json");

    if (request.url === "/auth/v1/user") {
      if (request.headers.authorization !== "Bearer valid-correction-log-token") {
        response.statusCode = 401;
        response.end(JSON.stringify({ message: "Invalid test session" }));
        return;
      }
      response.end(JSON.stringify({
        id: "admin-correction-log-test-user",
        email: "admin@cupcal.test",
      }));
      return;
    }

    if (request.url?.startsWith("/rest/v1/")) {
      databaseRequests.push({ method: request.method, url: request.url });
      response.statusCode = 500;
      response.end(JSON.stringify(sensitiveError));
      return;
    }

    response.statusCode = 404;
    response.end(JSON.stringify({ message: "Unexpected test request" }));
  });
  let apiServer;
  let tempDir;
  let logs = [];

  try {
    const fakeSupabaseUrl = await listen(fakeSupabase);
    process.env["NODE_ENV"] = "production";
    process.env["SUPABASE_URL"] = fakeSupabaseUrl;
    process.env["SUPABASE_SERVICE_ROLE_KEY"] = "test-service-role-key";
    process.env["CUPCAL_IMPORT_ADMIN_EMAILS"] = "admin@cupcal.test";

    const loaded = await loadAdminImportApiApp();
    tempDir = loaded.tempDir;
    logs = loaded.logs;
    apiServer = loaded.app.listen(0, "127.0.0.1");
    await new Promise((resolve, reject) => {
      apiServer.once("error", reject);
      apiServer.once("listening", resolve);
    });

    const baseUrl =
      `http://127.0.0.1:${apiServer.address().port}/api/v1/admin/events/tournament-type`;
    const headers = {
      Authorization: "Bearer valid-correction-log-token",
      "Content-Type": "application/json",
    };
    const failures = [
      await fetch(`${baseUrl}/search?q=Community`, { headers }),
      await fetch(`${baseUrl}/preview`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          eventId: "epic:correction-log-test:round",
          tournamentType: "Community",
        }),
      }),
      await fetch(baseUrl, {
        method: "PATCH",
        headers,
        body: JSON.stringify({
          eventId: "epic:correction-log-test:round",
          expectedTournamentType: "FNCS",
          tournamentType: "Community",
        }),
      }),
      await fetch(`${baseUrl}/history`, { headers }),
    ];
    const failureBodies = await Promise.all(failures.map((response) => response.text()));

    assert.deepEqual(failures.map((response) => response.status), [503, 503, 503, 503]);
    assert.ok(
      databaseRequests.some(({ url }) => url.startsWith("/rest/v1/fortnite_events")),
      "Die Suche und Vorschau haben die simulierten Datenbankfehler erreicht.",
    );
    assert.ok(
      databaseRequests.some(({ url }) => url === "/rest/v1/rpc/correct_event_tournament_type"),
      "Das Speichern hat den simulierten Protokollfehler erreicht.",
    );
    assert.ok(
      databaseRequests.some(({ url }) => url.startsWith("/rest/v1/admin_tournament_type_correction_history")),
      "Der Verlauf hat den simulierten Datenbankfehler erreicht.",
    );
    assert.equal(databaseRequests.filter(({ url }) => url.startsWith("/rest/v1/")).length, 5);

    const serializedLogs = JSON.stringify(logs);
    for (const operation of [
      "Could not search stored events for tournament type correction",
      "Could not preview tournament type correction",
      "Could not save tournament type correction and its audit log",
      "Could not load tournament type correction history",
    ]) {
      assert.ok(serializedLogs.includes(operation), `Das Vorgangsprotokoll fehlt: ${operation}`);
    }
    assert.doesNotMatch(
      `${serializedLogs}\n${failureBodies.join("\n")}`,
      /private provider failure detail|very-secret|db\.internal|private_column|internal query information/i,
    );
  } finally {
    if (apiServer?.listening) await closeServer(apiServer);
    if (fakeSupabase.listening) await closeServer(fakeSupabase);
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
    for (const [key, value] of originalEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("gibt bei Auth-Ausfall keine Importvorschau oder vorhandene Termine zurück", async () => {
  const originalEnv = new Map(
    ["NODE_ENV", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "CUPCAL_IMPORT_ADMIN_EMAILS"]
      .map((key) => [key, process.env[key]]),
  );
  const fixturePath = new URL("../../scripts/fixtures/real-schedule-format-sample.mht", import.meta.url);
  const sourceText = await readFile(fixturePath, "utf8");
  const databaseOperations = [];
  const sensitiveProviderDetails = {
    code: "XX000",
    message: "private Supabase Auth provider failure",
    details: "auth.internal database host and private query",
  };
  const fakeSupabase = createServer((request, response) => {
    response.setHeader("Content-Type", "application/json");
    if (request.url === "/auth/v1/user") {
      response.statusCode = 503;
      response.end(JSON.stringify(sensitiveProviderDetails));
      return;
    }
    if (request.url?.startsWith("/rest/v1/")) {
      databaseOperations.push({ method: request.method, url: request.url });
    }
    response.statusCode = 500;
    response.end(JSON.stringify({ message: "Unexpected database access" }));
  });
  let apiServer;
  let tempDir;

  try {
    const fakeSupabaseUrl = await listen(fakeSupabase);
    process.env["NODE_ENV"] = "production";
    process.env["SUPABASE_URL"] = fakeSupabaseUrl;
    process.env["SUPABASE_SERVICE_ROLE_KEY"] = "test-service-role-key";
    process.env["CUPCAL_IMPORT_ADMIN_EMAILS"] = "admin@cupcal.test";

    const loaded = await loadApiApp();
    tempDir = loaded.tempDir;
    apiServer = loaded.app.listen(0, "127.0.0.1");
    await new Promise((resolve, reject) => {
      apiServer.once("error", reject);
      apiServer.once("listening", resolve);
    });

    const response = await fetch(
      `http://127.0.0.1:${apiServer.address().port}/api/v1/admin/events/import/preview`,
      {
        method: "POST",
        headers: {
          Authorization: "Bearer unavailable-auth-preview-token",
          "Content-Type": "text/plain; charset=utf-8",
        },
        body: sourceText,
      },
    );
    const result = await response.json();

    assert.equal(response.status, 503);
    assert.deepEqual(result, {
      error: "Die Anmeldung kann gerade nicht geprüft werden.",
    });
    assert.equal("events" in result, false);
    assert.equal("issues" in result, false);
    assert.doesNotMatch(JSON.stringify(result), /private Supabase Auth provider failure|auth\.internal|private query/);
    assert.deepEqual(databaseOperations, [], "Bei einem Auth-Ausfall werden keine vorhandenen Termine abgefragt.");
  } finally {
    if (apiServer?.listening) await closeServer(apiServer);
    if (fakeSupabase.listening) await closeServer(fakeSupabase);
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
    for (const [key, value] of originalEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("verbirgt sensible Fehlerdetails bei einem unerwarteten Auth-Prüffehler", async () => {
  const originalEnv = new Map(
    ["NODE_ENV", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "CUPCAL_IMPORT_ADMIN_EMAILS"]
      .map((key) => [key, process.env[key]]),
  );
  const originalFetch = globalThis.fetch;
  const sensitiveConnectionDetail =
    "private auth provider failure; https://auth.internal/session?token=private-token; query=SELECT private_user";
  const thrownFetchError = Object.defineProperty({}, "msg", {
    get() {
      throw new Error(sensitiveConnectionDetail);
    },
  });
  let apiServer;
  let tempDir;
  let logs = [];

  try {
    process.env["NODE_ENV"] = "production";
    process.env["SUPABASE_URL"] = "https://supabase.test";
    process.env["SUPABASE_SERVICE_ROLE_KEY"] = "test-service-role-key";
    process.env["CUPCAL_IMPORT_ADMIN_EMAILS"] = "admin@cupcal.test";

    const loaded = await loadAdminImportApiApp();
    tempDir = loaded.tempDir;
    logs = loaded.logs;
    apiServer = loaded.app.listen(0, "127.0.0.1");
    await new Promise((resolve, reject) => {
      apiServer.once("error", reject);
      apiServer.once("listening", resolve);
    });

    globalThis.fetch = async (input, init) => {
      const requestUrl = input instanceof Request ? input.url : String(input);
      if (requestUrl.endsWith("/auth/v1/user")) throw thrownFetchError;
      return originalFetch.call(globalThis, input, init);
    };

    const response = await originalFetch.call(
      globalThis,
      `http://127.0.0.1:${apiServer.address().port}/api/v1/admin/events/tournament-type/history`,
      {
        headers: { Authorization: "Bearer sensitive-auth-failure-token" },
      },
    );
    const body = await response.text();

    assert.equal(response.status, 503);
    assert.deepEqual(JSON.parse(body), {
      error: "Die Anmeldung kann gerade nicht geprüft werden.",
    });
    assert.deepEqual(logs, [["Could not verify admin importer session"]]);
    assert.doesNotMatch(
      `${JSON.stringify(logs)}\n${body}`,
      /private auth provider failure|auth\.internal|private-token|private_user/i,
    );
  } finally {
    globalThis.fetch = originalFetch;
    if (apiServer?.listening) await closeServer(apiServer);
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
    for (const [key, value] of originalEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("gibt Zeitänderungen im authentifizierten Import-Vorschau-Endpunkt zurück", async () => {
  const originalEnv = new Map(
    ["NODE_ENV", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "CUPCAL_IMPORT_ADMIN_EMAILS"]
      .map((key) => [key, process.env[key]]),
  );
  const fixturePath = new URL("../../scripts/fixtures/real-schedule-format-sample.mht", import.meta.url);
  const sourceText = await readFile(fixturePath, "utf8");
  const schedule = parseMhtSchedule(Buffer.from(sourceText, "utf8"), { timeZone: "Europe/Berlin" });
  const unchangedEvent = schedule.events.find((item) => item.title === "Reload Ranked Cup (Duo) Battle Royale");
  const changedEvent = schedule.events.find((item) => item.title === "Trio Cash Cup Battle Royale");
  assert.ok(unchangedEvent, "Die Fixture enthält den unveränderten Duo-Termin.");
  assert.ok(changedEvent, "Die Fixture enthält den geänderten Trio-Termin.");
  const previousChangedStart = new Date(Date.parse(changedEvent.start_time) - 60 * 60 * 1000).toISOString();
  const previousChangedEnd = new Date(Date.parse(changedEvent.end_time) - 60 * 60 * 1000).toISOString();
  const queriedIds = [];
  const fakeSupabase = createServer((request, response) => {
    response.setHeader("Content-Type", "application/json");
    if (request.url === "/auth/v1/user") {
      const usersByToken = {
        "valid-admin-preview-token": {
          id: "admin-preview-test-user",
          email: "admin@cupcal.test",
        },
        "ordinary-preview-token": {
          id: "ordinary-preview-test-user",
          email: "member@cupcal.test",
        },
      };
      const token = request.headers.authorization?.replace(/^Bearer\s+/i, "");
      const user = usersByToken[token];
      if (!user) {
        response.statusCode = 401;
        response.end(JSON.stringify({ message: "Invalid test session" }));
        return;
      }
      response.end(JSON.stringify(user));
      return;
    }
    if (request.url?.startsWith("/rest/v1/fortnite_events")) {
      const url = new URL(request.url, "http://supabase.test");
      assert.equal(
        url.searchParams.get("select"),
        "id,title,game_mode,game_ruleset,tournament_series,team_format,tournament_type,category,start_time,end_time",
      );
      queriedIds.push(url.searchParams.get("id"));
      response.end(JSON.stringify([
        {
          id: unchangedEvent.id,
          title: unchangedEvent.title,
          game_mode: unchangedEvent.game_mode,
          game_ruleset: unchangedEvent.game_ruleset,
          tournament_series: unchangedEvent.tournament_series,
          team_format: unchangedEvent.team_format,
          tournament_type: unchangedEvent.tournament_type,
          category: unchangedEvent.category,
          start_time: unchangedEvent.start_time,
          end_time: unchangedEvent.end_time,
        },
        {
          id: changedEvent.id,
          title: "Alter Turniertitel",
          game_mode: "Reload",
          game_ruleset: null,
          tournament_series: "Reload",
          team_format: "Duos",
          tournament_type: "FNCS",
          category: "Liga",
          start_time: previousChangedStart,
          end_time: previousChangedEnd,
        },
      ]));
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

    const loaded = await loadApiApp();
    tempDir = loaded.tempDir;
    apiServer = loaded.app.listen(0, "127.0.0.1");
    await new Promise((resolve, reject) => {
      apiServer.once("error", reject);
      apiServer.once("listening", resolve);
    });

    const previewUrl =
      `http://127.0.0.1:${apiServer.address().port}/api/v1/admin/events/import/preview`;
    const requestPreview = (authorization) => fetch(previewUrl, {
      method: "POST",
      headers: {
        ...(authorization ? { Authorization: authorization } : {}),
        "Content-Type": "text/plain; charset=utf-8",
      },
      body: sourceText,
    });
    for (const [label, authorization, expectedStatus] of [
      ["nicht angemeldet", null, 401],
      ["nicht freigegeben", "Bearer ordinary-preview-token", 403],
    ]) {
      const deniedResponse = await requestPreview(authorization);
      const deniedResult = await deniedResponse.json();
      assert.equal(deniedResponse.status, expectedStatus, `${label}: ${JSON.stringify(deniedResult)}`);
      assert.equal("events" in deniedResult, false, `${label}: Die Vorschautermine bleiben verborgen.`);
      assert.equal("issues" in deniedResult, false, `${label}: Parserhinweise bleiben verborgen.`);
      assert.doesNotMatch(
        JSON.stringify(deniedResult),
        /Reload Ranked Cup|Trio Cash Cup|www\.fortnite\.com/,
        `${label}: Die Antwort enthält keine Vorschauinhalte.`,
      );
    }
    assert.equal(queriedIds.length, 0, "Abgewiesene Anfragen lesen keine vorhandenen Termine.");

    const response = await requestPreview("Bearer valid-admin-preview-token");
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    assert.equal(response.headers.get("cache-control"), "no-store");
    PreviewMhtImportResponse.parse(result);

    assert.equal("schedule" in result, false, "Die vollständige Parser-Antwort bleibt intern.");
    assert.equal("importableEvents" in result, false, "Die interne Importliste bleibt intern.");
    assert.equal("skippedPastCount" in result, false, "Interne Planungszahlen bleiben intern.");
    assert.equal(typeof result.sourceUrl, "string");
    assert.equal(typeof result.snapshotAt, "string");
    assert.equal(typeof result.region, "string");
    assert.equal(typeof result.timeZone, "string");
    assert.ok(Array.isArray(result.events), "Öffentliche Vorschautermine bleiben verfügbar.");
    assert.ok(Array.isArray(result.issues), "Öffentliche Parserhinweise bleiben verfügbar.");

    const newEvent = result.events.find((item) => item.id === "epic:S43_ReloadZBDuosCashCup:S43_ReloadZBDuosCashCup_Event1Round2_EU");
    const unchanged = result.events.find((item) => item.id === unchangedEvent.id);
    const changed = result.events.find((item) => item.id === changedEvent.id);
    assert.ok(newEvent, "Die Vorschau enthält den neuen Termin.");
    assert.ok(unchanged, "Die Vorschau enthält den unveränderten Termin.");
    assert.ok(changed, "Die Vorschau enthält den geänderten Termin.");

    assert.equal(newEvent.willUpdate, false);
    assert.equal(newEvent.previousTitle, null);
    assert.equal(newEvent.previousGameMode, null);
    assert.equal(newEvent.gameRuleset, "Zero Build");
    assert.equal(newEvent.tournamentSeries, "Reload");
    assert.equal(newEvent.previousGameRuleset, null);
    assert.equal(newEvent.previousTournamentSeries, null);
    assert.equal(newEvent.previousTeamFormat, null);
    assert.equal(newEvent.previousTournamentType, null);
    assert.equal(newEvent.previousCategory, null);
    assert.equal(newEvent.previousStartTime, null);
    assert.equal(newEvent.previousEndTime, null);

    assert.equal(unchanged.willUpdate, true);
    assert.equal(unchanged.previousTitle, null);
    assert.equal(unchanged.previousGameMode, null);
    assert.equal(unchanged.previousGameRuleset, null);
    assert.equal(unchanged.previousTournamentSeries, null);
    assert.equal(unchanged.previousTeamFormat, null);
    assert.equal(unchanged.previousTournamentType, null);
    assert.equal(unchanged.previousCategory, null);
    assert.equal(unchanged.previousStartTime, null);
    assert.equal(unchanged.previousEndTime, null);

    assert.equal(changed.willUpdate, true);
    assert.equal(changed.previousTitle, "Alter Turniertitel");
    assert.equal(changed.previousGameMode, "Reload");
    assert.equal(changed.previousGameRuleset, "Nicht angegeben");
    assert.equal(changed.previousTournamentSeries, "Reload");
    assert.equal(changed.previousTeamFormat, "Duos");
    assert.equal(changed.previousTournamentType, "FNCS");
    assert.equal(changed.previousCategory, "Liga");
    assert.equal(changed.startTime, changedEvent.start_time);
    assert.equal(changed.endTime, changedEvent.end_time);
    assert.equal(changed.previousStartTime, previousChangedStart);
    assert.equal(changed.previousEndTime, previousChangedEnd);
    assert.equal(queriedIds.length, 1);
    assert.ok(queriedIds[0]?.includes(unchangedEvent.id));
    assert.ok(queriedIds[0]?.includes(changedEvent.id));
    assert.ok(queriedIds[0]?.includes(newEvent.id));
  } finally {
    if (apiServer?.listening) await closeServer(apiServer);
    if (fakeSupabase.listening) await closeServer(fakeSupabase);
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
    for (const [key, value] of originalEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("verbirgt Supabase-Fehlerdetails bei einem Fehler der Importvorschau", async () => {
  const originalEnv = new Map(
    ["NODE_ENV", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "CUPCAL_IMPORT_ADMIN_EMAILS"]
      .map((key) => [key, process.env[key]]),
  );
  const fixturePath = new URL("../../scripts/fixtures/real-schedule-format-sample.mht", import.meta.url);
  const sourceText = await readFile(fixturePath, "utf8");
  let existingEventsQueried = false;
  const fakeSupabase = createServer((request, response) => {
    response.setHeader("Content-Type", "application/json");
    if (request.url === "/auth/v1/user") {
      if (request.headers.authorization !== "Bearer valid-admin-preview-error-token") {
        response.statusCode = 401;
        response.end(JSON.stringify({ message: "Invalid test session" }));
        return;
      }
      response.end(JSON.stringify({
        id: "admin-preview-error-test-user",
        email: "admin@cupcal.test",
      }));
      return;
    }
    if (request.url?.startsWith("/rest/v1/fortnite_events")) {
      existingEventsQueried = true;
      response.statusCode = 500;
      response.end(JSON.stringify({
        code: "XX000",
        message: "private provider failure detail",
        details: "internal database host and query information",
      }));
      return;
    }
    response.statusCode = 404;
    response.end(JSON.stringify({ message: "Unexpected test request" }));
  });
  let apiServer;
  let tempDir;
  let logs = [];

  try {
    const fakeSupabaseUrl = await listen(fakeSupabase);
    process.env["NODE_ENV"] = "production";
    process.env["SUPABASE_URL"] = fakeSupabaseUrl;
    process.env["SUPABASE_SERVICE_ROLE_KEY"] = "test-service-role-key";
    process.env["CUPCAL_IMPORT_ADMIN_EMAILS"] = "admin@cupcal.test";

    const loaded = await loadAdminImportApiApp();
    tempDir = loaded.tempDir;
    logs = loaded.logs;
    apiServer = loaded.app.listen(0, "127.0.0.1");
    await new Promise((resolve, reject) => {
      apiServer.once("error", reject);
      apiServer.once("listening", resolve);
    });

    const response = await fetch(
      `http://127.0.0.1:${apiServer.address().port}/api/v1/admin/events/import/preview`,
      {
        method: "POST",
        headers: {
          Authorization: "Bearer valid-admin-preview-error-token",
          "Content-Type": "text/plain; charset=utf-8",
        },
        body: sourceText,
      },
    );
    const result = await response.json();

    assert.equal(existingEventsQueried, true, "Die Vorschau hat vorhandene Termine abgefragt.");
    assert.equal(response.status, 503);
    assert.deepEqual(result, {
      error: "Vorhandene Termine können gerade nicht geprüft werden.",
    });
    assert.doesNotMatch(JSON.stringify(result), /private provider failure detail|internal database host/);
    const serializedLogs = JSON.stringify(logs);
    assert.match(serializedLogs, /Could not inspect existing events for MHT import/);
    assert.doesNotMatch(
      serializedLogs,
      /private provider failure detail|internal database host|query information|postgres:\/\//i,
    );
  } finally {
    if (apiServer?.listening) await closeServer(apiServer);
    if (fakeSupabase.listening) await closeServer(fakeSupabase);
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
    for (const [key, value] of originalEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("verbirgt interne Parserdetails in Vorschau und endgültigem Import", async () => {
  const originalEnv = new Map(
    ["NODE_ENV", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "CUPCAL_IMPORT_ADMIN_EMAILS"]
      .map((key) => [key, process.env[key]]),
  );
  const parserDetails = "private parser detail: /srv/import/parser.ts:42; token=secret-value";
  const databaseOperations = [];
  const fakeSupabase = createServer((request, response) => {
    response.setHeader("Content-Type", "application/json");
    if (request.url === "/auth/v1/user") {
      if (request.headers.authorization !== "Bearer valid-admin-parser-error-token") {
        response.statusCode = 401;
        response.end(JSON.stringify({ message: "Invalid test session" }));
        return;
      }
      response.end(JSON.stringify({
        id: "admin-parser-error-test-user",
        email: "admin@cupcal.test",
      }));
      return;
    }
    if (request.url?.startsWith("/rest/v1/")) {
      databaseOperations.push({ method: request.method, url: request.url });
    }
    response.statusCode = 404;
    response.end(JSON.stringify({ message: "Unexpected test request" }));
  });
  let apiServer;
  let tempDir;
  let logs = [];

  try {
    const fakeSupabaseUrl = await listen(fakeSupabase);
    process.env["NODE_ENV"] = "production";
    process.env["SUPABASE_URL"] = fakeSupabaseUrl;
    process.env["SUPABASE_SERVICE_ROLE_KEY"] = "test-service-role-key";
    process.env["CUPCAL_IMPORT_ADMIN_EMAILS"] = "admin@cupcal.test";

    const loaded = await loadAdminImportApiApp({ scheduleParserError: parserDetails });
    tempDir = loaded.tempDir;
    logs = loaded.logs;
    apiServer = loaded.app.listen(0, "127.0.0.1");
    await new Promise((resolve, reject) => {
      apiServer.once("error", reject);
      apiServer.once("listening", resolve);
    });

    const response = await fetch(
      `http://127.0.0.1:${apiServer.address().port}/api/v1/admin/events/import/preview`,
      {
        method: "POST",
        headers: {
          Authorization: "Bearer valid-admin-parser-error-token",
          "Content-Type": "text/plain; charset=utf-8",
        },
        body: "unparseable schedule",
      },
    );
    const result = await response.json();

    assert.equal(response.status, 400);
    assert.deepEqual(result, {
      error: "Die Datei konnte nicht verarbeitet werden. Bitte prüfe, ob es sich um einen gültigen MHT- oder ICS-Kalenderexport handelt.",
    });
    assert.doesNotMatch(JSON.stringify(result), /private parser detail|parser\.ts|secret-value/);

    const importResponse = await fetch(
      `http://127.0.0.1:${apiServer.address().port}/api/v1/admin/events/import?confirmStaleSnapshot=true`,
      {
        method: "POST",
        headers: {
          Authorization: "Bearer valid-admin-parser-error-token",
          "Content-Type": "text/plain; charset=utf-8",
          "Idempotency-Key": "parser-error-no-write",
        },
        body: "unparseable schedule",
      },
    );
    const importResult = await importResponse.json();

    assert.equal(importResponse.status, 503);
    assert.deepEqual(importResult, {
      error: "Der Import konnte nicht vollständig abgeschlossen werden. Prüfe die Termine und starte den Import bei Bedarf erneut.",
    });
    assert.doesNotMatch(JSON.stringify(importResult), /private parser detail|parser\.ts|secret-value/);
    assert.deepEqual(databaseOperations, [], "Bei einem Parserfehler werden keine DB-Abfragen oder Schreibversuche ausgeführt.");
    const serializedLogs = JSON.stringify(logs);
    assert.match(serializedLogs, /MHT schedule import failed/);
    assert.doesNotMatch(serializedLogs, /private parser detail|parser\.ts|secret-value/);
  } finally {
    if (apiServer?.listening) await closeServer(apiServer);
    if (fakeSupabase.listening) await closeServer(fakeSupabase);
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
    for (const [key, value] of originalEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("gibt verständliche Hinweise für erkannte ICS-Fehler zurück", async () => {
  const originalEnv = new Map(
    ["NODE_ENV", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "CUPCAL_IMPORT_ADMIN_EMAILS"]
      .map((key) => [key, process.env[key]]),
  );
  const fakeSensitiveMarker = "private ICS parser detail: /srv/ics/parser.js:88; token=secret-value";
  const cases = [
    {
      label: "fehlende Region",
      sourceText: "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n",
      query: "",
      expected: "Wähle zuerst eine Turnierregion für den ICS-Import aus.",
    },
    {
      label: "unvollständiger Termin",
      sourceText: [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "BEGIN:VEVENT",
        "UID:incomplete-event@example.invalid",
        "END:VCALENDAR",
        "",
      ].join("\r\n"),
      query: "?region=EU",
      expected: "Die ICS-Datei ist unvollständig. Exportiere sie erneut und prüfe, ob alle Termine abgeschlossen sind.",
    },
    {
      label: "leerer Kalender",
      sourceText: "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n",
      query: "?region=EU",
      expected: "Die ICS-Datei enthält keine Termine. Wähle einen Kalenderexport mit mindestens einem Termin.",
    },
  ];
  const databaseOperations = [];
  const fakeSupabase = createServer((request, response) => {
    response.setHeader("Content-Type", "application/json");
    if (request.url === "/auth/v1/user") {
      if (request.headers.authorization !== "Bearer valid-ics-hint-token") {
        response.statusCode = 401;
        response.end(JSON.stringify({ message: "Invalid test session" }));
        return;
      }
      response.end(JSON.stringify({
        id: "ics-hint-test-user",
        email: "admin@cupcal.test",
      }));
      return;
    }
    if (request.url?.startsWith("/rest/v1/")) {
      databaseOperations.push({ method: request.method, url: request.url });
    }
    response.statusCode = 500;
    response.end(JSON.stringify({ message: fakeSensitiveMarker }));
  });
  let apiServer;
  let tempDir;
  let logs = [];

  try {
    const fakeSupabaseUrl = await listen(fakeSupabase);
    process.env["NODE_ENV"] = "production";
    process.env["SUPABASE_URL"] = fakeSupabaseUrl;
    process.env["SUPABASE_SERVICE_ROLE_KEY"] = "test-service-role-key";
    process.env["CUPCAL_IMPORT_ADMIN_EMAILS"] = "admin@cupcal.test";

    const loaded = await loadAdminImportApiApp();
    tempDir = loaded.tempDir;
    logs = loaded.logs;
    apiServer = loaded.app.listen(0, "127.0.0.1");
    await new Promise((resolve, reject) => {
      apiServer.once("error", reject);
      apiServer.once("listening", resolve);
    });

    for (const [index, parserCase] of cases.entries()) {
      for (const endpoint of ["preview", "import"]) {
        const route = endpoint === "preview"
          ? "/api/v1/admin/events/import/preview"
          : "/api/v1/admin/events/import";
        const query = endpoint === "import" && parserCase.query
          ? `${parserCase.query}&confirmStaleSnapshot=true`
          : endpoint === "import" && !parserCase.query
            ? "?confirmStaleSnapshot=true"
            : parserCase.query;
        const response = await fetch(
          `http://127.0.0.1:${apiServer.address().port}${route}${query}`,
          {
            method: "POST",
            headers: {
              Authorization: "Bearer valid-ics-hint-token",
              "Content-Type": "text/plain; charset=utf-8",
              ...(endpoint === "import" ? { "Idempotency-Key": `ics-parse-hint-${index}` } : {}),
            },
            body: parserCase.sourceText,
          },
        );
        const result = await response.json();

        assert.equal(response.status, 400, `${parserCase.label} (${endpoint}): ${JSON.stringify(result)}`);
        assert.deepEqual(result, { error: parserCase.expected }, `${parserCase.label} (${endpoint})`);
        assert.doesNotMatch(JSON.stringify(result), /private ICS parser detail|parser\.js|secret-value/);
      }
    }

    assert.deepEqual(databaseOperations, [], "Erkannte Parserfehler lösen keine Datenbankzugriffe aus.");
    assert.doesNotMatch(JSON.stringify(logs), /private ICS parser detail|parser\.js|secret-value/);
  } finally {
    if (apiServer?.listening) await closeServer(apiServer);
    if (fakeSupabase.listening) await closeServer(fakeSupabase);
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
    for (const [key, value] of originalEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("bricht den Import bei einem Fehler beim Lesen vorhandener Termine ohne Schreibversuche ab", async () => {
  const originalEnv = new Map(
    ["NODE_ENV", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "CUPCAL_IMPORT_ADMIN_EMAILS"]
      .map((key) => [key, process.env[key]]),
  );
  const fixturePath = new URL("../../scripts/fixtures/real-schedule-format-sample.mht", import.meta.url);
  const sourceText = (await readFile(fixturePath, "utf8"))
    .replace("19. Januar 2025", "16. November 2026");
  let existingEventsQueried = false;
  let eventWriteCalls = 0;
  let importCommitCalls = 0;
  let historyWriteCalls = 0;
  const fakeSupabase = createServer((request, response) => {
    response.setHeader("Content-Type", "application/json");
    if (request.url === "/auth/v1/user") {
      if (request.headers.authorization !== "Bearer valid-admin-import-read-error-token") {
        response.statusCode = 401;
        response.end(JSON.stringify({ message: "Invalid test session" }));
        return;
      }
      response.end(JSON.stringify({
        id: "admin-import-read-error-test-user",
        email: "admin@cupcal.test",
      }));
      return;
    }
    if (request.url?.startsWith("/rest/v1/fortnite_events")) {
      if (request.method === "GET") {
        existingEventsQueried = true;
        response.statusCode = 500;
        response.end(JSON.stringify({
          code: "XX000",
          message: "private provider failure detail",
          details: "internal database host and query information",
        }));
        return;
      }
      eventWriteCalls += 1;
      response.statusCode = 201;
      response.end("[]");
      return;
    }
    if (request.url === "/rest/v1/rpc/commit_mht_import" && request.method === "POST") {
      importCommitCalls += 1;
      response.statusCode = 200;
      response.end(JSON.stringify([{ inserted_count: 1, updated_count: 0 }]));
      return;
    }
    if (request.url?.startsWith("/rest/v1/admin_import_history") && request.method === "POST") {
      historyWriteCalls += 1;
      response.statusCode = 201;
      response.end("[]");
      return;
    }
    response.statusCode = 404;
    response.end(JSON.stringify({ message: "Unexpected test request" }));
  });
  let apiServer;
  let tempDir;

  try {
    const fakeSupabaseUrl = await listen(fakeSupabase);
    process.env["NODE_ENV"] = "production";
    process.env["SUPABASE_URL"] = fakeSupabaseUrl;
    process.env["SUPABASE_SERVICE_ROLE_KEY"] = "test-service-role-key";
    process.env["CUPCAL_IMPORT_ADMIN_EMAILS"] = "admin@cupcal.test";

    const loaded = await loadApiApp();
    tempDir = loaded.tempDir;
    apiServer = loaded.app.listen(0, "127.0.0.1");
    await new Promise((resolve, reject) => {
      apiServer.once("error", reject);
      apiServer.once("listening", resolve);
    });

    const response = await fetch(
      `http://127.0.0.1:${apiServer.address().port}/api/v1/admin/events/import?confirmStaleSnapshot=true`,
      {
        method: "POST",
        headers: {
          Authorization: "Bearer valid-admin-import-read-error-token",
          "Content-Type": "text/plain; charset=utf-8",
          "Idempotency-Key": "read-error-attempt",
        },
        body: sourceText,
      },
    );
    const result = await response.json();

    assert.equal(existingEventsQueried, true, "Der Import hat vorhandene Termine abgefragt.");
    assert.equal(response.status, 503);
    assert.deepEqual(result, {
      error: "Vorhandene Termine konnten nicht geprüft werden. Der Import wurde nicht gespeichert.",
    });
    assert.doesNotMatch(JSON.stringify(result), /private provider failure detail|internal database host/);
    assert.equal(eventWriteCalls, 0, "Es gab keinen direkten Schreibversuch für Termine.");
    assert.equal(importCommitCalls, 0, "Der transaktionale Import wurde nicht aufgerufen.");
    assert.equal(historyWriteCalls, 0, "Es gab keinen Schreibversuch für den Importverlauf.");
  } finally {
    if (apiServer?.listening) await closeServer(apiServer);
    if (fakeSupabase.listening) await closeServer(fakeSupabase);
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
    for (const [key, value] of originalEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("setzt den Import nach einer Abfrage ohne optionale Metadatenspalten fort", async () => {
  const originalEnv = new Map(
    ["NODE_ENV", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "CUPCAL_IMPORT_ADMIN_EMAILS"]
      .map((key) => [key, process.env[key]]),
  );
  const fixturePath = new URL("../../scripts/fixtures/real-schedule-format-sample.mht", import.meta.url);
  const sourceText = (await readFile(fixturePath, "utf8"))
    .replace("19. Januar 2025", "16. November 2026");
  const existingEventSelections = [];
  const databaseOperations = [];
  let commitPayload;
  let commitCalls = 0;
  let historyWriteCalls = 0;
  const fakeSupabase = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString("utf8");
    response.setHeader("Content-Type", "application/json");

    if (request.url === "/auth/v1/user") {
      if (request.headers.authorization !== "Bearer valid-legacy-import-token") {
        response.statusCode = 401;
        response.end(JSON.stringify({ message: "Invalid test session" }));
        return;
      }
      response.end(JSON.stringify({
        id: "legacy-import-test-user",
        email: "admin@cupcal.test",
      }));
      return;
    }

    if (request.url?.startsWith("/rest/v1/fortnite_events") && request.method === "GET") {
      databaseOperations.push({ method: request.method, url: request.url });
      const selection = new URL(request.url, "http://supabase.test").searchParams.get("select") ?? "";
      existingEventSelections.push(selection);
      if (selection.includes("game_ruleset") || selection.includes("tournament_series")) {
        response.statusCode = 400;
        response.end(JSON.stringify({
          code: "42703",
          message: "column fortnite_events.tournament_series does not exist",
        }));
        return;
      }
      response.end("[]");
      return;
    }

    if (request.url === "/rest/v1/rpc/commit_mht_import" && request.method === "POST") {
      databaseOperations.push({ method: request.method, url: request.url });
      commitCalls += 1;
      commitPayload = JSON.parse(body);
      response.end(JSON.stringify({
        inserted_count: commitPayload.p_events.length,
        updated_count: 0,
      }));
      return;
    }

    if (request.url?.startsWith("/rest/v1/admin_import_history") && request.method === "POST") {
      historyWriteCalls += 1;
      response.statusCode = 201;
      response.end("");
      return;
    }

    response.statusCode = 404;
    response.end(JSON.stringify({ message: "Unexpected test request" }));
  });
  let apiServer;
  let tempDir;

  try {
    const fakeSupabaseUrl = await listen(fakeSupabase);
    process.env["NODE_ENV"] = "production";
    process.env["SUPABASE_URL"] = fakeSupabaseUrl;
    process.env["SUPABASE_SERVICE_ROLE_KEY"] = "test-service-role-key";
    process.env["CUPCAL_IMPORT_ADMIN_EMAILS"] = "admin@cupcal.test";

    const loaded = await loadApiApp();
    tempDir = loaded.tempDir;
    apiServer = loaded.app.listen(0, "127.0.0.1");
    await new Promise((resolve, reject) => {
      apiServer.once("error", reject);
      apiServer.once("listening", resolve);
    });

    const response = await fetch(
      `http://127.0.0.1:${apiServer.address().port}/api/v1/admin/events/import?confirmStaleSnapshot=true`,
      {
        method: "POST",
        headers: {
          Authorization: "Bearer valid-legacy-import-token",
          "Content-Type": "text/plain; charset=utf-8",
          "Idempotency-Key": "legacy-metadata-import",
        },
        body: sourceText,
      },
    );
    const result = await response.json();

    assert.equal(response.status, 200, JSON.stringify(result));
    assert.equal(existingEventSelections.length, 2);
    assert.match(existingEventSelections[0], /game_ruleset/);
    assert.match(existingEventSelections[0], /tournament_series/);
    assert.doesNotMatch(existingEventSelections[1], /game_ruleset|tournament_series/);
    assert.ok(commitPayload?.p_events.length > 0);
    assert.equal(result.importedCount, commitPayload.p_events.length);
    assert.equal(result.insertedCount, commitPayload.p_events.length);
    assert.equal(result.updatedCount, 0);
    assert.equal(commitCalls, 1);
    assert.equal(historyWriteCalls, 0, "Die Historie wird nur über den gemeinsamen Commit geschrieben.");
    assert.equal(databaseOperations.length, 3);
    assert.equal(databaseOperations[0].method, "GET");
    assert.equal(databaseOperations[1].method, "GET");
    assert.equal(databaseOperations[2].url, "/rest/v1/rpc/commit_mht_import");
  } finally {
    if (apiServer?.listening) await closeServer(apiServer);
    if (fakeSupabase.listening) await closeServer(fakeSupabase);
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
    for (const [key, value] of originalEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("weist einen leeren Datumsbereich ab, ohne Termine oder Importhistorie zu schreiben", async () => {
  const originalEnv = new Map(
    ["NODE_ENV", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "CUPCAL_IMPORT_ADMIN_EMAILS"]
      .map((key) => [key, process.env[key]]),
  );
  const sourceText = `From: <Saved tournament schedule>
Snapshot-Content-Location: https://www.fortnite.com/competitive/schedule?region=EU
Date: Sat, 14 Nov 2026 12:00:00 GMT
Content-Type: multipart/related; boundary="CupCalEmptyRangeTest"

--CupCalEmptyRangeTest
Content-Type: text/html; charset=utf-8

<!doctype html>
<html><body>
  <h2>16. November 2026</h2>
  <a id="schedule-event-link-outside-range"
    href="https://www.fortnite.com/competitive/events/OutsideRange?round=OutsideRangeRound"
    aria-label="19:00–20:00 Uhr - Battle Royale Solo Cash Cup">Battle Royale Solo Cash Cup</a>
</body></html>
--CupCalEmptyRangeTest--
`;
  let importTransactionCalls = 0;
  let eventWriteCalls = 0;
  let historyWriteCalls = 0;
  const fakeSupabase = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString("utf8");
    response.setHeader("Content-Type", "application/json");

    if (request.url === "/auth/v1/user") {
      if (request.headers.authorization !== "Bearer valid-empty-range-token") {
        response.statusCode = 401;
        response.end(JSON.stringify({ message: "Invalid test session" }));
        return;
      }
      response.end(JSON.stringify({
        id: "admin-empty-range-test-user",
        email: "admin@cupcal.test",
      }));
      return;
    }

    if (request.url === "/rest/v1/rpc/commit_mht_import" && request.method === "POST") {
      importTransactionCalls += 1;
      response.statusCode = 200;
      response.end(JSON.stringify({ inserted_count: 1, updated_count: 0 }));
      return;
    }

    if (request.url?.startsWith("/rest/v1/fortnite_events") && request.method !== "GET") {
      eventWriteCalls += 1;
      response.statusCode = 201;
      response.end(body);
      return;
    }

    if (request.url?.startsWith("/rest/v1/admin_import_history") && request.method === "POST") {
      historyWriteCalls += 1;
      response.statusCode = 201;
      response.end("");
      return;
    }

    response.statusCode = 404;
    response.end(JSON.stringify({ message: "Unexpected test request" }));
  });
  let apiServer;
  let tempDir;

  try {
    const fakeSupabaseUrl = await listen(fakeSupabase);
    process.env["NODE_ENV"] = "production";
    process.env["SUPABASE_URL"] = fakeSupabaseUrl;
    process.env["SUPABASE_SERVICE_ROLE_KEY"] = "test-service-role-key";
    process.env["CUPCAL_IMPORT_ADMIN_EMAILS"] = "admin@cupcal.test";

    const loaded = await loadAdminImportApiApp();
    tempDir = loaded.tempDir;
    apiServer = loaded.app.listen(0, "127.0.0.1");
    await new Promise((resolve, reject) => {
      apiServer.once("error", reject);
      apiServer.once("listening", resolve);
    });

    const response = await fetch(
      `http://127.0.0.1:${apiServer.address().port}/api/v1/admin/events/import?confirmStaleSnapshot=true&startDate=2026-11-15&endDate=2026-11-15`,
      {
        method: "POST",
        headers: {
          Authorization: "Bearer valid-empty-range-token",
          "Content-Type": "text/plain; charset=utf-8",
          "Idempotency-Key": "empty-range-attempt",
        },
        body: sourceText,
      },
    );
    const result = await response.json();

    assert.equal(response.status, 400, JSON.stringify(result));
    assert.deepEqual(result, {
      error: "Im ausgewählten Zeitraum gibt es keine importierbaren Termine.",
    });
    assert.equal(importTransactionCalls, 0, "Es wurde keine Importtransaktion aufgerufen.");
    assert.equal(eventWriteCalls, 0, "Es wurden keine Termine geschrieben.");
    assert.equal(historyWriteCalls, 0, "Es wurde keine Importhistorie geschrieben.");
  } finally {
    if (apiServer?.listening) await closeServer(apiServer);
    if (fakeSupabase.listening) await closeServer(fakeSupabase);
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
    for (const [key, value] of originalEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("weist MHT-Dateien ohne Snapshot-Zeitpunkt ab, ohne Termine oder Importhistorie zu schreiben", async () => {
  const originalEnv = new Map(
    ["NODE_ENV", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "CUPCAL_IMPORT_ADMIN_EMAILS"]
      .map((key) => [key, process.env[key]]),
  );
  const fixturePath = new URL("../../scripts/fixtures/real-schedule-format-sample.mht", import.meta.url);
  const sourceText = (await readFile(fixturePath, "utf8"))
    .replace(/^Date:.*\r?\n/m, "");
  const parsedSchedule = parseMhtSchedule(Buffer.from(sourceText, "utf8"), {
    timeZone: "Europe/Berlin",
  });
  assert.equal(parsedSchedule.snapshotAt, null, "Die gültige MHT-Fixture enthält keinen Snapshot-Zeitpunkt.");
  assert.ok(parsedSchedule.events.length > 0, "Die MHT-Datei enthält weiterhin Termine.");

  let eventUpsertCalls = 0;
  let importCommitCalls = 0;
  let historyWriteCalls = 0;
  const fakeSupabase = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString("utf8");
    response.setHeader("Content-Type", "application/json");

    if (request.url === "/auth/v1/user") {
      if (request.headers.authorization !== "Bearer missing-snapshot-token") {
        response.statusCode = 401;
        response.end(JSON.stringify({ message: "Invalid test session" }));
        return;
      }
      response.end(JSON.stringify({
        id: "missing-snapshot-test-user",
        email: "admin@cupcal.test",
      }));
      return;
    }

    if (request.url?.startsWith("/rest/v1/fortnite_events")) {
      if (request.method === "GET") {
        response.end("[]");
        return;
      }
      eventUpsertCalls += 1;
      response.statusCode = 201;
      response.end(body);
      return;
    }

    if (request.url === "/rest/v1/rpc/commit_mht_import" && request.method === "POST") {
      importCommitCalls += 1;
      response.statusCode = 200;
      response.end(JSON.stringify({ inserted_count: 1, updated_count: 0 }));
      return;
    }

    if (request.url?.startsWith("/rest/v1/admin_import_history") && request.method === "POST") {
      historyWriteCalls += 1;
      response.statusCode = 201;
      response.end("");
      return;
    }

    response.statusCode = 404;
    response.end(JSON.stringify({ message: "Unexpected test request" }));
  });
  let apiServer;
  let tempDir;

  try {
    const fakeSupabaseUrl = await listen(fakeSupabase);
    process.env["NODE_ENV"] = "production";
    process.env["SUPABASE_URL"] = fakeSupabaseUrl;
    process.env["SUPABASE_SERVICE_ROLE_KEY"] = "test-service-role-key";
    process.env["CUPCAL_IMPORT_ADMIN_EMAILS"] = "admin@cupcal.test";

    const loaded = await loadApiApp();
    tempDir = loaded.tempDir;
    apiServer = loaded.app.listen(0, "127.0.0.1");
    await new Promise((resolve, reject) => {
      apiServer.once("error", reject);
      apiServer.once("listening", resolve);
    });

    const response = await fetch(
      `http://127.0.0.1:${apiServer.address().port}/api/v1/admin/events/import`,
      {
        method: "POST",
        headers: {
          Authorization: "Bearer missing-snapshot-token",
          "Content-Type": "text/plain; charset=utf-8",
          "Idempotency-Key": "missing-snapshot-attempt",
        },
        body: sourceText,
      },
    );
    const result = await response.json();

    assert.equal(response.status, 400);
    assert.deepEqual(result, {
      error: "Der Snapshot-Zeitpunkt fehlt. Diese Datei kann nicht importiert werden.",
    });
    assert.equal(eventUpsertCalls, 0, "Es wurden keine Termine direkt geschrieben.");
    assert.equal(importCommitCalls, 0, "Die Importtransaktion wurde nicht aufgerufen.");
    assert.equal(historyWriteCalls, 0, "Es wurde kein Importhistorieneintrag geschrieben.");
  } finally {
    if (apiServer?.listening) await closeServer(apiServer);
    if (fakeSupabase.listening) await closeServer(fakeSupabase);
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
    for (const [key, value] of originalEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("gibt alle Ausschlusskategorien am Import-Endpunkt getrennt zurück und speichert ihre Summe", async () => {
  const originalEnv = new Map(
    ["NODE_ENV", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "CUPCAL_IMPORT_ADMIN_EMAILS"]
      .map((key) => [key, process.env[key]]),
  );
  const sourceText = `From: <Saved tournament schedule>
Snapshot-Content-Location: https://www.fortnite.com/competitive/schedule?region=EU
Date: Sat, 14 Nov 2026 12:00:00 GMT
Content-Type: multipart/related; boundary="CupCalImportCountsTest"

--CupCalImportCountsTest
Content-Type: text/html; charset=utf-8

<!doctype html>
<html><body>
  <h2>13. November 2026</h2>
  <a id="schedule-event-link-past"
    href="https://www.fortnite.com/competitive/events/PastSolo?round=PastRound"
    aria-label="19:00–20:00 Uhr - Battle Royale Solo Cash Cup">Battle Royale Solo Cash Cup</a>
  <h2>15. November 2026</h2>
  <a id="schedule-event-link-clean"
    href="https://www.fortnite.com/competitive/events/CleanSolo?round=CleanRound"
    aria-label="19:00–20:00 Uhr - Battle Royale Solo Cash Cup">Battle Royale Solo Cash Cup</a>
  <a id="schedule-event-link-warning"
    href="https://www.fortnite.com/competitive/events/WarningDuos?round=WarningRound"
    aria-label="19:00–20:00 Uhr - Battle Royale Duos Cash Cup">Battle Royale Duos Cash Cup</a>
  <h2>16. November 2026</h2>
  <a id="schedule-event-link-outside-range"
    href="https://www.fortnite.com/competitive/events/OutsideRange?round=OutsideRangeRound"
    aria-label="19:00–20:00 Uhr - Battle Royale Solo Cash Cup">Battle Royale Solo Cash Cup</a>
  <a id="schedule-event-link-invalid"
    href="https://www.fortnite.com/competitive/events/InvalidSolo?round=InvalidRound"
    aria-label="Battle Royale Solo Cash Cup">Battle Royale Solo Cash Cup ohne lesbare Zeit</a>
</body></html>
--CupCalImportCountsTest--
`;
  let importCall;
  let historyRow;
  const fakeSupabase = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString("utf8");
    response.setHeader("Content-Type", "application/json");

    if (request.url === "/auth/v1/user") {
      if (request.headers.authorization !== "Bearer valid-import-counts-token") {
        response.statusCode = 401;
        response.end(JSON.stringify({ message: "Invalid test session" }));
        return;
      }
      response.end(JSON.stringify({
        id: "f4c51fa6-1f92-4b70-a0cd-26f81d579cb9",
        email: "admin@cupcal.test",
      }));
      return;
    }

    if (request.url?.startsWith("/rest/v1/fortnite_events") && request.method === "GET") {
      response.end("[]");
      return;
    }

    if (request.url === "/rest/v1/rpc/commit_mht_import" && request.method === "POST") {
      importCall = JSON.parse(body);
      const counts = {
        inserted_count: 0,
        updated_count: importCall.p_events.length,
      };
      historyRow = { ...importCall.p_history, ...counts };
      response.statusCode = 200;
      response.end(JSON.stringify(counts));
      return;
    }

    if (request.url?.startsWith("/rest/v1/admin_import_history")) {
      if (request.method === "POST") {
        historyRow = JSON.parse(body);
        response.statusCode = 201;
        response.end("");
        return;
      }
      if (request.method === "GET") {
        response.end(JSON.stringify([{
          id: 1,
          imported_at: "2026-11-14T12:00:00.000Z",
          admin_user_id: "f4c51fa6-1f92-4b70-a0cd-26f81d579cb9",
          admin_email: "admin@cupcal.test",
          source_hint: "www.fortnite.com",
          start_date: historyRow.start_date,
          end_date: historyRow.end_date,
          inserted_count: historyRow.inserted_count,
          updated_count: historyRow.updated_count,
          skipped_count: historyRow.skipped_count,
          skipped_warning_count: historyRow.skipped_warning_count,
          skipped_past_count: historyRow.skipped_past_count,
          skipped_invalid_count: historyRow.skipped_invalid_count,
          skipped_cards: historyRow.skipped_cards,
        }]));
        return;
      }
    }

    response.statusCode = 404;
    response.end(JSON.stringify({ message: "Unexpected test request" }));
  });
  let apiServer;
  let tempDir;

  try {
    const fakeSupabaseUrl = await listen(fakeSupabase);
    process.env["NODE_ENV"] = "production";
    process.env["SUPABASE_URL"] = fakeSupabaseUrl;
    process.env["SUPABASE_SERVICE_ROLE_KEY"] = "test-service-role-key";
    process.env["CUPCAL_IMPORT_ADMIN_EMAILS"] = "admin@cupcal.test";

    const loaded = await loadAdminImportApiApp();
    tempDir = loaded.tempDir;
    apiServer = loaded.app.listen(0, "127.0.0.1");
    await new Promise((resolve, reject) => {
      apiServer.once("error", reject);
      apiServer.once("listening", resolve);
    });

    const dateRange = "startDate=2026-11-15&endDate=2026-11-15";
    const previewResponse = await fetch(
      `http://127.0.0.1:${apiServer.address().port}/api/v1/admin/events/import/preview?${dateRange}`,
      {
        method: "POST",
        headers: {
          Authorization: "Bearer valid-import-counts-token",
          "Content-Type": "text/plain; charset=utf-8",
        },
        body: sourceText,
      },
    );
    const scopedPreview = await previewResponse.json();
    assert.equal(previewResponse.status, 200, JSON.stringify(scopedPreview));
    assert.equal(scopedPreview.startDate, "2026-11-15");
    assert.equal(scopedPreview.endDate, "2026-11-15");
    assert.equal(scopedPreview.outOfRangeCount, 1);
    assert.equal(scopedPreview.importableCount, 1);
    assert.equal(scopedPreview.warningCount, 1);
    assert.deepEqual(scopedPreview.events.map((item) => item.id), [
      "epic:CleanSolo:CleanRound",
      "epic:WarningDuos:WarningRound",
    ]);

    const invalidDateResponse = await fetch(
      `http://127.0.0.1:${apiServer.address().port}/api/v1/admin/events/import/preview?startDate=2026-02-30&endDate=2026-03-01`,
      {
        method: "POST",
        headers: {
          Authorization: "Bearer valid-import-counts-token",
          "Content-Type": "text/plain; charset=utf-8",
        },
        body: sourceText,
      },
    );
    assert.equal(invalidDateResponse.status, 400);
    assert.match((await invalidDateResponse.json()).error, /Datum ist ungültig/);

    const response = await fetch(
      `http://127.0.0.1:${apiServer.address().port}/api/v1/admin/events/import?confirmStaleSnapshot=true&${dateRange}`,
      {
        method: "POST",
        headers: {
          Authorization: "Bearer valid-import-counts-token",
          "Content-Type": "text/plain; charset=utf-8",
          "Idempotency-Key": "import-counts-attempt",
        },
        body: sourceText,
      },
    );
    const result = await response.json();

    assert.equal(response.status, 200, JSON.stringify(result));
    ImportMhtScheduleResponse.parse(result);
    assert.deepEqual(result, {
      importedCount: 1,
      insertedCount: 0,
      updatedCount: 1,
      skippedWarningCount: 1,
      skippedPastCount: 1,
      skippedInvalidCount: 1,
      skippedCount: 3,
    });
    assert.deepEqual(historyRow.skipped_cards.map(({ id, reason }) => ({ id, reason })), [
      { id: "epic:WarningDuos:WarningRound", reason: "Zuordnung manuell prüfen" },
      { id: "epic:PastSolo:PastRound", reason: "Der Termin lag bereits vor dem Snapshot-Zeitpunkt." },
      { id: "epic:InvalidSolo:InvalidRound", reason: "Die Start- und Endzeit fehlt oder ist nicht lesbar." },
    ]);
    assert.ok(historyRow.skipped_cards.every((card) => typeof card.title === "string"));
    assert.ok(!historyRow.skipped_cards.some((card) => card.id === "epic:OutsideRange:OutsideRangeRound"));
    assert.deepEqual(importCall.p_events.map((row) => row.id), ["epic:CleanSolo:CleanRound"]);
    assert.ok(!importCall.p_events.some((row) => row.id === "epic:OutsideRange:OutsideRangeRound"));
    assert.equal("inserted_count" in importCall.p_history, false);
    assert.equal("updated_count" in importCall.p_history, false);
    assert.equal(importCall.p_history.idempotency_key, "import-counts-attempt");
    assert.equal(historyRow.inserted_count, 0);
    assert.equal(historyRow.start_date, "2026-11-15");
    assert.equal(historyRow.end_date, "2026-11-15");
    assert.equal(historyRow.updated_count, 1);
    assert.equal(historyRow.skipped_count, 3);
    assert.equal(historyRow.skipped_warning_count, 1);
    assert.equal(historyRow.skipped_past_count, 1);
    assert.equal(historyRow.skipped_invalid_count, 1);
    assert.equal(
      historyRow.skipped_count,
      result.skippedWarningCount + result.skippedPastCount + result.skippedInvalidCount,
    );

    const historyResponse = await fetch(
      `http://127.0.0.1:${apiServer.address().port}/api/v1/admin/events/import/history`,
      { headers: { Authorization: "Bearer valid-import-counts-token" } },
    );
    assert.equal(historyResponse.status, 200);
    assert.deepEqual(await historyResponse.json(), {
      entries: [{
        id: 1,
        importedAt: "2026-11-14T12:00:00.000Z",
        adminUserId: "f4c51fa6-1f92-4b70-a0cd-26f81d579cb9",
        adminEmail: "admin@cupcal.test",
        sourceHint: "www.fortnite.com",
        startDate: "2026-11-15",
        endDate: "2026-11-15",
        insertedCount: 0,
        updatedCount: 1,
        skippedCount: 3,
        skippedWarningCount: 1,
        skippedPastCount: 1,
        skippedInvalidCount: 1,
        skippedCards: historyRow.skipped_cards,
      }],
    });
  } finally {
    if (apiServer?.listening) await closeServer(apiServer);
    if (fakeSupabase.listening) await closeServer(fakeSupabase);
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
    for (const [key, value] of originalEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("gibt gemischte Insert- und Update-Zähler aus dem Admin-Import korrekt zurück", async () => {
  const originalEnv = new Map(
    ["NODE_ENV", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "CUPCAL_IMPORT_ADMIN_EMAILS"]
      .map((key) => [key, process.env[key]]),
  );
  const existingId = "epic:ExistingSolo:ExistingRound";
  const newId = "epic:NewSolo:NewRound";
  const sourceText = `From: <Saved tournament schedule>
Snapshot-Content-Location: https://www.fortnite.com/competitive/schedule?region=EU
Date: Sat, 14 Nov 2026 12:00:00 GMT
Content-Type: multipart/related; boundary="CupCalMixedCounts"

--CupCalMixedCounts
Content-Type: text/html; charset=utf-8

<!doctype html>
<html><body>
  <h2>15. November 2026</h2>
  <a id="schedule-event-link-existing"
    href="https://www.fortnite.com/competitive/events/ExistingSolo?round=ExistingRound"
    aria-label="19:00–20:00 Uhr - Battle Royale Solo Cash Cup">Battle Royale Solo Cash Cup</a>
  <a id="schedule-event-link-new"
    href="https://www.fortnite.com/competitive/events/NewSolo?round=NewRound"
    aria-label="19:00–20:00 Uhr - Battle Royale Solo Cash Cup">Battle Royale Solo Cash Cup</a>
</body></html>
--CupCalMixedCounts--
`;
  const existingEvent = {
    id: existingId,
    title: "Vorhandener Solo Cash Cup",
    game_mode: "Battle Royale",
    game_ruleset: "Battle Royale",
    tournament_series: null,
    team_format: "Solo",
    tournament_type: "Cash Cup",
    category: "Turnier",
    start_time: "2026-11-15T18:00:00.000Z",
    end_time: "2026-11-15T19:00:00.000Z",
  };
  let committedPayload;
  const fakeSupabase = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString("utf8");
    response.setHeader("Content-Type", "application/json");

    if (request.url === "/auth/v1/user") {
      response.end(JSON.stringify({
        id: "f4c51fa6-1f92-4b70-a0cd-26f81d579cb9",
        email: "admin@cupcal.test",
      }));
      return;
    }
    if (request.url?.startsWith("/rest/v1/fortnite_events") && request.method === "GET") {
      response.end(JSON.stringify([existingEvent]));
      return;
    }
    if (request.url === "/rest/v1/rpc/commit_mht_import" && request.method === "POST") {
      committedPayload = JSON.parse(body);
      response.end(JSON.stringify({ inserted_count: 1, updated_count: 1 }));
      return;
    }

    response.statusCode = 404;
    response.end(JSON.stringify({ message: "Unexpected test request" }));
  });
  let apiServer;
  let tempDir;

  try {
    const fakeSupabaseUrl = await listen(fakeSupabase);
    process.env["NODE_ENV"] = "production";
    process.env["SUPABASE_URL"] = fakeSupabaseUrl;
    process.env["SUPABASE_SERVICE_ROLE_KEY"] = "test-service-role-key";
    process.env["CUPCAL_IMPORT_ADMIN_EMAILS"] = "admin@cupcal.test";

    const loaded = await loadAdminImportApiApp();
    tempDir = loaded.tempDir;
    apiServer = loaded.app.listen(0, "127.0.0.1");
    await new Promise((resolve, reject) => {
      apiServer.once("error", reject);
      apiServer.once("listening", resolve);
    });

    const query = "startDate=2026-11-15&endDate=2026-11-15";
    const previewResponse = await fetch(
      `http://127.0.0.1:${apiServer.address().port}/api/v1/admin/events/import/preview?${query}`,
      {
        method: "POST",
        headers: {
          Authorization: "Bearer valid-mixed-counts-token",
          "Content-Type": "text/plain; charset=utf-8",
        },
        body: sourceText,
      },
    );
    const preview = await previewResponse.json();
    assert.equal(previewResponse.status, 200, JSON.stringify(preview));
    assert.equal(preview.importableCount, 2);
    assert.equal(preview.newCount, 1);
    assert.equal(preview.updateCount, 1);
    assert.deepEqual(
      preview.events.map(({ id, willUpdate }) => ({ id, willUpdate })),
      [{ id: existingId, willUpdate: true }, { id: newId, willUpdate: false }],
    );

    const importResponse = await fetch(
      `http://127.0.0.1:${apiServer.address().port}/api/v1/admin/events/import?confirmStaleSnapshot=true&${query}`,
      {
        method: "POST",
        headers: {
          Authorization: "Bearer valid-mixed-counts-token",
          "Content-Type": "text/plain; charset=utf-8",
          "Idempotency-Key": "mixed-insert-update-attempt",
        },
        body: sourceText,
      },
    );
    const result = await importResponse.json();

    assert.equal(importResponse.status, 200, JSON.stringify(result));
    ImportMhtScheduleResponse.parse(result);
    assert.deepEqual(result, {
      importedCount: 2,
      insertedCount: 1,
      updatedCount: 1,
      skippedWarningCount: 0,
      skippedPastCount: 0,
      skippedInvalidCount: 0,
      skippedCount: 0,
    });
    assert.deepEqual(committedPayload.p_events.map(({ id }) => id), [existingId, newId]);
    assert.equal(result.insertedCount + result.updatedCount, result.importedCount);
  } finally {
    if (apiServer?.listening) await closeServer(apiServer);
    if (fakeSupabase.listening) await closeServer(fakeSupabase);
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
    for (const [key, value] of originalEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("liefert echte Supabase-RPC-Zähler unverändert in der Admin-Importantwort", {
  skip: process.env["CUPCAL_SUPABASE_RPC_E2E"] !== "1",
}, async () => {
  const originalEnv = new Map(
    ["NODE_ENV", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "CUPCAL_IMPORT_ADMIN_EMAILS"]
      .map((key) => [key, process.env[key]]),
  );
  const supabaseUrl = process.env["SUPABASE_URL"];
  const serviceRoleKey = process.env["SUPABASE_SERVICE_ROLE_KEY"];
  assert.ok(supabaseUrl, "SUPABASE_URL muss für den aktivierten Live-Test gesetzt sein.");
  assert.ok(serviceRoleKey, "SUPABASE_SERVICE_ROLE_KEY muss für den aktivierten Live-Test gesetzt sein.");

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const userAuth = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const testSuffix = randomUUID().replaceAll("-", "");
  const testEmail = `cupcal-rpc-e2e-${testSuffix}@example.com`;
  const testPassword = randomUUID() + randomUUID();
  const directSourceHint = `cupcal-rpc-e2e-direct-${testSuffix}`;
  const directEventIds = [
    `epic:cupcalrpcdirect${testSuffix}:existing`,
    `epic:cupcalrpcdirect${testSuffix}:new1`,
    `epic:cupcalrpcdirect${testSuffix}:new2`,
  ];
  const makeHistory = (sourceHint, startDate, endDate) => ({
    admin_user_id: testUserId,
    admin_email: testEmail,
    source_hint: sourceHint,
    start_date: startDate,
    end_date: endDate,
    skipped_count: 0,
    skipped_warning_count: 0,
    skipped_past_count: 0,
    skipped_invalid_count: 0,
    skipped_cards: [],
  });
  let testUserId;
  let apiServer;
  let tempDir;
  const apiEventIds = [];

  try {
    const { data: createdUser, error: createUserError } = await admin.auth.admin.createUser({
      email: testEmail,
      password: testPassword,
      email_confirm: true,
    });
    assert.ifError(createUserError);
    assert.ok(createdUser.user, "Supabase muss den temporären Testnutzer anlegen.");
    testUserId = createdUser.user.id;

    const directEvents = directEventIds.map((id, index) => event({
      id,
      title: `RPC-Zähler Termin ${index + 1}`,
      start_time: new Date(Date.now() + (index + 3) * 86_400_000).toISOString(),
      end_time: new Date(Date.now() + (index + 3) * 86_400_000 + 3_600_000).toISOString(),
    }));
    const directRows = buildMhtEventUpsertRows(directEvents);
    const { data: directSeedCounts, error: directSeedError } = await admin.rpc("commit_mht_import", {
      p_events: [{ ...directRows[0], title: "Vorhandener RPC-Zähler Termin" }],
      p_history: makeHistory(`${directSourceHint}-seed`, "2026-11-15", "2026-11-15"),
    });
    assert.ifError(directSeedError);
    assert.deepEqual(directSeedCounts, { inserted_count: 1, updated_count: 0 });

    const { data: rpcCounts, error: rpcError } = await admin.rpc("commit_mht_import", {
      p_events: directRows,
      p_history: makeHistory(directSourceHint, "2026-11-15", "2026-11-17"),
    });
    assert.ifError(rpcError);
    assert.deepEqual(rpcCounts, { inserted_count: 2, updated_count: 1 });

    const targetDate = new Date(Date.now() + 2 * 86_400_000);
    const localDateParts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Europe/Berlin",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(targetDate);
    const getDatePart = (type) => localDateParts.find((part) => part.type === type)?.value;
    const importDate = `${getDatePart("year")}-${getDatePart("month")}-${getDatePart("day")}`;
    const headingDate = new Intl.DateTimeFormat("de-DE", {
      timeZone: "Europe/Berlin",
      day: "numeric",
      month: "long",
      year: "numeric",
    }).format(targetDate);
    const apiSlugs = [1, 2, 3].map((index) => `cupcalrpcapi${testSuffix}${index}`);
    apiEventIds.push(...apiSlugs.map((slug) => `epic:${slug}:Round${slug.at(-1)}`));
    const boundary = `CupCalRpcE2E${testSuffix}`;
    const sourceText = [
      "From: <Saved tournament schedule>",
      "Snapshot-Content-Location: https://www.fortnite.com/competitive/schedule?region=EU",
      `Date: ${new Date().toUTCString()}`,
      `Content-Type: multipart/related; boundary="${boundary}"`,
      "",
      `--${boundary}`,
      "Content-Type: text/html; charset=utf-8",
      "",
      "<!doctype html>",
      "<html><body>",
      `<h2>${headingDate}</h2>`,
      ...apiSlugs.flatMap((slug, index) => [
        `<a id="schedule-event-link-${slug}" href="https://www.fortnite.com/competitive/events/${slug}?round=Round${index + 1}"`,
        '  aria-label="19:00–20:00 Uhr - Battle Royale Solo Cash Cup">Battle Royale Solo Cash Cup</a>',
      ]),
      "</body></html>",
      `--${boundary}--`,
      "",
    ].join("\n");

    const parsedApiEvents = parseMhtSchedule(Buffer.from(sourceText, "utf8"), {
      timeZone: "Europe/Berlin",
    }).events;
    assert.equal(parsedApiEvents.length, 3, "Die Live-Importdatei muss genau drei Testtermine enthalten.");
    const apiRows = buildMhtEventUpsertRows(parsedApiEvents);
    const { data: apiSeedCounts, error: apiSeedError } = await admin.rpc("commit_mht_import", {
      p_events: [{ ...apiRows[0], title: "Vorhandener Admin-Import-Testtermin" }],
      p_history: makeHistory(`${directSourceHint}-api-seed`, importDate, importDate),
    });
    assert.ifError(apiSeedError);
    assert.deepEqual(apiSeedCounts, { inserted_count: 1, updated_count: 0 });

    const signIn = await userAuth.auth.signInWithPassword({
      email: testEmail,
      password: testPassword,
    });
    assert.ifError(signIn.error);
    assert.ok(signIn.data.session?.access_token, "Der temporäre Admin-Testnutzer muss sich anmelden können.");

    process.env["NODE_ENV"] = "production";
    process.env["SUPABASE_URL"] = supabaseUrl;
    process.env["SUPABASE_SERVICE_ROLE_KEY"] = serviceRoleKey;
    process.env["CUPCAL_IMPORT_ADMIN_EMAILS"] = testEmail;

    const loaded = await loadAdminImportApiApp();
    tempDir = loaded.tempDir;
    apiServer = loaded.app.listen(0, "127.0.0.1");
    await new Promise((resolve, reject) => {
      apiServer.once("error", reject);
      apiServer.once("listening", resolve);
    });

    const response = await fetch(
      `http://127.0.0.1:${apiServer.address().port}/api/v1/admin/events/import?confirmStaleSnapshot=true&startDate=${importDate}&endDate=${importDate}`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${signIn.data.session.access_token}`,
          "Content-Type": "text/plain; charset=utf-8",
          "Idempotency-Key": "live-mht-rpc-test-attempt",
        },
        body: sourceText,
      },
    );
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    ImportMhtScheduleResponse.parse(result);
    assert.deepEqual(result, {
      importedCount: 3,
      insertedCount: rpcCounts.inserted_count,
      updatedCount: rpcCounts.updated_count,
      skippedWarningCount: 0,
      skippedPastCount: 0,
      skippedInvalidCount: 0,
      skippedCount: 0,
    });

    const { data: apiHistory, error: historyError } = await admin
      .from("admin_import_history")
      .select("inserted_count, updated_count")
      .eq("admin_user_id", testUserId)
      .eq("source_hint", "www.fortnite.com")
      .eq("start_date", importDate)
      .eq("end_date", importDate)
      .order("imported_at", { ascending: false })
      .limit(1);
    assert.ifError(historyError);
    assert.deepEqual(apiHistory, [{
      inserted_count: result.insertedCount,
      updated_count: result.updatedCount,
    }]);
  } finally {
    if (apiServer?.listening) await closeServer(apiServer);
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
    for (const [key, value] of originalEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    const cleanupEventIds = [...directEventIds, ...apiEventIds];
    if (cleanupEventIds.length > 0) {
      const { error } = await admin.from("fortnite_events").delete().in("id", cleanupEventIds);
      assert.ifError(error);
    }
    if (testUserId) {
      const { error } = await admin.auth.admin.deleteUser(testUserId);
      assert.ifError(error);
    }
  }
});

test("ordnet Mitternacht und inklusive Datumsgrenzen an Berliner Zeitumstellungen richtig zu", async () => {
  const originalEnv = new Map(
    ["NODE_ENV", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "CUPCAL_IMPORT_ADMIN_EMAILS"]
      .map((key) => [key, process.env[key]]),
  );
  const sourceText = `From: <Saved tournament schedule>
Snapshot-Content-Location: https://www.fortnite.com/competitive/schedule?region=EU
Date: Sat, 27 Mar 2027 00:00:00 GMT
Content-Type: multipart/related; boundary="CupCalDateBoundaryTest"

--CupCalDateBoundaryTest
Content-Type: text/html; charset=utf-8

<!doctype html>
<html><body>
  <h2>27. März 2027</h2>
  <a id="schedule-event-link-before-midnight"
    href="https://www.fortnite.com/competitive/events/BeforeMidnight?round=Round"
    aria-label="23:30–00:15 Uhr - Battle Royale Solo Cash Cup">Battle Royale Solo Cash Cup</a>
  <h2>28. März 2027</h2>
  <a id="schedule-event-link-after-midnight"
    href="https://www.fortnite.com/competitive/events/AfterMidnight?round=Round"
    aria-label="00:30–00:45 Uhr - Battle Royale Solo Cash Cup">Battle Royale Solo Cash Cup</a>
  <a id="schedule-event-link-before-spring-jump"
    href="https://www.fortnite.com/competitive/events/BeforeSpringJump?round=Round"
    aria-label="01:30–01:45 Uhr - Battle Royale Solo Cash Cup">Battle Royale Solo Cash Cup</a>
  <a id="schedule-event-link-skipped-spring-hour"
    href="https://www.fortnite.com/competitive/events/SkippedSpringHour?round=Round"
    aria-label="02:30–02:45 Uhr - Battle Royale Solo Cash Cup">Battle Royale Solo Cash Cup (02:30)</a>
  <a id="schedule-event-link-after-spring-jump"
    href="https://www.fortnite.com/competitive/events/AfterSpringJump?round=Round"
    aria-label="03:30–03:45 Uhr - Battle Royale Solo Cash Cup">Battle Royale Solo Cash Cup</a>
  <h2>29. März 2027</h2>
  <a id="schedule-event-link-after-spring-day"
    href="https://www.fortnite.com/competitive/events/AfterSpringDay?round=Round"
    aria-label="00:30–00:45 Uhr - Battle Royale Solo Cash Cup">Battle Royale Solo Cash Cup</a>
  <h2>30. Oktober 2027</h2>
  <a id="schedule-event-link-before-fall-day"
    href="https://www.fortnite.com/competitive/events/BeforeFallDay?round=Round"
    aria-label="23:30–23:45 Uhr - Battle Royale Solo Cash Cup">Battle Royale Solo Cash Cup</a>
  <h2>31. Oktober 2027</h2>
  <a id="schedule-event-link-fall-midnight"
    href="https://www.fortnite.com/competitive/events/FallMidnight?round=Round"
    aria-label="00:30–00:45 Uhr - Battle Royale Solo Cash Cup">Battle Royale Solo Cash Cup</a>
  <a id="schedule-event-link-fall-repeated-hour"
    href="https://www.fortnite.com/competitive/events/FallRepeatedHour?round=Round"
    aria-label="02:30–02:45 Uhr - Battle Royale Solo Cash Cup">Battle Royale Solo Cash Cup</a>
  <a id="schedule-event-link-after-fall-jump"
    href="https://www.fortnite.com/competitive/events/AfterFallJump?round=Round"
    aria-label="03:30–03:45 Uhr - Battle Royale Solo Cash Cup">Battle Royale Solo Cash Cup</a>
  <h2>1. November 2027</h2>
  <a id="schedule-event-link-after-fall-day"
    href="https://www.fortnite.com/competitive/events/AfterFallDay?round=Round"
    aria-label="00:30–00:45 Uhr - Battle Royale Solo Cash Cup">Battle Royale Solo Cash Cup</a>
</body></html>
--CupCalDateBoundaryTest--
`;
  const committedImports = [];
  const fakeSupabase = createServer(async (request, response) => {
    response.setHeader("Content-Type", "application/json");
    if (request.url === "/auth/v1/user") {
      if (request.headers.authorization !== "Bearer date-boundary-test-token") {
        response.statusCode = 401;
        response.end(JSON.stringify({ message: "Invalid test session" }));
        return;
      }
      response.end(JSON.stringify({
        id: "date-boundary-test-user",
        email: "admin@cupcal.test",
      }));
      return;
    }
    if (request.url?.startsWith("/rest/v1/fortnite_events") && request.method === "GET") {
      response.end("[]");
      return;
    }
    if (request.url === "/rest/v1/rpc/commit_mht_import" && request.method === "POST") {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      committedImports.push(payload);
      response.end(JSON.stringify({
        inserted_count: payload.p_events.length,
        updated_count: 0,
      }));
      return;
    }
    response.statusCode = 404;
    response.end(JSON.stringify({ message: "Unexpected test request" }));
  });
  let apiServer;
  let tempDir;

  try {
    const fakeSupabaseUrl = await listen(fakeSupabase);
    process.env["NODE_ENV"] = "production";
    process.env["SUPABASE_URL"] = fakeSupabaseUrl;
    process.env["SUPABASE_SERVICE_ROLE_KEY"] = "test-service-role-key";
    process.env["CUPCAL_IMPORT_ADMIN_EMAILS"] = "admin@cupcal.test";

    const loaded = await loadAdminImportApiApp();
    tempDir = loaded.tempDir;
    apiServer = loaded.app.listen(0, "127.0.0.1");
    await new Promise((resolve, reject) => {
      apiServer.once("error", reject);
      apiServer.once("listening", resolve);
    });

    const previewFor = async (startDate, endDate) => {
      const query = new URLSearchParams({ startDate, endDate });
      const response = await fetch(
        `http://127.0.0.1:${apiServer.address().port}/api/v1/admin/events/import/preview?${query}`,
        {
          method: "POST",
          headers: {
            Authorization: "Bearer date-boundary-test-token",
            "Content-Type": "text/plain; charset=utf-8",
          },
          body: sourceText,
        },
      );
      const result = await response.json();
      assert.equal(response.status, 200, JSON.stringify(result));
      assert.equal(result.timeZone, "Europe/Berlin");
      return result;
    };
    const eventIds = (preview) => preview.events.map(({ id }) => id);
    const importFor = async (startDate, endDate) => {
      const query = new URLSearchParams({
        startDate,
        endDate,
        confirmStaleSnapshot: "true",
      });
      const response = await fetch(
        `http://127.0.0.1:${apiServer.address().port}/api/v1/admin/events/import?${query}`,
        {
          method: "POST",
          headers: {
            Authorization: "Bearer date-boundary-test-token",
            "Content-Type": "text/plain; charset=utf-8",
            "Idempotency-Key": `date-boundary-${startDate}`,
          },
          body: sourceText,
        },
      );
      const result = await response.json();
      assert.equal(response.status, 200, JSON.stringify(result));
      return result;
    };
    const eventDateInBerlin = (value) => {
      const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Europe/Berlin",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).formatToParts(new Date(value));
      const part = (type) => parts.find((item) => item.type === type)?.value ?? "";
      return `${part("year")}-${part("month")}-${part("day")}`;
    };

    const march27 = await previewFor("2027-03-27", "2027-03-27");
    assert.deepEqual(eventIds(march27), ["epic:BeforeMidnight:Round"]);

    const march28 = await previewFor("2027-03-28", "2027-03-28");
    assert.deepEqual(eventIds(march28), [
      "epic:AfterMidnight:Round",
      "epic:BeforeSpringJump:Round",
      "epic:AfterSpringJump:Round",
    ]);
    assert.equal(march28.invalidCount, 1);
    assert.deepEqual(march28.issues, [{
      id: null,
      title: "Battle Royale Solo Cash Cup (02:30)",
      errors: [
        "Die lokale Uhrzeit 02:30 existiert am 28.03.2027 in Europe/Berlin wegen der Zeitumstellung nicht.",
      ],
    }]);

    const springRange = await previewFor("2027-03-28", "2027-03-29");
    assert.deepEqual(eventIds(springRange), [
      "epic:AfterMidnight:Round",
      "epic:BeforeSpringJump:Round",
      "epic:AfterSpringJump:Round",
      "epic:AfterSpringDay:Round",
    ]);
    assert.equal(springRange.startDate, "2027-03-28");
    assert.equal(springRange.endDate, "2027-03-29");

    const fallRange = await previewFor("2027-10-31", "2027-11-01");
    assert.deepEqual(eventIds(fallRange), [
      "epic:FallMidnight:Round",
      "epic:FallRepeatedHour:Round",
      "epic:AfterFallJump:Round",
      "epic:AfterFallDay:Round",
    ]);
    assert.equal(fallRange.startDate, "2027-10-31");
    assert.equal(fallRange.endDate, "2027-11-01");

    const springImport = await importFor("2027-03-28", "2027-03-29");
    const fallImport = await importFor("2027-10-31", "2027-11-01");
    assert.equal(committedImports.length, 2, "Beide Zeitumstellungszeiträume müssen gespeichert werden.");

    for (const [range, preview, result, commit] of [
      ["2027-03-28/2027-03-29", springRange, springImport, committedImports[0]],
      ["2027-10-31/2027-11-01", fallRange, fallImport, committedImports[1]],
    ]) {
      const [startDate, endDate] = range.split("/");
      const savedRows = commit.p_events;
      const savedIds = savedRows.map(({ id }) => id);

      assert.equal(result.importedCount, eventIds(preview).length);
      assert.deepEqual(savedIds, eventIds(preview), `${range}: gespeicherte IDs müssen der Vorschau entsprechen.`);
      assert.ok(
        savedRows.every(({ start_time }) => {
          const localDate = eventDateInBerlin(start_time);
          return localDate >= startDate && localDate <= endDate;
        }),
        `${range}: der Import darf keine Termine außerhalb der inklusiven Berliner Kalendertage speichern.`,
      );
      assert.equal(commit.p_history.start_date, startDate);
      assert.equal(commit.p_history.end_date, endDate);
    }
  } finally {
    if (apiServer?.listening) await closeServer(apiServer);
    if (fakeSupabase.listening) await closeServer(fakeSupabase);
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
    for (const [key, value] of originalEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("weist Dateien ohne importierbare Termine zurück und speichert weder Termine noch Historie", async () => {
  const originalEnv = new Map(
    ["NODE_ENV", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "CUPCAL_IMPORT_ADMIN_EMAILS"]
      .map((key) => [key, process.env[key]]),
  );
  const fixturePath = new URL("../../scripts/fixtures/real-schedule-format-sample.mht", import.meta.url);
  const sourceText = await readFile(fixturePath, "utf8");
  let eventUpsertCalls = 0;
  let importCommitCalls = 0;
  let historyWriteCalls = 0;
  const fakeSupabase = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    response.setHeader("Content-Type", "application/json");

    if (request.url === "/auth/v1/user") {
      if (request.headers.authorization !== "Bearer no-importable-events-token") {
        response.statusCode = 401;
        response.end(JSON.stringify({ message: "Invalid test session" }));
        return;
      }
      response.end(JSON.stringify({
        id: "no-importable-events-test-user",
        email: "admin@cupcal.test",
      }));
      return;
    }

    if (request.url?.startsWith("/rest/v1/fortnite_events")) {
      if (request.method === "GET") {
        response.end("[]");
        return;
      }
      eventUpsertCalls += 1;
      response.statusCode = 201;
      response.end("[]");
      return;
    }

    if (request.url === "/rest/v1/rpc/commit_mht_import") {
      importCommitCalls += 1;
      response.statusCode = 200;
      response.end("null");
      return;
    }

    if (request.url?.startsWith("/rest/v1/admin_import_history")) {
      if (request.method === "POST") historyWriteCalls += 1;
      response.statusCode = 201;
      response.end("");
      return;
    }

    response.statusCode = 404;
    response.end(JSON.stringify({ message: "Unexpected test request" }));
  });
  let apiServer;
  let tempDir;

  try {
    const fakeSupabaseUrl = await listen(fakeSupabase);
    process.env["NODE_ENV"] = "production";
    process.env["SUPABASE_URL"] = fakeSupabaseUrl;
    process.env["SUPABASE_SERVICE_ROLE_KEY"] = "test-service-role-key";
    process.env["CUPCAL_IMPORT_ADMIN_EMAILS"] = "admin@cupcal.test";

    const loaded = await loadAdminImportApiApp({ markAllEventsAsWarnings: true });
    tempDir = loaded.tempDir;
    apiServer = loaded.app.listen(0, "127.0.0.1");
    await new Promise((resolve, reject) => {
      apiServer.once("error", reject);
      apiServer.once("listening", resolve);
    });

    const response = await fetch(
      `http://127.0.0.1:${apiServer.address().port}/api/v1/admin/events/import`,
      {
        method: "POST",
        headers: {
          Authorization: "Bearer no-importable-events-token",
          "Content-Type": "text/plain; charset=utf-8",
          "Idempotency-Key": "no-importable-events-attempt",
        },
        body: sourceText,
      },
    );
    const result = await response.json();

    assert.equal(response.status, 400);
    assert.deepEqual(result, {
      error: "Im ausgewählten Zeitraum gibt es keine importierbaren Termine.",
    });
    assert.equal(eventUpsertCalls, 0, "Es wurden keine Termine gespeichert.");
    assert.equal(importCommitCalls, 0, "Der transaktionale Import wurde nicht aufgerufen.");
    assert.equal(historyWriteCalls, 0, "Es wurde kein Historieneintrag gespeichert.");
  } finally {
    if (apiServer?.listening) await closeServer(apiServer);
    if (fakeSupabase.listening) await closeServer(fakeSupabase);
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
    for (const [key, value] of originalEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("schützt die Importhistorie vor nicht angemeldeten und nicht freigegebenen Konten", async () => {
  const originalEnv = new Map(
    ["NODE_ENV", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "CUPCAL_IMPORT_ADMIN_EMAILS"]
      .map((key) => [key, process.env[key]]),
  );
  let historyRequestCount = 0;
  const appliedHistoryFilters = [];
  const requestedHistoryLimits = [];
  const historyEntries = [{
    id: 7,
    imported_at: "2026-11-14T12:00:00.000Z",
    admin_user_id: "2d81b842-8d9c-4de3-8411-6787a91e68e9",
    admin_email: "admin@cupcal.test",
    source_hint: "www.fortnite.com",
    start_date: "2026-11-12",
    end_date: "2026-11-18",
    inserted_count: 2,
    updated_count: 1,
    skipped_count: 3,
    skipped_warning_count: 1,
    skipped_past_count: 1,
    skipped_invalid_count: 1,
    skipped_cards: [{ id: "epic:history", title: "Historischer Cup", reason: "Prüfung erforderlich" }],
  }, {
    id: 6,
    imported_at: "2026-11-13T12:00:00.000Z",
    admin_user_id: "2d81b842-8d9c-4de3-8411-6787a91e68e9",
    admin_email: "admin@cupcal.test",
    source_hint: null,
    start_date: null,
    end_date: null,
    inserted_count: 1,
    updated_count: 0,
    skipped_count: 1,
    skipped_warning_count: null,
    skipped_past_count: null,
    skipped_invalid_count: null,
    skipped_cards: [{ id: null, title: null, reason: "Älterer Eintrag ohne Termindetails" }],
  }];
  const fakeSupabase = createServer((request, response) => {
    response.setHeader("Content-Type", "application/json");
    if (request.url === "/auth/v1/user") {
      const usersByToken = {
        "authorized-admin-token": {
          id: "2d81b842-8d9c-4de3-8411-6787a91e68e9",
          email: "admin@cupcal.test",
        },
        "ordinary-account-token": {
          id: "ordinary-user",
          email: "member@cupcal.test",
        },
      };
      const token = request.headers.authorization?.replace(/^Bearer\s+/i, "");
      const user = usersByToken[token];
      if (!user) {
        response.statusCode = 401;
        response.end(JSON.stringify({ message: "Invalid test session" }));
        return;
      }
      response.end(JSON.stringify(user));
      return;
    }

    if (request.url?.startsWith("/rest/v1/admin_import_history") && request.method === "GET") {
      historyRequestCount += 1;
      const url = new URL(request.url, "http://supabase.test");
      requestedHistoryLimits.push(url.searchParams.get("limit"));
      const startConstraint = url.searchParams.get("start_date");
      const endConstraint = url.searchParams.get("end_date");
      let matchingEntries = historyEntries;
      if (startConstraint && endConstraint) {
        const filterEnd = startConstraint.replace(/^lte\./, "");
        const filterStart = endConstraint.replace(/^gte\./, "");
        appliedHistoryFilters.push({ filterStart, filterEnd });
        matchingEntries = historyEntries.filter((entry) =>
          entry.start_date !== null
          && entry.end_date !== null
          && entry.start_date <= filterEnd
          && entry.end_date >= filterStart,
        );
      }
      response.end(JSON.stringify(matchingEntries));
      return;
    }

    response.statusCode = 404;
    response.end(JSON.stringify({ message: "Unexpected test request" }));
  });
  let apiServer;
  let tempDir;

  try {
    const fakeSupabaseUrl = await listen(fakeSupabase);
    process.env["NODE_ENV"] = "production";
    process.env["SUPABASE_URL"] = fakeSupabaseUrl;
    process.env["SUPABASE_SERVICE_ROLE_KEY"] = "test-service-role-key";
    process.env["CUPCAL_IMPORT_ADMIN_EMAILS"] = "admin@cupcal.test";

    const loaded = await loadAdminImportApiApp();
    tempDir = loaded.tempDir;
    apiServer = loaded.app.listen(0, "127.0.0.1");
    await new Promise((resolve, reject) => {
      apiServer.once("error", reject);
      apiServer.once("listening", resolve);
    });

    const historyUrl =
      `http://127.0.0.1:${apiServer.address().port}/api/v1/admin/events/import/history`;
    const anonymousResponse = await fetch(historyUrl);
    const anonymousResult = await anonymousResponse.json();
    assert.equal(anonymousResponse.status, 401);
    assert.equal("entries" in anonymousResult, false);
    assert.doesNotMatch(JSON.stringify(anonymousResult), /admin@cupcal\.test|www\.fortnite\.com/);

    const ordinaryResponse = await fetch(historyUrl, {
      headers: { Authorization: "Bearer ordinary-account-token" },
    });
    const ordinaryResult = await ordinaryResponse.json();
    assert.equal(ordinaryResponse.status, 403);
    assert.equal("entries" in ordinaryResult, false);
    assert.doesNotMatch(JSON.stringify(ordinaryResult), /admin@cupcal\.test|www\.fortnite\.com/);
    assert.equal(historyRequestCount, 0);

    const adminResponse = await fetch(historyUrl, {
      headers: { Authorization: "Bearer authorized-admin-token" },
    });
    assert.equal(adminResponse.status, 200);
    assert.deepEqual(requestedHistoryLimits, [String(MHT_IMPORT_HISTORY_LIMIT)]);
    assert.equal(adminResponse.headers.get("cache-control"), "no-store");
    const adminResult = await adminResponse.json();
    assert.deepEqual(adminResult, {
      entries: [{
        id: 7,
        importedAt: "2026-11-14T12:00:00.000Z",
        adminUserId: "2d81b842-8d9c-4de3-8411-6787a91e68e9",
        adminEmail: "admin@cupcal.test",
        sourceHint: "www.fortnite.com",
        startDate: "2026-11-12",
        endDate: "2026-11-18",
        insertedCount: 2,
        updatedCount: 1,
        skippedCount: 3,
        skippedWarningCount: 1,
        skippedPastCount: 1,
        skippedInvalidCount: 1,
        skippedCards: [{ id: "epic:history", title: "Historischer Cup", reason: "Prüfung erforderlich" }],
      }, {
        id: 6,
        importedAt: "2026-11-13T12:00:00.000Z",
        adminUserId: "2d81b842-8d9c-4de3-8411-6787a91e68e9",
        adminEmail: "admin@cupcal.test",
        sourceHint: null,
        startDate: null,
        endDate: null,
        insertedCount: 1,
        updatedCount: 0,
        skippedCount: 1,
        skippedWarningCount: null,
        skippedPastCount: null,
        skippedInvalidCount: null,
        skippedCards: [{ id: null, title: null, reason: "Älterer Eintrag ohne Termindetails" }],
      }],
    });
    const parsedHistory = GetAdminImportHistoryResponse.parse(adminResult);
    assert.equal(parsedHistory.entries.length, 2);
    assert.ok(parsedHistory.entries[0].importedAt instanceof Date);
    assert.equal(parsedHistory.entries[1].sourceHint, null);
    assert.equal(parsedHistory.entries[1].skippedWarningCount, null);
    assert.deepEqual(parsedHistory.entries[1].skippedCards, [{
      id: null,
      title: null,
      reason: "Älterer Eintrag ohne Termindetails",
    }]);
    assert.equal(historyRequestCount, 1);

    const boundaryResponse = await fetch(
      `${historyUrl}?startDate=2026-11-18&endDate=2026-11-18`,
      { headers: { Authorization: "Bearer authorized-admin-token" } },
    );
    assert.equal(boundaryResponse.status, 200);
    assert.deepEqual(requestedHistoryLimits, [
      String(MHT_IMPORT_HISTORY_LIMIT),
      String(MHT_IMPORT_HISTORY_LIMIT),
    ]);
    const boundaryResult = await boundaryResponse.json();
    assert.deepEqual(boundaryResult.entries.map(({ id }) => id), [7]);
    assert.equal(boundaryResult.entries[0].startDate, "2026-11-12");
    assert.equal(boundaryResult.entries[0].endDate, "2026-11-18");
    assert.deepEqual(appliedHistoryFilters, [{
      filterStart: "2026-11-18",
      filterEnd: "2026-11-18",
    }]);
    assert.equal(historyRequestCount, 2);

    const incompleteRangeResponse = await fetch(
      `${historyUrl}?startDate=2026-11-18`,
      { headers: { Authorization: "Bearer authorized-admin-token" } },
    );
    assert.equal(incompleteRangeResponse.status, 400);
    assert.match((await incompleteRangeResponse.json()).error, /gemeinsam angegeben/);
    const invalidDateResponse = await fetch(
      `${historyUrl}?startDate=2026-02-30&endDate=2026-03-01`,
      { headers: { Authorization: "Bearer authorized-admin-token" } },
    );
    assert.equal(invalidDateResponse.status, 400);
    assert.match((await invalidDateResponse.json()).error, /Datum ist ungültig/);
    assert.equal(historyRequestCount, 2);

    historyEntries.splice(0);
    const emptyHistoryResponse = await fetch(historyUrl, {
      headers: { Authorization: "Bearer authorized-admin-token" },
    });
    assert.equal(emptyHistoryResponse.status, 200);
    const emptyHistoryResult = await emptyHistoryResponse.json();
    assert.deepEqual(emptyHistoryResult, { entries: [] });
    assert.deepEqual(
      GetAdminImportHistoryResponse.parse(emptyHistoryResult),
      { entries: [] },
    );
    assert.equal(historyRequestCount, 3);
  } finally {
    if (apiServer?.listening) await closeServer(apiServer);
    if (fakeSupabase.listening) await closeServer(fakeSupabase);
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
    for (const [key, value] of originalEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("meldet Ausfälle und fehlerhafte Importhistorie-Antworten sicher und unverändert", async () => {
  const originalEnv = new Map(
    ["NODE_ENV", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "CUPCAL_IMPORT_ADMIN_EMAILS"]
      .map((key) => [key, process.env[key]]),
  );
  const historyAdminId = "2d81b842-8d9c-4de3-8411-6787a91e68e9";
  const historyEntries = [{
    id: 12,
    imported_at: "2026-11-15T12:00:00.000Z",
    admin_user_id: historyAdminId,
    admin_email: "admin@cupcal.test",
    source_hint: "www.fortnite.com",
    start_date: "2026-11-15",
    end_date: "2026-11-15",
    inserted_count: 2,
    updated_count: 0,
    skipped_count: 0,
    skipped_cards: [],
  }];
  let historyUnavailable = true;
  let historyHangs = true;
  let historyMalformed = false;
  let historyUnexpectedShape = false;
  let historyInvalidAdminId = false;
  let historyInvalidTimestamp = false;
  let historyReadCount = 0;
  let historyMutationCount = 0;
  const fakeSupabase = createServer((request, response) => {
    response.setHeader("Content-Type", "application/json");
    if (request.url === "/auth/v1/user") {
      response.end(JSON.stringify({
        id: historyAdminId,
        email: "admin@cupcal.test",
      }));
      return;
    }

    if (request.url?.startsWith("/rest/v1/admin_import_history")) {
      if (request.method === "GET") {
        historyReadCount += 1;
        if (historyHangs) return;
        if (historyUnavailable) {
          response.statusCode = 500;
          response.end(JSON.stringify({
            message: "secret-looking-key=must-not-escape; relation admin_import_history failed",
            details: "postgres://internal-db.example/private",
          }));
          return;
        }
        if (historyMalformed) {
          const { updated_count: _updatedCount, ...incompleteEntry } = historyEntries[0];
          response.end(JSON.stringify([incompleteEntry]));
          return;
        }
        if (historyUnexpectedShape) {
          response.end(JSON.stringify({ entries: historyEntries }));
          return;
        }
        if (historyInvalidAdminId || historyInvalidTimestamp) {
          response.end(JSON.stringify(historyEntries.map((entry) => ({
            ...entry,
            ...(historyInvalidAdminId ? { admin_user_id: "not-a-uuid" } : {}),
            ...(historyInvalidTimestamp ? { imported_at: "not-a-timestamp" } : {}),
          }))));
          return;
        }
        response.end(JSON.stringify(historyEntries));
        return;
      }

      historyMutationCount += 1;
      response.statusCode = 405;
      response.end(JSON.stringify({ message: "History mutations are not expected" }));
      return;
    }

    response.statusCode = 404;
    response.end(JSON.stringify({ message: "Unexpected test request" }));
  });
  let apiServer;
  let tempDir;

  try {
    const fakeSupabaseUrl = await listen(fakeSupabase);
    process.env["NODE_ENV"] = "production";
    process.env["SUPABASE_URL"] = fakeSupabaseUrl;
    process.env["SUPABASE_SERVICE_ROLE_KEY"] = "test-service-role-key";
    process.env["CUPCAL_IMPORT_ADMIN_EMAILS"] = "admin@cupcal.test";

    const loaded = await loadAdminImportApiApp({ historyQueryTimeoutMs: 100 });
    tempDir = loaded.tempDir;
    apiServer = loaded.app.listen(0, "127.0.0.1");
    await new Promise((resolve, reject) => {
      apiServer.once("error", reject);
      apiServer.once("listening", resolve);
    });

    const historyUrl =
      `http://127.0.0.1:${apiServer.address().port}/api/v1/admin/events/import/history`;
    const headers = { Authorization: "Bearer authorized-admin-token" };
    const timeoutStartedAt = performance.now();
    const timeoutResponse = await fetch(historyUrl, {
      headers,
      signal: AbortSignal.timeout(2_500),
    });
    const timeoutBody = await timeoutResponse.text();
    assert.equal(timeoutResponse.status, 503);
    assert.deepEqual(JSON.parse(timeoutBody), {
      error: "Die Importhistorie kann gerade nicht geladen werden.",
    });
    assert.doesNotMatch(
      timeoutBody,
      /TimeoutError|AbortError|secret-looking-key|admin_import_history failed|postgres:\/\/|internal-db\.example|private/i,
    );
    assert.ok(
      performance.now() - timeoutStartedAt < 1_500,
      "Eine unbeantwortete Datenbankabfrage muss vor der Schutzfrist des API-Aufrufs beendet werden.",
    );
    assert.equal(historyReadCount, 1);
    assert.equal(historyMutationCount, 0);
    assert.deepEqual(historyEntries.map(({ id }) => id), [12]);

    historyHangs = false;
    const failedResponse = await fetch(historyUrl, { headers });
    const failedBody = await failedResponse.text();

    assert.equal(failedResponse.status, 503);
    assert.deepEqual(JSON.parse(failedBody), {
      error: "Die Importhistorie kann gerade nicht geladen werden.",
    });
    assert.doesNotMatch(
      failedBody,
      /secret-looking-key|admin_import_history failed|postgres:\/\/|internal-db\.example|private/i,
    );
    assert.equal(historyMutationCount, 0, "Der fehlgeschlagene Lesezugriff löste keine Änderung aus.");
    assert.deepEqual(historyEntries.map(({ id }) => id), [12]);

    historyUnavailable = false;
    historyMalformed = true;
    const incompleteResponse = await fetch(historyUrl, { headers });
    const incompleteBody = await incompleteResponse.text();
    assert.equal(incompleteResponse.status, 503);
    assert.deepEqual(JSON.parse(incompleteBody), {
      error: "Die Importhistorie kann gerade nicht geladen werden.",
    });
    assert.doesNotMatch(
      incompleteBody,
      /updated_count|admin_import_history|postgres:\/\/|internal-db\.example|private/i,
    );
    assert.equal(historyMutationCount, 0);
    assert.deepEqual(historyEntries.map(({ id }) => id), [12]);

    historyMalformed = false;
    historyUnexpectedShape = true;
    const unexpectedShapeResponse = await fetch(historyUrl, { headers });
    const unexpectedShapeBody = await unexpectedShapeResponse.text();
    assert.equal(unexpectedShapeResponse.status, 503);
    assert.deepEqual(JSON.parse(unexpectedShapeBody), {
      error: "Die Importhistorie kann gerade nicht geladen werden.",
    });
    assert.doesNotMatch(
      unexpectedShapeBody,
      /admin_user_id|adminEmail|admin_import_history|postgres:\/\/|internal-db\.example|private/i,
    );
    assert.equal(historyMutationCount, 0);
    assert.deepEqual(historyEntries.map(({ id }) => id), [12]);

    historyUnexpectedShape = false;
    historyInvalidAdminId = true;
    const invalidAdminIdResponse = await fetch(historyUrl, { headers });
    const invalidAdminIdBody = await invalidAdminIdResponse.text();
    assert.equal(invalidAdminIdResponse.status, 503);
    assert.deepEqual(JSON.parse(invalidAdminIdBody), {
      error: "Die Importhistorie kann gerade nicht geladen werden.",
    });
    assert.doesNotMatch(
      invalidAdminIdBody,
      /not-a-uuid|admin_user_id|admin@cupcal\.test|admin_import_history|postgres:\/\/|private/i,
    );
    assert.equal(historyMutationCount, 0);

    historyInvalidAdminId = false;
    historyInvalidTimestamp = true;
    const invalidTimestampResponse = await fetch(historyUrl, { headers });
    const invalidTimestampBody = await invalidTimestampResponse.text();
    assert.equal(invalidTimestampResponse.status, 503);
    assert.deepEqual(JSON.parse(invalidTimestampBody), {
      error: "Die Importhistorie kann gerade nicht geladen werden.",
    });
    assert.doesNotMatch(
      invalidTimestampBody,
      /not-a-timestamp|imported_at|admin@cupcal\.test|admin_import_history|postgres:\/\/|private/i,
    );
    assert.equal(historyMutationCount, 0);

    historyInvalidTimestamp = false;
    const recoveredResponse = await fetch(historyUrl, { headers });
    assert.equal(recoveredResponse.status, 200);
    const recoveredBody = await recoveredResponse.json();
    assert.equal(recoveredBody.entries.length, 1);
    assert.equal(recoveredBody.entries[0].id, 12);
    assert.equal(recoveredBody.entries[0].adminEmail, "admin@cupcal.test");
    assert.deepEqual(recoveredBody.entries[0], {
      id: 12,
      importedAt: "2026-11-15T12:00:00.000Z",
      adminUserId: historyAdminId,
      adminEmail: "admin@cupcal.test",
      sourceHint: "www.fortnite.com",
      startDate: "2026-11-15",
      endDate: "2026-11-15",
      insertedCount: 2,
      updatedCount: 0,
      skippedCount: 0,
      skippedWarningCount: null,
      skippedPastCount: null,
      skippedInvalidCount: null,
      skippedCards: [],
    });
    assert.equal(historyReadCount, 7);
    assert.equal(historyMutationCount, 0);
    assert.deepEqual(historyEntries.map(({ id }) => id), [12]);
  } finally {
    if (apiServer?.listening) await closeServer(apiServer);
    if (fakeSupabase.listening) await closeServer(fakeSupabase);
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
    for (const [key, value] of originalEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("gibt nur die jeweils geänderte bisherige Zeit zurück", () => {
  const imported = event();
  const existing = {
    title: imported.title,
    game_mode: imported.game_mode,
    game_ruleset: imported.game_ruleset,
    tournament_series: imported.tournament_series,
    team_format: imported.team_format,
    tournament_type: imported.tournament_type,
    category: imported.category,
    start_time: "2026-11-12T17:00:00.000Z",
    end_time: "2026-11-12T20:00:00.000Z",
  };
  assert.deepEqual(getMhtEventChanges(imported, existing), {
    previousTitle: null,
    previousGameMode: null,
    previousGameRuleset: null,
    previousTournamentSeries: null,
    previousTeamFormat: null,
    previousTournamentType: null,
    previousCategory: null,
    previousStartTime: "2026-11-12T17:00:00.000Z",
    previousEndTime: null,
  });

  assert.deepEqual(getMhtEventChanges(imported, {
    ...existing,
    start_time: "2026-11-12T18:00:00.000Z",
    end_time: "2026-11-12T21:00:00.000Z",
  }), {
    previousTitle: null,
    previousGameMode: null,
    previousGameRuleset: null,
    previousTournamentSeries: null,
    previousTeamFormat: null,
    previousTournamentType: null,
    previousCategory: null,
    previousStartTime: null,
    previousEndTime: "2026-11-12T21:00:00.000Z",
  });
});

test("upsert payload uses the stable event/round id and updates classified fields only", () => {
  const [row] = buildMhtEventUpsertRows([event()]);

  assert.equal(row.id, "epic:cup:round-1");
  assert.equal(row.category, "Turnier");
  assert.equal(row.team_format, "Solo");
  assert.equal("is_featured" in row, false);
  assert.equal("custom_admin_note" in row, false);
  assert.equal("description" in row, false);
  assert.ok(Number.isFinite(Date.parse(row.updated_at)));
});

test("upsert excludes events with unresolved mapping warnings", () => {
  assert.deepEqual(
    buildMhtEventUpsertRows([event({ review_warnings: ["Spielformat prüfen"] })]),
    [],
  );
});

test("speichert ICS-Termine mit markierten Standardwerten, aber nicht deren Prüfhinweise", () => {
  const [row] = buildMhtEventUpsertRows([event({
    team_format: "Squads",
    review_warnings: [],
    review_notes: ["Spielformat nicht erkennbar; Standardwert „Squads“ wurde gesetzt."],
  })]);

  assert.equal(row.team_format, "Squads");
  assert.equal("review_notes" in row, false);
});

test("writes approved rows with conflict handling and never performs deletion", async () => {
  let call;
  const admin = {
    from(table) {
      assert.equal(table, "fortnite_events");
      return {
        async upsert(rows, options) {
          call = { rows, options };
          return { error: null };
        },
      };
    },
  };

  await upsertMhtEvents([event()], admin);

  assert.deepEqual(call.options, { onConflict: "id", defaultToNull: false });
  assert.equal(call.rows.length, 1);
});

test("rejects duplicate event ids before calling the Supabase upsert", async () => {
  let upsertCalls = 0;
  const admin = {
    from() {
      return {
        async upsert() {
          upsertCalls += 1;
          return { error: null };
        },
      };
    },
  };

  await assert.rejects(
    upsertMhtEvents([
      event(),
      event({ title: "Zweite Karte mit derselben Kennung" }),
    ], admin),
    MhtImportDuplicateEventError,
  );
  assert.equal(upsertCalls, 0, "Doppelte Kennungen dürfen den Datenbank-Upsert nicht erreichen.");
});

test("hides database error details from the caller", async () => {
  const admin = {
    from() {
      return {
        async upsert() {
          return { error: new Error("secret-looking-key=must-not-escape") };
        },
      };
    },
  };

  await assert.rejects(
    upsertMhtEvents([event()], admin),
    (error) => {
      assert.equal(error.message, "Die geprüften Termine konnten nicht gespeichert werden.");
      assert.equal(error.cause, undefined);
      return true;
    },
  );
});

test("erfordert die neue Datenbankmigration statt neue Metadaten still zu verwerfen", async () => {
  const admin = {
    from() {
      return {
        async upsert() {
          return {
            error: {
              code: "42703",
              message: "column fortnite_events.tournament_series does not exist",
            },
          };
        },
      };
    },
  };

  await assert.rejects(
    upsertMhtEvents([event()], admin),
    EventMetadataMigrationRequiredError,
  );
});

test("speichert Termine und Verlauf über einen gemeinsamen Datenbankaufruf", async () => {
  let call;
  const admin = {
    async rpc(name, args) {
      call = { name, args };
      return {
        data: { inserted_count: 0, updated_count: 1 },
        error: null,
      };
    },
  };
  const history = {
    adminUserId: "2d81b842-8d9c-4de3-8411-6787a91e68e9",
    adminEmail: "admin@example.org",
    sourceHint: "fortnite.com",
    startDate: "2026-11-12",
    endDate: "2026-11-18",
    insertedCount: 1,
    updatedCount: 0,
    skippedCount: 2,
    skippedWarningCount: 1,
    skippedPastCount: 1,
    skippedInvalidCount: 0,
    skippedCards: [{ id: "epic:ignored", title: "Ignorierter Termin", reason: "Zuordnung prüfen" }],
  };

  const committed = await commitMhtImport([event()], history, admin);

  assert.deepEqual(committed, { insertedCount: 0, updatedCount: 1 });
  assert.equal(call.name, "commit_mht_import");
  assert.deepEqual(call.args.p_events.map((row) => row.id), ["epic:cup:round-1"]);
  assert.deepEqual(call.args.p_history, {
    admin_user_id: history.adminUserId,
    admin_email: history.adminEmail,
    source_hint: history.sourceHint,
    start_date: history.startDate,
    end_date: history.endDate,
    skipped_count: 2,
    skipped_warning_count: 1,
    skipped_past_count: 1,
    skipped_invalid_count: 0,
    skipped_cards: [{ id: "epic:ignored", title: "Ignorierter Termin", reason: "Zuordnung prüfen" }],
  });
});

test("meldet einen fehlgeschlagenen gemeinsamen Import ohne Datenbankdetails", async () => {
  const admin = {
    async rpc() {
      return { error: new Error("secret-looking-key=must-not-escape") };
    },
  };

  await assert.rejects(commitMhtImport([event()], {
    adminUserId: "2d81b842-8d9c-4de3-8411-6787a91e68e9",
    adminEmail: "admin@example.org",
    sourceHint: null,
    startDate: "2026-11-12",
    endDate: "2026-11-12",
    insertedCount: 1,
    updatedCount: 0,
    skippedCount: 0,
    skippedWarningCount: 0,
    skippedPastCount: 0,
    skippedInvalidCount: 0,
    skippedCards: [],
  }, admin), MhtImportTransactionError);
});

test("records only approved import metadata and never stores uploaded content", async () => {
  let inserted;
  const admin = {
    from(table) {
      assert.equal(table, "admin_import_history");
      return {
        async insert(row) {
          inserted = row;
          return { error: null };
        },
      };
    },
  };

  await recordMhtImportHistory({
    adminUserId: "2d81b842-8d9c-4de3-8411-6787a91e68e9",
    adminEmail: "admin@example.org",
    sourceHint: "fortnite.com",
    startDate: "2026-11-10",
    endDate: "2026-11-20",
    insertedCount: 2,
    updatedCount: 1,
    skippedCount: 4,
    skippedWarningCount: 2,
    skippedPastCount: 1,
    skippedInvalidCount: 1,
    skippedCards: [{ id: "epic:ignored", title: "Ignorierter Termin", reason: "Zuordnung prüfen" }],
  }, admin);

  assert.deepEqual(inserted, {
    admin_user_id: "2d81b842-8d9c-4de3-8411-6787a91e68e9",
    admin_email: "admin@example.org",
    source_hint: "fortnite.com",
    start_date: "2026-11-10",
    end_date: "2026-11-20",
    inserted_count: 2,
    updated_count: 1,
    skipped_count: 4,
    skipped_warning_count: 2,
    skipped_past_count: 1,
    skipped_invalid_count: 1,
    skipped_cards: [{ id: "epic:ignored", title: "Ignorierter Termin", reason: "Zuordnung prüfen" }],
  });
  assert.equal("file_content" in inserted, false);
  assert.equal("service_role_key" in inserted, false);
});

test("marks an import-history write failure without exposing database details", async () => {
  const admin = {
    from() {
      return {
        async insert() {
          return { error: new Error("secret-looking-key=must-not-escape") };
        },
      };
    },
  };

  await assert.rejects(
    recordMhtImportHistory({
      adminUserId: "2d81b842-8d9c-4de3-8411-6787a91e68e9",
      adminEmail: "admin@example.org",
      sourceHint: "fortnite.com",
      startDate: "2026-11-10",
      endDate: "2026-11-20",
      insertedCount: 2,
      updatedCount: 1,
      skippedCount: 4,
      skippedWarningCount: 2,
      skippedPastCount: 1,
      skippedInvalidCount: 1,
      skippedCards: [],
    }, admin),
    (error) => {
      assert.equal(error.name, "ImportHistoryWriteError");
      assert.equal(error.message, "Der Import wurde gespeichert, aber die Historie konnte nicht geschrieben werden.");
      assert.equal(error.cause, undefined);
      return true;
    },
  );
});

test("lists recent imports without returning unselected database fields", async () => {
  const result = [{
    id: 1,
    imported_at: "2026-11-11T12:00:00.000Z",
    admin_user_id: "2d81b842-8d9c-4de3-8411-6787a91e68e9",
    admin_email: "admin@example.org",
    source_hint: "fortnite.com",
    start_date: "2026-11-10",
    end_date: "2026-11-20",
    inserted_count: 2,
    updated_count: 1,
    skipped_count: 4,
    skipped_warning_count: 2,
    skipped_past_count: 1,
    skipped_invalid_count: 1,
    skipped_cards: [{ id: "epic:ignored", title: "Ignorierter Termin", reason: "Zuordnung prüfen" }],
  }, {
    id: 2,
    imported_at: "2026-11-10T12:00:00.000Z",
    admin_user_id: "2d81b842-8d9c-4de3-8411-6787a91e68e9",
    admin_email: "admin@example.org",
    source_hint: null,
    start_date: null,
    end_date: null,
    inserted_count: 1,
    updated_count: 0,
    skipped_count: 3,
  }];
  let selected;
  const orderCalls = [];
  let limited;
  let querySignal;
  const query = {
    order(column, options) {
      orderCalls.push({ column, options });
      return this;
    },
    limit(value) {
      limited = value;
      return this;
    },
    abortSignal(signal) {
      querySignal = signal;
      return Promise.resolve({ data: result, error: null });
    },
  };
  const admin = {
    from(table) {
      assert.equal(table, "admin_import_history");
      return {
        select(columns) {
          selected = columns;
          return query;
        },
      };
    },
  };

  const entries = await listRecentMhtImports(undefined, admin);

  assert.deepEqual(entries, [{
    id: 1,
    importedAt: "2026-11-11T12:00:00.000Z",
    adminUserId: "2d81b842-8d9c-4de3-8411-6787a91e68e9",
    adminEmail: "admin@example.org",
    sourceHint: "fortnite.com",
    startDate: "2026-11-10",
    endDate: "2026-11-20",
    insertedCount: 2,
    updatedCount: 1,
    skippedCount: 4,
    skippedWarningCount: 2,
    skippedPastCount: 1,
    skippedInvalidCount: 1,
    skippedCards: [{ id: "epic:ignored", title: "Ignorierter Termin", reason: "Zuordnung prüfen" }],
  }, {
    id: 2,
    importedAt: "2026-11-10T12:00:00.000Z",
    adminUserId: "2d81b842-8d9c-4de3-8411-6787a91e68e9",
    adminEmail: "admin@example.org",
    sourceHint: null,
    startDate: null,
    endDate: null,
    insertedCount: 1,
    updatedCount: 0,
    skippedCount: 3,
    skippedWarningCount: null,
    skippedPastCount: null,
    skippedInvalidCount: null,
    skippedCards: [],
  }]);
  assert.equal(selected.includes("file_content"), false);
  assert.equal(selected.includes("service_role_key"), false);
  assert.ok(selected.includes("skipped_warning_count"));
  assert.ok(selected.includes("skipped_cards"));
  assert.deepEqual(orderCalls, [
    { column: "imported_at", options: { ascending: false } },
    { column: "id", options: { ascending: false } },
  ]);
  assert.equal(MHT_IMPORT_HISTORY_LIMIT, 20);
  assert.equal(limited, MHT_IMPORT_HISTORY_LIMIT);
  assert.ok(querySignal instanceof AbortSignal);
  assert.equal(querySignal.aborted, false);
});

test("lists the 20 newest imports with stable order for equal timestamps", async () => {
  const importedRows = Array.from({ length: 25 }, (_, index) => {
    const importedAt = new Date(
      Date.UTC(2026, 10, 1) + Math.floor(index / 3) * 60 * 60 * 1000,
    ).toISOString();
    return {
      id: index + 1,
      imported_at: importedAt,
      admin_user_id: "2d81b842-8d9c-4de3-8411-6787a91e68e9",
      admin_email: "admin@example.org",
      source_hint: null,
      start_date: null,
      end_date: null,
      inserted_count: index,
      updated_count: 0,
      skipped_count: 0,
    };
  });
  const unorderedRows = Array.from({ length: importedRows.length }, (_, index) =>
    importedRows[(index * 7) % importedRows.length],
  );
  const orderCalls = [];
  let requestedLimit;
  let querySignal;
  const query = {
    order(column, options) {
      orderCalls.push({ column, options });
      return this;
    },
    limit(value) {
      requestedLimit = value;
      return this;
    },
    abortSignal(signal) {
      querySignal = signal;
      const rows = [...unorderedRows].sort((left, right) => {
        for (const { column, options } of orderCalls) {
          const comparison = column === "imported_at"
            ? left.imported_at.localeCompare(right.imported_at)
            : left.id - right.id;
          if (comparison !== 0) return comparison * (options.ascending ? 1 : -1);
        }
        return 0;
      });
      return Promise.resolve({ data: rows.slice(0, requestedLimit), error: null });
    },
  };
  const admin = {
    from(table) {
      assert.equal(table, "admin_import_history");
      return {
        select() {
          return query;
        },
      };
    },
  };

  const entries = await listRecentMhtImports(undefined, admin);
  const expectedRows = [...importedRows]
    .sort((left, right) =>
      right.imported_at.localeCompare(left.imported_at) || right.id - left.id,
    )
    .slice(0, MHT_IMPORT_HISTORY_LIMIT);

  assert.equal(requestedLimit, MHT_IMPORT_HISTORY_LIMIT);
  assert.deepEqual(orderCalls, [
    { column: "imported_at", options: { ascending: false } },
    { column: "id", options: { ascending: false } },
  ]);
  assert.ok(querySignal instanceof AbortSignal);
  assert.equal(querySignal.aborted, false);
  assert.equal(entries.length, 20);
  assert.deepEqual(
    entries.map(({ id, importedAt }) => ({ id, importedAt })),
    expectedRows.map(({ id, imported_at }) => ({ id, importedAt: imported_at })),
  );
});

test("weist Nicht-Admins den tatsächlichen Import vor jeglichem Datenbankzugriff ab", async () => {
  const originalEnv = new Map(
    ["NODE_ENV", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "CUPCAL_IMPORT_ADMIN_EMAILS"]
      .map((key) => [key, process.env[key]]),
  );
  const fixturePath = new URL("../../scripts/fixtures/real-schedule-format-sample.mht", import.meta.url);
  const originalSourceText = await readFile(fixturePath, "utf8");
  const futureDate = new Intl.DateTimeFormat("de-DE", {
    timeZone: "Europe/Berlin",
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(new Date(Date.now() + 14 * 24 * 60 * 60 * 1000));
  const sourceText = originalSourceText.replace("19. Januar 2025", futureDate);
  assert.notEqual(sourceText, originalSourceText);
  const databaseOperations = [];
  const fakeSupabase = createServer((request, response) => {
    response.setHeader("Content-Type", "application/json");
    if (request.url === "/auth/v1/user") {
      if (request.headers.authorization !== "Bearer valid-non-admin-import-token") {
        response.statusCode = 401;
        response.end(JSON.stringify({ message: "Invalid test session" }));
        return;
      }
      response.end(JSON.stringify({
        id: "ordinary-import-test-user",
        email: "user@cupcal.test",
      }));
      return;
    }
    if (request.url?.startsWith("/rest/v1/")) {
      databaseOperations.push({ method: request.method, url: request.url });
      response.statusCode = 500;
      response.end(JSON.stringify({ message: "Unexpected database access" }));
      return;
    }
    response.statusCode = 404;
    response.end(JSON.stringify({ message: "Unexpected test request" }));
  });
  let apiServer;
  let tempDir;

  try {
    const fakeSupabaseUrl = await listen(fakeSupabase);
    process.env["NODE_ENV"] = "production";
    process.env["SUPABASE_URL"] = fakeSupabaseUrl;
    process.env["SUPABASE_SERVICE_ROLE_KEY"] = "test-service-role-key";
    process.env["CUPCAL_IMPORT_ADMIN_EMAILS"] = "admin@cupcal.test";

    const loaded = await loadApiApp();
    tempDir = loaded.tempDir;
    apiServer = loaded.app.listen(0, "127.0.0.1");
    await new Promise((resolve, reject) => {
      apiServer.once("error", reject);
      apiServer.once("listening", resolve);
    });

    const importUrl =
      `http://127.0.0.1:${apiServer.address().port}/api/v1/admin/events/import?confirmStaleSnapshot=true`;
    const response = await fetch(importUrl, {
      method: "POST",
      headers: {
        Authorization: "Bearer valid-non-admin-import-token",
        "Content-Type": "text/plain; charset=utf-8",
        "Idempotency-Key": "non-admin-import-attempt",
      },
      body: sourceText,
    });
    const result = await response.json();

    assert.equal(response.status, 403);
    assert.deepEqual(result, {
      authorized: false,
      reason: "not_admin",
      error: "Dieses Konto darf keine Termine importieren.",
    });
    assert.equal(result.importedCount, undefined);
    assert.deepEqual(
      databaseOperations,
      [],
      "Vor der Ablehnung dürfen weder Termine noch Importhistorie gelesen oder verändert werden.",
    );
  } finally {
    if (apiServer?.listening) await closeServer(apiServer);
    if (fakeSupabase.listening) await closeServer(fakeSupabase);
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
    for (const [key, value] of originalEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("prüft ICS-Dateien über die Admin-API und weist Nicht-Admins ab", async () => {
  const originalEnv = new Map(
    ["NODE_ENV", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "CUPCAL_IMPORT_ADMIN_EMAILS"]
      .map((key) => [key, process.env[key]]),
  );
  const fakeSupabase = createServer((request, response) => {
    response.setHeader("Content-Type", "application/json");
    if (request.url === "/auth/v1/user") {
      const isAdmin = request.headers.authorization === "Bearer valid-ics-admin-token";
      response.end(JSON.stringify({
        id: isAdmin ? "ics-admin" : "ics-ordinary-user",
        email: isAdmin ? "admin@cupcal.test" : "user@cupcal.test",
      }));
      return;
    }
    if (request.url?.startsWith("/rest/v1/fortnite_events")) {
      response.end("[]");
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

    const loaded = await loadApiApp();
    tempDir = loaded.tempDir;
    apiServer = loaded.app.listen(0, "127.0.0.1");
    await new Promise((resolve, reject) => {
      apiServer.once("error", reject);
      apiServer.once("listening", resolve);
    });
    const apiUrl = `http://127.0.0.1:${apiServer.address().port}/api/v1/admin/events/import/preview`;
    const icsFile = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "X-WR-CALNAME:CupCal EU",
      "BEGIN:VEVENT",
      "UID:cupcal-ics-test@example.invalid",
      "DTSTART:20301112T180000Z",
      "DTEND:20301112T193000Z",
      "SUMMARY:FNCS Reload Solo Qualifier",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:mobile-test-cup@example.invalid",
      "DTSTART:20301113T180000Z",
      "DTEND:20301113T193000Z",
      "SUMMARY:[OCE] [Mobile] Mobile Test Cup Event 3",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:team-knight@example.invalid",
      "DTSTART:20301114T180000Z",
      "DTEND:20301114T193000Z",
      "SUMMARY:[NAW] Champion Team Knight FNCS Cup Battle Royale Session 1",
      "END:VEVENT",
      "END:VCALENDAR",
      "",
    ].join("\r\n");
    const adminResponse = await fetch(`${apiUrl}?region=EU`, {
      method: "POST",
      headers: {
        Authorization: "Bearer valid-ics-admin-token",
        "Content-Type": "text/plain; charset=utf-8",
      },
      body: icsFile,
    });
    const preview = await adminResponse.json();
    assert.equal(adminResponse.status, 200, JSON.stringify(preview));
    PreviewMhtImportResponse.parse(preview);
    assert.equal(preview.sourceUrl, null);
    assert.equal(preview.region, "EU");
    assert.equal(preview.importableCount, 3);
    assert.equal(preview.events[0].title, "FNCS Reload Solo Qualifier");
    assert.match(preview.events[0].id, /^ics:[a-f0-9]{64}$/);
    assert.equal(preview.events[1].tournamentType, "Community");
    assert.equal(preview.events[1].teamFormat, "Solo");
    assert.equal(preview.events[1].region, "OCE");
    assert.equal(preview.events[1].reviewNotes.length, 3);
    assert.equal(preview.events[2].teamFormat, "Squads");
    assert.equal(preview.events[2].region, "NAW");
    assert.equal(preview.events[2].reviewNotes.length, 1);

    const ordinaryResponse = await fetch(`${apiUrl}?region=EU`, {
      method: "POST",
      headers: {
        Authorization: "Bearer ordinary-user-token",
        "Content-Type": "text/plain; charset=utf-8",
      },
      body: icsFile,
    });
    assert.equal(ordinaryResponse.status, 403);
  } finally {
    if (apiServer) await closeServer(apiServer);
    if (fakeSupabase.listening) await closeServer(fakeSupabase);
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
    for (const [key, value] of originalEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
