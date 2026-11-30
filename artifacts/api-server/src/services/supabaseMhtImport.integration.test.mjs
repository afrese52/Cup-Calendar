import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import pg from "pg";
import test from "node:test";
import { parseMhtSchedule } from "../../scripts/dry-run-mht-import.mjs";
import {
  commitMhtImport,
  MhtImportDuplicateEventError,
  upsertMhtEvents,
} from "./supabase.ts";

const { Client, Pool } = pg;
const projectDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    ...options,
  });
  assert.ifError(result.error, `${command} konnte nicht ausgeführt werden.`);
  assert.equal(
    result.status,
    0,
    `${command} ${args.join(" ")} schlug fehl:\n${result.stdout ?? ""}\n${result.stderr ?? ""}`,
  );
  return result;
}

async function loadAdminImportApiApp(warningEventId) {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "cupcal-admin-import-postgres-e2e-"));
  const bundlePath = path.join(tempDir, "app.mjs");
  const previousRequire = globalThis.require;
  globalThis.require = createRequire(import.meta.url);
  try {
    const quotedWarningEventId = JSON.stringify(warningEventId);
    await build({
      stdin: {
        contents: `
          import express from "express";
          import { createAdminImportRouter } from "./routes/adminImport.ts";
          import { parseMhtSchedule } from "../scripts/dry-run-mht-import.mjs";

          const app = express();
          app.use((req, _res, next) => {
            req.log = { error() {}, warn() {} };
            next();
          });
          app.use("/api", createAdminImportRouter({
            scheduleParser(sourceText) {
              const schedule = parseMhtSchedule(Buffer.from(sourceText, "utf8"), {
                timeZone: "Europe/Berlin",
              });
              const warningEvent = schedule.events.find(
                (event) => event.id === ${quotedWarningEventId},
              );
              if (warningEvent) {
                warningEvent.review_warnings = ["Zuordnung manuell prüfen"];
              }
              return schedule;
            },
          }));
          export default app;
        `,
        resolveDir: path.join(projectDir, "src"),
        sourcefile: "admin-import-postgres-e2e.ts",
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
    return { app, tempDir };
  } catch (error) {
    await rm(tempDir, { recursive: true, force: true });
    throw error;
  } finally {
    if (previousRequire === undefined) delete globalThis.require;
    else globalThis.require = previousRequire;
  }
}

async function findAvailablePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

function createPostgresUpsertAdmin(pool) {
  return {
    from(table) {
      assert.equal(table, "fortnite_events");
      return {
        async upsert(rows, options) {
          assert.deepEqual(options, { onConflict: "id", defaultToNull: false });
          if (rows.length === 0) return { error: null };

          const columns = Object.keys(rows[0]);
          const quotedColumns = columns.map((column) => `"${column}"`);
          const values = rows.flatMap((row) => columns.map((column) => row[column]));
          const tuples = rows.map((_, rowIndex) => {
            const placeholders = columns.map(
              (_column, columnIndex) => `$${rowIndex * columns.length + columnIndex + 1}`,
            );
            return `(${placeholders.join(", ")})`;
          });
          const updates = quotedColumns
            .filter((column) => column !== '"id"')
            .map((column) => `${column} = EXCLUDED.${column}`);

          try {
            await pool.query(
              `INSERT INTO public.fortnite_events (${quotedColumns.join(", ")})
               VALUES ${tuples.join(", ")}
               ON CONFLICT ("id") DO UPDATE SET ${updates.join(", ")}`,
              values,
            );
            return { error: null };
          } catch (error) {
            return { error };
          }
        },
      };
    },
  };
}

function createPostgresAtomicImportAdmin(pool) {
  let lastError;

  return {
    get lastError() {
      return lastError;
    },
    async rpc(name, args) {
      assert.equal(name, "commit_mht_import");
      try {
        const result = await pool.query(
          "SELECT public.commit_mht_import($1::jsonb, $2::jsonb) AS result",
          [JSON.stringify(args.p_events), JSON.stringify(args.p_history)],
        );
        lastError = undefined;
        return { data: result.rows[0].result, error: null };
      } catch (error) {
        lastError = error;
        return { error };
      }
    },
  };
}

function createConcurrentPostgresAtomicImportAdmin(pool, expectedCalls) {
  let arrivals = 0;
  let releaseBarrier;
  const barrier = new Promise((resolve) => {
    releaseBarrier = resolve;
  });

  return {
    async rpc(name, args) {
      assert.equal(name, "commit_mht_import");
      arrivals += 1;
      if (arrivals === expectedCalls) releaseBarrier();
      await barrier;

      try {
        const result = await pool.query(
          "SELECT public.commit_mht_import($1::jsonb, $2::jsonb) AS result",
          [JSON.stringify(args.p_events), JSON.stringify(args.p_history)],
        );
        return { data: result.rows[0].result, error: null };
      } catch (error) {
        return { error };
      }
    },
  };
}

test("prüft den Admin-MHT-Import und Wiederholungen vollständig mit PostgreSQL", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "cupcal-mht-import-db-test-"));
  const dataDir = path.join(tempDir, "data");
  const port = await findAvailablePort();
  let postgresStarted = false;
  let setupClient;
  let pool;

  try {
    run("initdb", ["-D", dataDir, "--username=postgres", "--auth=trust"]);
    run("pg_ctl", [
      "-D",
      dataDir,
      "-o",
      `-h 127.0.0.1 -p ${port} -k ${tempDir} -F -c wal_level=logical`,
      "-w",
      "start",
      "-l",
      path.join(tempDir, "postgres.log"),
    ]);
    postgresStarted = true;

    setupClient = new Client({
      host: "127.0.0.1",
      port,
      user: "postgres",
      database: "postgres",
    });
    await setupClient.connect();
    await setupClient.query("CREATE DATABASE cupcal_mht_import_test");
    await setupClient.end();
    setupClient = new Client({
      host: "127.0.0.1",
      port,
      user: "postgres",
      database: "cupcal_mht_import_test",
    });
    await setupClient.connect();
    await setupClient.query(`
      CREATE ROLE anon NOLOGIN;
      CREATE ROLE authenticated NOLOGIN;
      CREATE ROLE service_role NOLOGIN;
      CREATE SCHEMA auth;
      CREATE TABLE auth.users (
        id UUID PRIMARY KEY,
        raw_user_meta_data JSONB NOT NULL DEFAULT '{}'::jsonb
      );
      CREATE FUNCTION auth.uid()
      RETURNS UUID
      LANGUAGE SQL
      STABLE
      AS $$
        SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid
      $$;
      GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
      GRANT EXECUTE ON FUNCTION auth.uid() TO anon, authenticated, service_role;
      CREATE PUBLICATION supabase_realtime;
    `);
    await setupClient.end();
    setupClient = undefined;

    pool = new Pool({
      host: "127.0.0.1",
      port,
      user: "postgres",
      database: "cupcal_mht_import_test",
    });

    const migrationsDir = path.join(projectDir, "supabase/migrations");
    const migrations = (await readdir(migrationsDir))
      .filter((file) => /^\d+.*\.sql$/.test(file))
      .sort();
    assert.ok(migrations.length > 0, "Es wurden keine Supabase-Migrationen gefunden.");
    for (const migration of migrations) {
      await pool.query(await readFile(path.join(migrationsDir, migration), "utf8"));
    }

    const adminUserId = "2d81b842-8d9c-4de3-8411-6787a91e68e9";
    const concurrentAdminUserId = "48b58d5e-5741-474b-bb82-d35f0847200b";
    await pool.query(
      "INSERT INTO auth.users (id, raw_user_meta_data) VALUES ($1, '{}'::jsonb), ($2, '{}'::jsonb)",
      [adminUserId, concurrentAdminUserId],
    );

    const importedEvent = {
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
    };
    const staleSnapshotEvent = {
      ...importedEvent,
      id: "epic:cup:round-missing-from-snapshot",
      title: "Termin außerhalb des aktuellen Snapshots",
    };

    await pool.query(
      `INSERT INTO public.fortnite_events (
        id, title, region, game_mode, game_ruleset, tournament_series,
        team_format, tournament_type, category, start_time, end_time
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        staleSnapshotEvent.id,
        staleSnapshotEvent.title,
        staleSnapshotEvent.region,
        staleSnapshotEvent.game_mode,
        staleSnapshotEvent.game_ruleset,
        staleSnapshotEvent.tournament_series,
        staleSnapshotEvent.team_format,
        staleSnapshotEvent.tournament_type,
        staleSnapshotEvent.category,
        staleSnapshotEvent.start_time,
        staleSnapshotEvent.end_time,
      ],
    );

    const admin = createPostgresUpsertAdmin(pool);
    await upsertMhtEvents([importedEvent], admin);

    const afterFirstImport = await pool.query(
      "SELECT id, title FROM public.fortnite_events WHERE id = $1",
      [importedEvent.id],
    );
    assert.deepEqual(afterFirstImport.rows, [{
      id: importedEvent.id,
      title: importedEvent.title,
    }], "Der erste Import muss einen neuen Termin mit stabiler Kennung einfügen.");

    await pool.query(
      `UPDATE public.fortnite_events
       SET is_featured = TRUE, custom_admin_note = $2
       WHERE id = $1`,
      [importedEvent.id, "Von der Administration gepflegte Notiz"],
    );
    await pool.query(
      `INSERT INTO public.user_event_bookmarks (user_id, event_id, is_favorite)
       VALUES ($1, $2, TRUE)`,
      [adminUserId, importedEvent.id],
    );
    const favoriteBeforeImport = await pool.query(
      `SELECT user_id, event_id, is_favorite, updated_at::text AS updated_at,
              revision::integer AS revision
       FROM public.user_event_bookmarks
       WHERE user_id = $1 AND event_id = $2`,
      [adminUserId, importedEvent.id],
    );
    assert.equal(favoriteBeforeImport.rowCount, 1, "Vor dem erneuten Import muss ein Favorit existieren.");

    const repeatedEvent = {
      ...importedEvent,
      title: "Aktualisierter Solo Cup",
      start_time: "2026-11-12T18:30:00.000Z",
      end_time: "2026-11-12T20:30:00.000Z",
    };
    const repeatedImport = await commitMhtImport(
      [repeatedEvent],
      {
        adminUserId,
        adminEmail: "admin@cupcal.test",
        sourceHint: "repeat-import-with-favorite",
        startDate: "2026-11-12",
        endDate: "2026-11-12",
        insertedCount: 0,
        updatedCount: 1,
        skippedCount: 0,
        skippedWarningCount: 0,
        skippedPastCount: 0,
        skippedInvalidCount: 0,
        skippedCards: [],
      },
      createPostgresAtomicImportAdmin(pool),
    );
    assert.deepEqual(
      repeatedImport,
      { insertedCount: 0, updatedCount: 1 },
      "Der echte MHT-Commit muss das vorhandene Turnier aktualisieren.",
    );

    const finalRows = await pool.query(
      `SELECT id, title, start_time, is_featured, custom_admin_note
       FROM public.fortnite_events
       WHERE id = ANY($1::text[])
       ORDER BY id`,
      [[importedEvent.id, staleSnapshotEvent.id]],
    );
    assert.deepEqual(finalRows.rows, [
      {
        id: importedEvent.id,
        title: repeatedEvent.title,
        start_time: new Date(repeatedEvent.start_time),
        is_featured: true,
        custom_admin_note: "Von der Administration gepflegte Notiz",
      },
      {
        id: staleSnapshotEvent.id,
        title: staleSnapshotEvent.title,
        start_time: new Date(staleSnapshotEvent.start_time),
        is_featured: false,
        custom_admin_note: null,
      },
    ], "Der zweite Import muss dieselbe Zeile aktualisieren, Admin-Felder erhalten und fehlende Snapshot-Einträge behalten.");
    const favoriteAfterImport = await pool.query(
      `SELECT user_id, event_id, is_favorite, updated_at::text AS updated_at,
              revision::integer AS revision
       FROM public.user_event_bookmarks
       WHERE user_id = $1 AND event_id = $2`,
      [adminUserId, importedEvent.id],
    );
    assert.equal(favoriteAfterImport.rowCount, 1, "Der Favorit muss nach dem Import erhalten bleiben.");
    assert.deepEqual(
      favoriteAfterImport.rows,
      favoriteBeforeImport.rows,
      "Der erneute MHT-Import darf Favoritenstatus, Revision oder Zeitstempel nicht verändern.",
    );

    const atomicEvent = {
      ...importedEvent,
      id: "epic:cup:atomic-import",
      title: "Atomar gespeicherter Solo Cup",
    };
    const history = {
      adminUserId,
      adminEmail: "admin@cupcal.test",
      sourceHint: "fortnite.com",
      startDate: "2026-11-10",
      endDate: "2026-11-20",
      insertedCount: 1,
      updatedCount: 0,
      skippedCount: 0,
      skippedWarningCount: 0,
      skippedPastCount: 0,
      skippedInvalidCount: 0,
      skippedCards: [],
    };
    const atomicAdmin = createPostgresAtomicImportAdmin(pool);
    await commitMhtImport([atomicEvent], history, atomicAdmin);

    const committed = await pool.query(
      `SELECT event.id, event.title, history.admin_email, history.start_date::text AS start_date,
              history.end_date::text AS end_date,
              history.inserted_count, history.skipped_cards
       FROM public.fortnite_events AS event
       CROSS JOIN public.admin_import_history AS history
       WHERE event.id = $1
         AND history.source_hint = 'fortnite.com'`,
      [atomicEvent.id],
    );
    assert.deepEqual(committed.rows, [{
      id: atomicEvent.id,
      title: atomicEvent.title,
      admin_email: "admin@cupcal.test",
      start_date: "2026-11-10",
      end_date: "2026-11-20",
      inserted_count: 1,
      skipped_cards: [],
    }], "Der Datenbankaufruf muss Termin und Historie gemeinsam schreiben.");

    const retryEvent = {
      ...importedEvent,
      id: "epic:cup:idempotent-import",
      title: "Import mit stabilem Versuchsschlüssel",
    };
    const retryHistory = {
      ...history,
      sourceHint: "idempotency-retry-test",
      idempotencyKey: "same-import-attempt",
      insertedCount: 1,
      updatedCount: 0,
    };
    const retryAdmin = createPostgresAtomicImportAdmin(pool);
    const initialRetryResult = await commitMhtImport([retryEvent], retryHistory, retryAdmin);
    assert.deepEqual(initialRetryResult, { insertedCount: 1, updatedCount: 0 });

    const duplicateRetryResult = await commitMhtImport(
      [{ ...retryEvent, title: "Wird bei einem Retry nicht übernommen" }],
      retryHistory,
      retryAdmin,
    );
    assert.deepEqual(
      duplicateRetryResult,
      initialRetryResult,
      "Ein Retry muss die ursprünglichen Zähler zurückgeben, ohne den Import erneut auszuführen.",
    );
    const deliberateImportResult = await commitMhtImport(
      [{ ...retryEvent, title: "Absichtlich erneut importierter Termin" }],
      {
        ...retryHistory,
        idempotencyKey: "deliberate-new-import",
        insertedCount: 0,
        updatedCount: 1,
      },
      retryAdmin,
    );
    assert.deepEqual(deliberateImportResult, { insertedCount: 0, updatedCount: 1 });

    const idempotentHistoryRows = await pool.query(
      `SELECT inserted_count, updated_count
       FROM public.admin_import_history
       WHERE source_hint = $1
       ORDER BY id`,
      [retryHistory.sourceHint],
    );
    assert.deepEqual(idempotentHistoryRows.rows, [
      { inserted_count: 1, updated_count: 0 },
      { inserted_count: 0, updated_count: 1 },
    ], "Derselbe Versuch darf nur einen Historieneintrag erhalten; ein neuer Versuch muss einen eigenen erzeugen.");
    const idempotentEvent = await pool.query(
      "SELECT title FROM public.fortnite_events WHERE id = $1",
      [retryEvent.id],
    );
    assert.deepEqual(idempotentEvent.rows, [{ title: "Absichtlich erneut importierter Termin" }]);
    const idempotencyRecords = await pool.query(
      `SELECT idempotency_key
       FROM public.admin_import_idempotency
       WHERE admin_user_id = $1
       ORDER BY idempotency_key`,
      [adminUserId],
    );
    assert.deepEqual(idempotencyRecords.rows, [
      { idempotency_key: "deliberate-new-import" },
      { idempotency_key: "same-import-attempt" },
    ]);

    const concurrentRetryEvent = {
      ...retryEvent,
      id: "epic:cup:idempotent-concurrent-import",
    };
    const concurrentRetryHistory = {
      ...retryHistory,
      sourceHint: "idempotency-concurrent-retry-test",
      idempotencyKey: "same-concurrent-attempt",
    };
    const concurrentRetryAdmin = createConcurrentPostgresAtomicImportAdmin(pool, 2);
    const concurrentRetryResults = await Promise.all([
      commitMhtImport(
        [{ ...concurrentRetryEvent, title: "Paralleler Versuch A" }],
        concurrentRetryHistory,
        concurrentRetryAdmin,
      ),
      commitMhtImport(
        [{ ...concurrentRetryEvent, title: "Paralleler Versuch B" }],
        concurrentRetryHistory,
        concurrentRetryAdmin,
      ),
    ]);
    assert.deepEqual(concurrentRetryResults, [
      { insertedCount: 1, updatedCount: 0 },
      { insertedCount: 1, updatedCount: 0 },
    ]);
    const concurrentRetryHistoryRows = await pool.query(
      `SELECT count(*)::integer AS count
       FROM public.admin_import_history
       WHERE source_hint = $1`,
      [concurrentRetryHistory.sourceHint],
    );
    assert.equal(
      concurrentRetryHistoryRows.rows[0].count,
      1,
      "Gleichzeitige Wiederholungen desselben Schlüssels dürfen nur eine Historie schreiben.",
    );
    const concurrentRetryEventRow = await pool.query(
      "SELECT title FROM public.fortnite_events WHERE id = $1",
      [concurrentRetryEvent.id],
    );
    assert.ok(
      ["Paralleler Versuch A", "Paralleler Versuch B"].includes(concurrentRetryEventRow.rows[0]?.title),
      "Das Event muss dem ersten Transaktionsaufruf entsprechen, nicht einem erneuten Upsert.",
    );

    const duplicateSourceHint = "duplicate-event-keys";
    const duplicateHistoryCountBefore = await pool.query(
      "SELECT count(*)::integer AS count FROM public.admin_import_history",
    );
    const duplicateExistingRowBefore = await pool.query(
      `SELECT id, title, start_time::text AS start_time
       FROM public.fortnite_events
       WHERE id = $1`,
      [atomicEvent.id],
    );
    const duplicateNewId = "epic:cup:duplicate-import-must-not-write";
    await assert.rejects(
      commitMhtImport([
        { ...atomicEvent, title: "Erster doppelter Termin" },
        { ...atomicEvent, title: "Zweiter doppelter Termin" },
        { ...atomicEvent, id: duplicateNewId, title: "Darf nicht teilweise eingefügt werden" },
      ], {
        ...history,
        sourceHint: duplicateSourceHint,
      }, atomicAdmin),
      (error) => error instanceof MhtImportDuplicateEventError
        && /dieselbe Event-\/Rundenkennung mehrfach/.test(error.message),
      "Doppelte Event-/Rundenkennungen müssen vor dem PostgreSQL-Aufruf klar abgelehnt werden.",
    );
    assert.equal(
      atomicAdmin.lastError,
      undefined,
      "Die doppelte Kennung muss vor dem Aufruf der atomaren Datenbankfunktion erkannt werden.",
    );
    const duplicateEventsAfter = await pool.query(
      `SELECT id, title, start_time::text AS start_time
       FROM public.fortnite_events
       WHERE id = ANY($1::text[])
       ORDER BY id`,
      [[atomicEvent.id, duplicateNewId]],
    );
    assert.deepEqual(
      duplicateEventsAfter.rows,
      duplicateExistingRowBefore.rows,
      "Eine doppelte Kennung darf weder bestehende Termine ändern noch andere Termine teilweise einfügen.",
    );
    const duplicateHistoryCountAfter = await pool.query(
      "SELECT count(*)::integer AS count FROM public.admin_import_history",
    );
    assert.equal(
      duplicateHistoryCountAfter.rows[0].count,
      duplicateHistoryCountBefore.rows[0].count,
      "Eine abgelehnte Datei darf keinen Historieneintrag hinterlassen.",
    );
    const duplicateHistory = await pool.query(
      "SELECT id FROM public.admin_import_history WHERE source_hint = $1",
      [duplicateSourceHint],
    );
    assert.deepEqual(duplicateHistory.rows, []);

    const mixedExistingEvents = [
      {
        ...importedEvent,
        id: "epic:cup:mixed-import-existing-1",
        title: "Vorhandener Termin eins",
      },
      {
        ...importedEvent,
        id: "epic:cup:mixed-import-existing-2",
        title: "Vorhandener Termin zwei",
      },
    ];
    await upsertMhtEvents(mixedExistingEvents, admin);

    const mixedImportEvents = [
      {
        ...mixedExistingEvents[0],
        title: "Aktualisierter bestehender Solo Cup",
        start_time: "2026-11-15T18:00:00.000Z",
        end_time: "2026-11-15T20:00:00.000Z",
      },
      {
        ...mixedExistingEvents[1],
        title: "Aktualisierter atomarer Solo Cup",
        start_time: "2026-11-16T18:00:00.000Z",
        end_time: "2026-11-16T20:00:00.000Z",
      },
      {
        ...importedEvent,
        id: "epic:cup:mixed-import-new-1",
        title: "Neuer Termin eins",
      },
      {
        ...importedEvent,
        id: "epic:cup:mixed-import-new-2",
        title: "Neuer Termin zwei",
      },
    ];
    const mixedImportSourceHint = "mixed-insert-and-update-counts";
    const mixedImportResult = await commitMhtImport(
      mixedImportEvents,
      {
        ...history,
        sourceHint: mixedImportSourceHint,
        insertedCount: 0,
        updatedCount: 0,
      },
      atomicAdmin,
    );
    assert.deepEqual(
      mixedImportResult,
      { insertedCount: 2, updatedCount: 2 },
      "Ein einzelner Import muss neue und bestehende Kennungen getrennt zählen.",
    );

    const mixedImportEventRows = await pool.query(
      `SELECT id, title, start_time, end_time
       FROM public.fortnite_events
       WHERE id = ANY($1::text[])
       ORDER BY id`,
      [mixedImportEvents.map(({ id }) => id)],
    );
    const mixedImportExpectedEventRows = mixedImportEvents
      .map((event) => ({
        id: event.id,
        title: event.title,
        start_time: new Date(event.start_time),
        end_time: new Date(event.end_time),
      }))
      .sort((left, right) => left.id.localeCompare(right.id));
    assert.deepEqual(
      mixedImportEventRows.rows,
      mixedImportExpectedEventRows,
      "Alle vier Kennungen müssen mit den endgültigen Importwerten in der Datenbank stehen.",
    );

    const mixedImportHistoryRows = await pool.query(
      `SELECT inserted_count, updated_count
       FROM public.admin_import_history
       WHERE source_hint = $1`,
      [mixedImportSourceHint],
    );
    assert.deepEqual(
      mixedImportHistoryRows.rows,
      [{
        inserted_count: mixedImportEventRows.rows.filter(
          ({ id }) => id.startsWith("epic:cup:mixed-import-new-"),
        ).length,
        updated_count: mixedImportEventRows.rows.filter(
          ({ id }) => mixedExistingEvents.some((event) => event.id === id),
        ).length,
      }],
      "Die Historie muss Neu- und Änderungszähler passend zu den gespeicherten Zeilen festhalten.",
    );

    const exclusionCountEvent = {
      ...importedEvent,
      id: "epic:cup:exclusion-count-import",
      title: "Import mit Ausschlussgründen",
    };
    await commitMhtImport(
      [exclusionCountEvent],
      {
        ...history,
        sourceHint: "exclusion-counts",
        insertedCount: 1,
        skippedCount: 10,
        skippedWarningCount: 2,
        skippedPastCount: 3,
        skippedInvalidCount: 5,
      },
      atomicAdmin,
    );

    const exclusionCounts = await pool.query(
      `SELECT skipped_warning_count, skipped_past_count, skipped_invalid_count
       FROM public.admin_import_history
       WHERE source_hint = 'exclusion-counts'`,
    );
    assert.deepEqual(exclusionCounts.rows, [{
      skipped_warning_count: 2,
      skipped_past_count: 3,
      skipped_invalid_count: 5,
    }], "Der echte atomare Import muss alle drei Ausschlusszahlen exakt in der Historie speichern.");

    const skippedCards = [
      {
        id: "epic:cup:warning-card",
        title: "Turnier mit Zuordnungswarnung",
        reason: "Die Turnierzuordnung ist nicht eindeutig.",
      },
      {
        id: "epic:cup:past-card",
        title: "Vergangenes Turnier",
        reason: "Der Termin lag bereits vor dem Snapshot-Zeitpunkt.",
      },
      {
        id: "epic:cup:invalid-card",
        title: "Ungültiges Turnier",
        reason: "Der Eventlink enthält keine gültige Turnierkennung.",
      },
    ];
    const skippedCardsEvent = {
      ...importedEvent,
      id: "epic:cup:skipped-card-details-import",
      title: "Import mit übersprungenen Kartendetails",
    };
    await commitMhtImport(
      [skippedCardsEvent],
      {
        ...history,
        sourceHint: "mixed-skipped-card-details",
        insertedCount: 1,
        skippedCount: skippedCards.length,
        skippedWarningCount: 1,
        skippedPastCount: 1,
        skippedInvalidCount: 1,
        skippedCards,
      },
      atomicAdmin,
    );

    const skippedCardsHistory = await pool.query(
      `SELECT skipped_cards
       FROM public.admin_import_history
       WHERE source_hint = 'mixed-skipped-card-details'`,
    );
    assert.deepEqual(
      skippedCardsHistory.rows,
      [{ skipped_cards: skippedCards }],
      "Die Importhistorie muss Kennung, Titel und Prüfgrund aller Warnungs-, Vergangenheits- und Fehlerkarten unverändert zurückgeben.",
    );

    const invalidExclusionCounts = [
      {
        field: "skippedWarningCount",
        column: "skipped_warning_count",
        sourceHint: "negative-warning-count",
      },
      {
        field: "skippedPastCount",
        column: "skipped_past_count",
        sourceHint: "negative-past-count",
      },
      {
        field: "skippedInvalidCount",
        column: "skipped_invalid_count",
        sourceHint: "negative-invalid-count",
      },
    ];
    for (const { field, column, sourceHint } of invalidExclusionCounts) {
      const failedNewEvent = {
        ...atomicEvent,
        id: `epic:cup:${sourceHint}`,
        title: `Darf bei ${field} nicht gespeichert werden`,
      };
      const historyBeforeFailure = await pool.query(
        "SELECT count(*)::integer AS count FROM public.admin_import_history",
      );
      const existingEventBeforeFailure = await pool.query(
        "SELECT id, title, start_time FROM public.fortnite_events WHERE id = $1",
        [atomicEvent.id],
      );

      await assert.rejects(
        commitMhtImport(
          [
            { ...atomicEvent, title: `Änderung bei ${field} muss zurückgerollt werden` },
            failedNewEvent,
          ],
          {
            ...history,
            sourceHint,
            [field]: -1,
          },
          atomicAdmin,
        ),
        (error) => error.name === "MhtImportTransactionError",
        `Ein negativer Wert in ${field} muss den atomaren Import ablehnen.`,
      );
      assert.equal(
        atomicAdmin.lastError?.code,
        "23514",
        `Die Datenbank muss ${column} mit einer CHECK-Verletzung ablehnen.`,
      );

      const eventsAfterFailure = await pool.query(
        `SELECT id, title, start_time
         FROM public.fortnite_events
         WHERE id = ANY($1::text[])
         ORDER BY id`,
        [[atomicEvent.id, failedNewEvent.id]],
      );
      assert.deepEqual(
        eventsAfterFailure.rows,
        existingEventBeforeFailure.rows,
        `Der fehlgeschlagene Import für ${field} darf weder Termine ändern noch neue Termine hinterlassen.`,
      );
      const historyAfterFailure = await pool.query(
        "SELECT count(*)::integer AS count FROM public.admin_import_history",
      );
      assert.equal(
        historyAfterFailure.rows[0].count,
        historyBeforeFailure.rows[0].count,
        `Der fehlgeschlagene Import für ${field} darf keinen Historieneintrag hinterlassen.`,
      );
      const failedHistory = await pool.query(
        "SELECT id FROM public.admin_import_history WHERE source_hint = $1",
        [sourceHint],
      );
      assert.deepEqual(
        failedHistory.rows,
        [],
        `Für den abgelehnten Wert in ${field} darf keine Importhistorie gespeichert werden.`,
      );
    }

    const recoverableEvent = {
      ...atomicEvent,
      id: "epic:cup:idempotent-import-retry-after-failure",
      title: "Import nach korrigiertem Schreibfehler",
    };
    const failedAttemptHistory = {
      ...history,
      sourceHint: "idempotent-retry-after-failure",
      idempotencyKey: "retry-after-failed-write",
      skippedWarningCount: -1,
    };
    await assert.rejects(
      commitMhtImport([recoverableEvent], failedAttemptHistory, atomicAdmin),
      (error) => error.name === "MhtImportTransactionError",
      "Ein fehlerhafter Historieneintrag muss den idempotenten Versuch vollständig zurückrollen.",
    );
    const failedAttemptState = await pool.query(
      `SELECT
         (SELECT count(*)::integer FROM public.fortnite_events WHERE id = $1) AS event_count,
         (SELECT count(*)::integer FROM public.admin_import_history WHERE source_hint = $2) AS history_count,
         (SELECT count(*)::integer FROM public.admin_import_idempotency
          WHERE admin_user_id = $3 AND idempotency_key = $4) AS attempt_count`,
      [
        recoverableEvent.id,
        failedAttemptHistory.sourceHint,
        adminUserId,
        failedAttemptHistory.idempotencyKey,
      ],
    );
    assert.deepEqual(failedAttemptState.rows, [{
      event_count: 0,
      history_count: 0,
      attempt_count: 0,
    }], "Ein fehlgeschlagener Versuch darf weder Teiltermine, Historie noch einen Idempotenz-Eintrag hinterlassen.");

    const recoveredAttemptResult = await commitMhtImport(
      [recoverableEvent],
      {
        ...failedAttemptHistory,
        skippedWarningCount: 0,
      },
      atomicAdmin,
    );
    assert.deepEqual(recoveredAttemptResult, { insertedCount: 1, updatedCount: 0 });
    const recoveredAttemptState = await pool.query(
      `SELECT
         (SELECT count(*)::integer FROM public.fortnite_events WHERE id = $1) AS event_count,
         (SELECT count(*)::integer FROM public.admin_import_history WHERE source_hint = $2) AS history_count,
         (SELECT count(*)::integer FROM public.admin_import_idempotency
          WHERE admin_user_id = $3 AND idempotency_key = $4) AS attempt_count`,
      [
        recoverableEvent.id,
        failedAttemptHistory.sourceHint,
        adminUserId,
        failedAttemptHistory.idempotencyKey,
      ],
    );
    assert.deepEqual(recoveredAttemptState.rows, [{
      event_count: 1,
      history_count: 1,
      attempt_count: 1,
    }], "Nach einem Fehler muss derselbe Schlüssel einen erfolgreichen neuen Schreibversuch erlauben.");

    const warnedExistingEvent = {
      ...repeatedEvent,
      title: "Nicht bestätigter neuer Titel",
      start_time: "2026-11-15T18:00:00.000Z",
      end_time: "2026-11-15T20:00:00.000Z",
      review_warnings: ["Die Turnierzuordnung ist nicht eindeutig."],
    };
    const checkedEventInSameImport = {
      ...importedEvent,
      id: "epic:cup:warning-filter-valid",
      title: "Geprüfter Termin neben Warnung",
      start_time: "2026-11-16T18:00:00.000Z",
      end_time: "2026-11-16T20:00:00.000Z",
    };
    await commitMhtImport(
      [warnedExistingEvent, checkedEventInSameImport],
      {
        ...history,
        sourceHint: "warning-filter",
        insertedCount: 1,
        skippedCount: 1,
        skippedWarningCount: 1,
        skippedCards: [{
          id: warnedExistingEvent.id,
          title: warnedExistingEvent.title,
          reason: warnedExistingEvent.review_warnings[0],
        }],
      },
      atomicAdmin,
    );

    const warnedEventAfterImport = await pool.query(
      `SELECT id, title, start_time, end_time, is_featured, custom_admin_note
       FROM public.fortnite_events
       WHERE id = $1`,
      [warnedExistingEvent.id],
    );
    assert.deepEqual(warnedEventAfterImport.rows, [{
      id: repeatedEvent.id,
      title: repeatedEvent.title,
      start_time: new Date(repeatedEvent.start_time),
      end_time: new Date(repeatedEvent.end_time),
      is_featured: true,
      custom_admin_note: "Von der Administration gepflegte Notiz",
    }], "Ein Termin mit Zuordnungswarnung muss einschließlich Admin-Feldern unverändert bleiben.");

    const resolvedEvent = {
      ...warnedExistingEvent,
      title: "Später geklärter Solo Cup",
      start_time: "2026-11-17T18:00:00.000Z",
      end_time: "2026-11-17T20:00:00.000Z",
      review_warnings: [],
    };
    const resolvedImport = await commitMhtImport(
      [resolvedEvent],
      {
        ...history,
        sourceHint: "warning-cleared",
      },
      atomicAdmin,
    );
    assert.deepEqual(
      resolvedImport,
      { insertedCount: 0, updatedCount: 1 },
      "Ein später geklärter Termin muss als vorhandener Termin aktualisiert werden.",
    );

    const resolvedEventAfterImport = await pool.query(
      `SELECT id, title, start_time, end_time, is_featured, custom_admin_note
       FROM public.fortnite_events
       WHERE id = $1`,
      [resolvedEvent.id],
    );
    assert.deepEqual(resolvedEventAfterImport.rows, [{
      id: resolvedEvent.id,
      title: resolvedEvent.title,
      start_time: new Date(resolvedEvent.start_time),
      end_time: new Date(resolvedEvent.end_time),
      is_featured: true,
      custom_admin_note: "Von der Administration gepflegte Notiz",
    }], "Nach geklärter Zuordnung müssen Titel und Zeiten aktualisiert werden, ohne Admin-Felder zu überschreiben.");

    const checkedEventAfterImport = await pool.query(
      `SELECT id, title, start_time, end_time
       FROM public.fortnite_events
       WHERE id = $1`,
      [checkedEventInSameImport.id],
    );
    assert.deepEqual(checkedEventAfterImport.rows, [{
      id: checkedEventInSameImport.id,
      title: checkedEventInSameImport.title,
      start_time: new Date(checkedEventInSameImport.start_time),
      end_time: new Date(checkedEventInSameImport.end_time),
    }], "Der geprüfte Termin desselben Imports muss weiterhin gespeichert werden.");

    const concurrentBaseEvent = {
      ...importedEvent,
      id: "epic:cup:concurrent-import",
    };
    await pool.query(
      `INSERT INTO public.fortnite_events (
        id, title, region, game_mode, game_ruleset, tournament_series,
        team_format, tournament_type, category, start_time, end_time,
        is_featured, custom_admin_note
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, TRUE, $12)`,
      [
        concurrentBaseEvent.id,
        concurrentBaseEvent.title,
        concurrentBaseEvent.region,
        concurrentBaseEvent.game_mode,
        concurrentBaseEvent.game_ruleset,
        concurrentBaseEvent.tournament_series,
        concurrentBaseEvent.team_format,
        concurrentBaseEvent.tournament_type,
        concurrentBaseEvent.category,
        concurrentBaseEvent.start_time,
        concurrentBaseEvent.end_time,
        "Admin-Notiz vor den parallelen Importen",
      ],
    );

    const concurrentEvents = [
      {
        ...concurrentBaseEvent,
        title: "Paralleler Import A",
        start_time: "2026-11-13T18:00:00.000Z",
        end_time: "2026-11-13T20:00:00.000Z",
      },
      {
        ...concurrentBaseEvent,
        title: "Paralleler Import B",
        start_time: "2026-11-14T18:00:00.000Z",
        end_time: "2026-11-14T20:00:00.000Z",
      },
    ];
    const concurrentHistories = [
      {
        ...history,
        adminEmail: "admin-a@cupcal.test",
        sourceHint: "parallel-a",
        startDate: "2026-11-13",
        endDate: "2026-11-13",
      },
      {
        ...history,
        adminUserId: concurrentAdminUserId,
        adminEmail: "admin-b@cupcal.test",
        sourceHint: "parallel-b",
        startDate: "2026-11-14",
        endDate: "2026-11-14",
      },
    ];
    const concurrentAdmin = createConcurrentPostgresAtomicImportAdmin(pool, 2);
    await Promise.all(
      concurrentEvents.map((event, index) =>
        commitMhtImport([event], concurrentHistories[index], concurrentAdmin),
      ),
    );

    const concurrentFinalRows = await pool.query(
      `SELECT id, title, start_time, end_time, is_featured, custom_admin_note
       FROM public.fortnite_events
       WHERE id = $1`,
      [concurrentBaseEvent.id],
    );
    assert.equal(
      concurrentFinalRows.rows.length,
      1,
      "Zwei parallele Importe derselben stabilen Kennung dürfen nur eine Terminzeile hinterlassen.",
    );
    const concurrentFinalEvent = concurrentFinalRows.rows[0];
    const winningImport = concurrentEvents.find(
      (event) => event.title === concurrentFinalEvent.title,
    );
    assert.ok(winningImport, "Der Termin muss vollständig einem der beiden Importe entsprechen.");
    assert.deepEqual(
      {
        id: concurrentFinalEvent.id,
        title: concurrentFinalEvent.title,
        start_time: concurrentFinalEvent.start_time,
        end_time: concurrentFinalEvent.end_time,
        is_featured: concurrentFinalEvent.is_featured,
        custom_admin_note: concurrentFinalEvent.custom_admin_note,
      },
      {
        id: winningImport.id,
        title: winningImport.title,
        start_time: new Date(winningImport.start_time),
        end_time: new Date(winningImport.end_time),
        is_featured: true,
        custom_admin_note: "Admin-Notiz vor den parallelen Importen",
      },
      "Terminwerte müssen aus demselben erfolgreichen Import stammen und Admin-Felder erhalten bleiben.",
    );

    const concurrentHistoryRows = await pool.query(
      `SELECT admin_user_id, admin_email, source_hint, start_date::text AS start_date,
              end_date::text AS end_date, inserted_count, updated_count
       FROM public.admin_import_history
       WHERE source_hint IN ('parallel-a', 'parallel-b')
       ORDER BY source_hint`,
    );
    assert.deepEqual(concurrentHistoryRows.rows, [
      {
        admin_user_id: adminUserId,
        admin_email: "admin-a@cupcal.test",
        source_hint: "parallel-a",
        start_date: "2026-11-13",
        end_date: "2026-11-13",
        inserted_count: 0,
        updated_count: 1,
      },
      {
        admin_user_id: concurrentAdminUserId,
        admin_email: "admin-b@cupcal.test",
        source_hint: "parallel-b",
        start_date: "2026-11-14",
        end_date: "2026-11-14",
        inserted_count: 0,
        updated_count: 1,
      },
    ], "Beide erfolgreichen Importhistorien müssen die zugehörigen Admin- und Importfelder enthalten.");

    const concurrentNewEventId = "epic:cup:concurrent-new-import";
    const concurrentNewEvents = [
      { ...concurrentBaseEvent, id: concurrentNewEventId, title: "Paralleler Neuimport A" },
      { ...concurrentBaseEvent, id: concurrentNewEventId, title: "Paralleler Neuimport B" },
    ];
    const concurrentNewHistories = [
      { ...history, sourceHint: "parallel-new-a" },
      { ...history, adminUserId: concurrentAdminUserId, sourceHint: "parallel-new-b" },
    ];
    const concurrentNewAdmin = createConcurrentPostgresAtomicImportAdmin(pool, 2);
    const concurrentNewResults = await Promise.all(
      concurrentNewEvents.map((event, index) =>
        commitMhtImport([event], concurrentNewHistories[index], concurrentNewAdmin),
      ),
    );

    const concurrentNewHistoryRows = await pool.query(
      `SELECT source_hint, inserted_count AS "insertedCount",
              updated_count AS "updatedCount"
       FROM public.admin_import_history
       WHERE source_hint IN ('parallel-new-a', 'parallel-new-b')
       ORDER BY source_hint`,
    );
    const concurrentNewExpectedHistory = concurrentNewResults
      .map((result, index) => ({
        source_hint: concurrentNewHistories[index].sourceHint,
        insertedCount: result.insertedCount,
        updatedCount: result.updatedCount,
      }))
      .sort((left, right) => left.source_hint.localeCompare(right.source_hint));
    assert.deepEqual(concurrentNewHistoryRows.rows, concurrentNewExpectedHistory);
    assert.deepEqual(
      concurrentNewResults
        .map(({ insertedCount, updatedCount }) => [insertedCount, updatedCount])
        .sort((left, right) => left[0] - right[0]),
      [[0, 1], [1, 0]],
      "Bei parallelen Imports eines neuen Termins darf nur der tatsächliche Einfüger als neu zählen.",
    );

    const originalImportEnv = new Map(
      ["NODE_ENV", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "CUPCAL_IMPORT_ADMIN_EMAILS"]
        .map((key) => [key, process.env[key]]),
    );
    const fixturePath = path.join(projectDir, "scripts/fixtures/real-schedule-format-sample.mht");
    const sourceText = (await readFile(fixturePath, "utf8"))
      .replace(
        "https://www.fortnite.com/competitive/schedule?region=EU",
        "https://e2e-import.cupcal.test/competitive/schedule?region=EU",
      );
    const parsedSchedule = parseMhtSchedule(Buffer.from(sourceText, "utf8"), {
      timeZone: "Europe/Berlin",
    });
    const warningEventId = "epic:S43_RankedCupReloadDuos:S43_RankedCupReloadDuos_Event1_EU";
    const warningSourceEvent = parsedSchedule.events.find(({ id }) => id === warningEventId);
    assert.ok(warningSourceEvent, "Der MHT-Testspielplan enthält das vorgesehene Ereignis mit Zuordnungswarnung.");
    const warningSeed = {
      ...warningSourceEvent,
      title: "Vorhandener Admin-Titel",
      start_time: new Date(Date.parse(warningSourceEvent.start_time) + 60_000).toISOString(),
      review_warnings: [],
    };
    await upsertMhtEvents([warningSeed], createPostgresUpsertAdmin(pool));
    await pool.query(
      `UPDATE public.fortnite_events
       SET is_featured = TRUE, custom_admin_note = $2
       WHERE id = $1`,
      [warningEventId, "Admin-Notiz muss erhalten bleiben"],
    );

    const importAdminToken = "postgres-import-e2e-admin-token";
    const fakeSupabase = createServer(async (request, response) => {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const requestBody = Buffer.concat(chunks).toString("utf8");
      const requestUrl = new URL(request.url ?? "/", "http://supabase.test");
      response.setHeader("Content-Type", "application/json");

      if (requestUrl.pathname === "/auth/v1/user") {
        if (request.headers.authorization !== `Bearer ${importAdminToken}`) {
          response.statusCode = 401;
          response.end(JSON.stringify({ message: "Invalid test session" }));
          return;
        }
        response.end(JSON.stringify({
          id: adminUserId,
          email: "admin@cupcal.test",
        }));
        return;
      }

      if (requestUrl.pathname === "/rest/v1/fortnite_events" && request.method === "GET") {
        const idFilter = requestUrl.searchParams.get("id") ?? "";
        const filterMatch = idFilter.match(/^in\.\((.*)\)$/);
        if (!filterMatch) {
          response.statusCode = 400;
          response.end(JSON.stringify({ message: "Unexpected event filter" }));
          return;
        }
        const ids = (filterMatch[1] ?? "")
          .split(",")
          .map((id) => id.replace(/^\"|\"$/g, ""));
        const existingRows = await pool.query(
          `SELECT id, title, game_mode, game_ruleset, tournament_series,
                  team_format, tournament_type, category, start_time, end_time
           FROM public.fortnite_events
           WHERE id = ANY($1::text[])`,
          [ids],
        );
        response.end(JSON.stringify(existingRows.rows));
        return;
      }

      if (requestUrl.pathname === "/rest/v1/rpc/commit_mht_import" && request.method === "POST") {
        const payload = JSON.parse(requestBody);
        try {
          const commit = await pool.query(
            "SELECT public.commit_mht_import($1::jsonb, $2::jsonb) AS result",
            [JSON.stringify(payload.p_events), JSON.stringify(payload.p_history)],
          );
          response.end(JSON.stringify(commit.rows[0].result));
        } catch (error) {
          response.statusCode = 400;
          response.end(JSON.stringify({
            code: error.code,
            message: error.message,
            details: error.detail ?? null,
          }));
        }
        return;
      }

      response.statusCode = 404;
      response.end(JSON.stringify({ message: "Unexpected Supabase request" }));
    });
    let fakeSupabaseUrl;
    let apiServer;
    let apiTempDir;
    try {
      fakeSupabaseUrl = await new Promise((resolve, reject) => {
        fakeSupabase.once("error", reject);
        fakeSupabase.listen(0, "127.0.0.1", () => {
          fakeSupabase.off("error", reject);
          resolve(`http://127.0.0.1:${fakeSupabase.address().port}`);
        });
      });
      process.env["NODE_ENV"] = "production";
      process.env["SUPABASE_URL"] = fakeSupabaseUrl;
      process.env["SUPABASE_SERVICE_ROLE_KEY"] = "test-service-role-key";
      process.env["CUPCAL_IMPORT_ADMIN_EMAILS"] = "admin@cupcal.test";

      const loaded = await loadAdminImportApiApp(warningEventId);
      apiTempDir = loaded.tempDir;
      apiServer = loaded.app.listen(0, "127.0.0.1");
      await new Promise((resolve, reject) => {
        apiServer.once("error", reject);
        apiServer.once("listening", resolve);
      });
      const apiBaseUrl = `http://127.0.0.1:${apiServer.address().port}/api/v1/admin/events/import`;
      const previewResponse = await fetch(`${apiBaseUrl}/preview`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${importAdminToken}`,
          "Content-Type": "text/plain; charset=utf-8",
        },
        body: sourceText,
      });
      const preview = await previewResponse.json();
      assert.equal(previewResponse.status, 200, JSON.stringify(preview));
      assert.equal(preview.warningCount, 1);
      assert.equal(
        preview.importableCount,
        parsedSchedule.events.filter(
          (event) => Date.parse(event.start_time) > Date.parse(parsedSchedule.snapshotAt)
            && event.id !== warningEventId,
        ).length,
        "Die Vorschau schließt den Termin mit Zuordnungswarnung aus der Importmenge aus.",
      );
      const warningPreview = preview.events.find(({ id }) => id === warningEventId);
      assert.deepEqual(warningPreview?.warnings, ["Zuordnung manuell prüfen"]);

      const importResponse = await fetch(
        `${apiBaseUrl}?confirmStaleSnapshot=true`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${importAdminToken}`,
            "Content-Type": "text/plain; charset=utf-8",
            "Idempotency-Key": "postgres-admin-import-e2e",
          },
          body: sourceText,
        },
      );
      const importResult = await importResponse.json();
      assert.equal(importResponse.status, 200, JSON.stringify(importResult));
      assert.equal(importResult.importedCount, preview.importableCount);
      assert.equal(importResult.insertedCount, preview.importableCount);
      assert.equal(importResult.updatedCount, 0);
      assert.equal(importResult.skippedWarningCount, 1);

      const expectedImportedEvents = parsedSchedule.events
        .filter(
          (event) => Date.parse(event.start_time) > Date.parse(parsedSchedule.snapshotAt)
            && event.id !== warningEventId,
        )
        .map((event) => ({
          id: event.id,
          title: event.title,
          start_time: new Date(event.start_time),
          end_time: new Date(event.end_time),
        }))
        .sort((left, right) => left.id.localeCompare(right.id));
      const storedImportedEvents = await pool.query(
        `SELECT id, title, start_time, end_time
         FROM public.fortnite_events
         WHERE id = ANY($1::text[])
         ORDER BY id`,
        [expectedImportedEvents.map(({ id }) => id)],
      );
      assert.deepEqual(
        storedImportedEvents.rows,
        expectedImportedEvents,
        "Die über die API bestätigten und geprüften Termine müssen mit den MHT-Werten in PostgreSQL stehen.",
      );

      const unchangedWarningEvent = await pool.query(
        `SELECT id, title, start_time, end_time, is_featured, custom_admin_note
         FROM public.fortnite_events
         WHERE id = $1`,
        [warningEventId],
      );
      assert.deepEqual(unchangedWarningEvent.rows, [{
        id: warningEventId,
        title: warningSeed.title,
        start_time: new Date(warningSeed.start_time),
        end_time: new Date(warningSeed.end_time),
        is_featured: true,
        custom_admin_note: "Admin-Notiz muss erhalten bleiben",
      }], "Ein Termin mit Zuordnungswarnung und seine Admin-Felder müssen unverändert bleiben.");

      const e2eHistory = await pool.query(
        `SELECT inserted_count, updated_count, skipped_warning_count, skipped_cards
         FROM public.admin_import_history
         WHERE admin_user_id = $1 AND source_hint = 'e2e-import.cupcal.test'`,
        [adminUserId],
      );
      assert.equal(e2eHistory.rowCount, 1, "Der bestätigte API-Import muss genau einen Verlaufseintrag schreiben.");
      assert.equal(e2eHistory.rows[0].inserted_count, preview.importableCount);
      assert.equal(e2eHistory.rows[0].updated_count, 0);
      assert.equal(e2eHistory.rows[0].skipped_warning_count, 1);
      assert.ok(
        e2eHistory.rows[0].skipped_cards.some(
          ({ id, reason }) => id === warningEventId && reason === "Zuordnung manuell prüfen",
        ),
        "Die Historie muss den übersprungenen Warnungstermin mit seinem Prüfgrund enthalten.",
      );
    } finally {
      if (apiServer?.listening) {
        await new Promise((resolve, reject) => {
          apiServer.close((error) => error ? reject(error) : resolve());
        });
      }
      if (fakeSupabase.listening) {
        await new Promise((resolve, reject) => {
          fakeSupabase.close((error) => error ? reject(error) : resolve());
        });
      }
      if (apiTempDir) await rm(apiTempDir, { recursive: true, force: true });
      for (const [key, value] of originalImportEnv) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }

    const countedReimportEvent = {
      ...importedEvent,
      id: "epic:cup:counted-reimport",
      title: "Erster Importtitel",
      start_time: "2026-11-18T18:00:00.000Z",
      end_time: "2026-11-18T20:00:00.000Z",
    };
    const countedReimportHistory = {
      ...history,
      sourceHint: "counted-reimport-test",
      idempotencyKey: "counted-reimport-first-attempt",
    };
    const firstImportCounts = await commitMhtImport(
      [countedReimportEvent],
      countedReimportHistory,
      atomicAdmin,
    );
    assert.deepEqual(
      firstImportCounts,
      { insertedCount: 1, updatedCount: 0 },
      "Der erste Import derselben stabilen Kennung muss als neu gezählt werden.",
    );

    const updatedCountedEvent = {
      ...countedReimportEvent,
      title: "Aktualisierter Importtitel",
      start_time: "2026-11-18T18:30:00.000Z",
      end_time: "2026-11-18T20:30:00.000Z",
    };
    const secondImportCounts = await commitMhtImport(
      [updatedCountedEvent],
      {
        ...countedReimportHistory,
        idempotencyKey: "counted-reimport-second-attempt",
      },
      atomicAdmin,
    );
    assert.deepEqual(
      secondImportCounts,
      { insertedCount: 0, updatedCount: 1 },
      "Ein bewusster erneuter Import derselben Kennung muss als Aktualisierung gezählt werden.",
    );
    const countedReimportStoredEvent = await pool.query(
      `SELECT id, title, start_time, end_time
       FROM public.fortnite_events
       WHERE id = $1`,
      [countedReimportEvent.id],
    );
    assert.deepEqual(countedReimportStoredEvent.rows, [{
      id: updatedCountedEvent.id,
      title: updatedCountedEvent.title,
      start_time: new Date(updatedCountedEvent.start_time),
      end_time: new Date(updatedCountedEvent.end_time),
    }], "Nach dem zweiten Import müssen Titel und Zeiten auf den neuen Terminwerten stehen.");
    const countedReimportHistoryRows = await pool.query(
      `SELECT inserted_count, updated_count
       FROM public.admin_import_history
       WHERE source_hint = $1
       ORDER BY id`,
      [countedReimportHistory.sourceHint],
    );
    assert.deepEqual(countedReimportHistoryRows.rows, [
      { inserted_count: 1, updated_count: 0 },
      { inserted_count: 0, updated_count: 1 },
    ], "Die Importhistorie muss beide tatsächlichen Datenbankzähler getrennt speichern.");

    const failedNewEvent = {
      ...atomicEvent,
      id: "epic:cup:must-roll-back",
      title: "Darf nicht gespeichert werden",
    };
    const historyCountBeforeFailure = await pool.query(
      "SELECT count(*)::integer AS count FROM public.admin_import_history",
    );
    await assert.rejects(
      commitMhtImport([
        { ...atomicEvent, title: "Änderung muss zurückgerollt werden" },
        failedNewEvent,
      ], {
        ...history,
        sourceHint: "failed-import-with-skipped-card-details",
        adminUserId: "11111111-1111-4111-8111-111111111111",
        skippedCount: skippedCards.length,
        skippedWarningCount: 1,
        skippedPastCount: 1,
        skippedInvalidCount: 1,
        skippedCards,
      }, atomicAdmin),
      (error) => error.name === "MhtImportTransactionError",
    );

    const afterRollback = await pool.query(
      `SELECT id, title
       FROM public.fortnite_events
       WHERE id = ANY($1::text[])
       ORDER BY id`,
      [[atomicEvent.id, failedNewEvent.id]],
    );
    assert.deepEqual(afterRollback.rows, [{
      id: atomicEvent.id,
      title: atomicEvent.title,
    }], "Ein fehlgeschlagener Historieneintrag muss alle Terminänderungen zurückrollen.");
    const historyCount = await pool.query(
      "SELECT count(*)::integer AS count FROM public.admin_import_history",
    );
    assert.equal(
      historyCount.rows[0].count,
      historyCountBeforeFailure.rows[0].count,
      "Der fehlgeschlagene Import darf keinen Historieneintrag hinterlassen.",
    );
    const failedImportHistory = await pool.query(
      "SELECT id FROM public.admin_import_history WHERE source_hint = $1",
      ["failed-import-with-skipped-card-details"],
    );
    assert.deepEqual(
      failedImportHistory.rows,
      [],
      "Ein fehlgeschlagener Import darf trotz übergebener Kartendetails keinen Historieneintrag hinterlassen.",
    );
  } finally {
    await pool?.end();
    await setupClient?.end();
    if (postgresStarted) {
      const stop = spawnSync(
        "pg_ctl",
        ["-D", dataDir, "-m", "fast", "-w", "stop"],
        { encoding: "utf8" },
      );
      assert.equal(
        stop.status,
        0,
        `PostgreSQL konnte nicht beendet werden:\n${stop.stderr}`,
      );
    }
    await rm(tempDir, { recursive: true, force: true });
  }
});
