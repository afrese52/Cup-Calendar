import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { createClient } from "@supabase/supabase-js";

const projectDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const migrationsDir = path.join(projectDir, "supabase/migrations");
const supabaseCliVersion = "3.1.0";
const supabaseCliPostgresMajor =
  process.env.SUPABASE_CLI_POSTGRES_MAJOR || "17";
const accountId = "10000000-0000-0000-0000-000000000001";
const preexistingAccountId = "20000000-0000-0000-0000-000000000002";
const missingNameAccountId = "30000000-0000-0000-0000-000000000003";
const emptyNameAccountId = "40000000-0000-0000-0000-000000000004";
const whitespaceNameAccountId = "50000000-0000-0000-0000-000000000005";
const eventId = "supabase-cli-migration-test-event";

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    maxBuffer: 10 * 1024 * 1024,
    timeout: 20 * 60 * 1000,
    ...options,
  });
  assert.ifError(result.error, `${command} konnte nicht ausgeführt werden.`);
  return result;
}

function sanitizedOutput(result) {
  return `${result.stdout ?? ""}\n${result.stderr ?? ""}`
    .split("\n")
    .filter(
      (line) =>
        !/DB_URL|PUBLISHABLE_KEY|SECRET_KEY|JWT_SECRET|ANON_KEY|SERVICE_ROLE_KEY/.test(
          line,
        ),
    )
    .join("\n")
    .trim();
}

function expectSuccess(command, args, options) {
  const result = run(command, args, options);
  assert.equal(
    result.status,
    0,
    `${command} ${args.join(" ")} schlug fehl:\n${sanitizedOutput(result)}`,
  );
  return result;
}

function cliArgs(workDir, ...args) {
  return ["--yes", `supabase@${supabaseCliVersion}`, ...args, "--workdir", workDir];
}

function runSupabase(workDir, ...args) {
  return expectSuccess("npx", cliArgs(workDir, ...args), {
    cwd: workDir,
    env: { ...localEnvironment },
  });
}

function parseEnvironmentOutput(output) {
  return Object.fromEntries(
    output
      .split("\n")
      .map((line) => line.match(/^([A-Z_]+)=(.*)$/))
      .filter(Boolean)
      .map(([, key, rawValue]) => [
        key,
        rawValue.startsWith('"') ? JSON.parse(rawValue) : rawValue,
      ]),
  );
}

async function waitForSignal(signal, message) {
  let timeout;
  try {
    return await Promise.race([
      signal,
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error(message)), 10_000);
      }),
    ]);
  } finally {
    clearTimeout(timeout);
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

const localEnvironment = { ...process.env };
for (const key of Object.keys(localEnvironment)) {
  if (key.startsWith("SUPABASE_") || key.startsWith("SB_")) {
    delete localEnvironment[key];
  }
}
localEnvironment.SUPABASE_TELEMETRY_DISABLED = "true";

test(
  "alle Migrationen funktionieren mit Auth, Realtime und Standardrollen des Supabase-CLI",
  { timeout: 25 * 60 * 1000 },
  async () => {
    const migrationFiles = (await readdir(migrationsDir))
      .filter((file) => /^\d+.*\.sql$/.test(file))
      .sort();
    assert.ok(migrationFiles.length > 0, "Keine Supabase-Migrationen gefunden.");
    assert.match(
      supabaseCliPostgresMajor,
      /^\d+$/,
      "SUPABASE_CLI_POSTGRES_MAJOR muss eine PostgreSQL-Hauptversion sein.",
    );
    const profileMigration = migrationFiles.find((file) =>
      /^0006_.*user_profiles\.sql$/.test(file),
    );
    assert.ok(profileMigration, "Migration 0006 für Profile wurde nicht gefunden.");
    const profileMigrationIndex = migrationFiles.indexOf(profileMigration);
    const deleteIdentityMigrationIndex = migrationFiles.findIndex((file) =>
      /^0015_.*opaque_bookmark_delete_identity\.sql$/.test(file),
    );
    assert.ok(
      deleteIdentityMigrationIndex > profileMigrationIndex,
      "Migration 0015 für sichere Löschmeldungen wurde nicht gefunden.",
    );
    const bookmarkDeleteMigrationIndex = migrationFiles.findIndex((file) =>
      /^0018_.*revoke_user_event_bookmark_delete\.sql$/.test(file),
    );
    assert.ok(
      bookmarkDeleteMigrationIndex > deleteIdentityMigrationIndex,
      "Die nachträgliche Sperre direkter Favoritenlöschungen wurde nicht gefunden.",
    );

    const workDir = await mkdtemp(
      path.join(os.tmpdir(), "cupcal-supabase-cli-migrations-"),
    );
    const supabaseDir = path.join(workDir, "supabase");
    const migrationTarget = path.join(supabaseDir, "migrations");
    const projectId = `cupcal-test-${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const [databasePort, shadowPort, apiPort] = await Promise.all([
      findAvailablePort(),
      findAvailablePort(),
      findAvailablePort(),
    ]);
    let startAttempted = false;

    try {
      await mkdir(migrationTarget, { recursive: true });
      await Promise.all(
        migrationFiles.slice(0, profileMigrationIndex).map((file) =>
          copyFile(path.join(migrationsDir, file), path.join(migrationTarget, file)),
        ),
      );
      await writeLocalConfig(supabaseDir, projectId, {
        databasePort,
        shadowPort,
        apiPort,
        postgresMajorVersion: supabaseCliPostgresMajor,
      });

      startAttempted = true;
      const start = run(
        "npx",
        cliArgs(
          workDir,
          "--debug",
          "start",
          "--exclude",
          "studio,storage-api,imgproxy,mailpit,postgres-meta,edge-runtime,logflare,vector,supavisor",
        ),
        { cwd: workDir, env: { ...localEnvironment } },
      );
      if (start.status !== 0) {
        const container = `supabase_db_${projectId}`;
        const details = run("docker", [
          "inspect",
          "--format",
          "{{.State.Status}} exit={{.State.ExitCode}} {{.State.Error}}",
          container,
        ]);
        const containerLogs = run("docker", ["logs", container]);
        assert.equal(
          start.status,
          0,
          `Supabase-CLI konnte die isolierte Umgebung nicht starten:\n${sanitizedOutput(start)}\nDatenbankcontainer: ${sanitizedOutput(details)}\n${sanitizedOutput(containerLogs)}`,
        );
      }
      const psql = (sql) => {
        const result = expectSuccess(
          "psql",
          [
            "-X",
            "-q",
            "-A",
            "-t",
            "-v",
            "ON_ERROR_STOP=1",
            "-h",
            "127.0.0.1",
            "-p",
            String(databasePort),
            "-U",
            "postgres",
            "-d",
            "postgres",
          ],
          {
            cwd: workDir,
            env: {
              ...localEnvironment,
              PGCONNECT_TIMEOUT: "5",
              PGPASSWORD: "postgres",
            },
            input: sql,
          },
        );
        return result.stdout.trim();
      };

      assert.equal(
        psql("SELECT current_setting('server_version_num')::integer / 10000;"),
        supabaseCliPostgresMajor,
        `Der Supabase-CLI-Test muss PostgreSQL ${supabaseCliPostgresMajor} verwenden.`,
      );

      assert.equal(
        psql(`
          SELECT to_regclass('auth.users') IS NOT NULL
            AND to_regprocedure('auth.uid()') IS NOT NULL
            AND EXISTS (
              SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'auth'
                AND table_name = 'users'
                AND column_name = 'raw_user_meta_data'
            );
        `),
        "t",
        "Die echten Supabase-Auth-Tabellen und auth.uid() müssen verfügbar sein.",
      );

      assert.equal(
        psql(`
          SELECT count(*) = 3 AND bool_and(NOT rolcanlogin)
          FROM (
            SELECT roles.rolcanlogin
            FROM pg_roles AS roles
            WHERE roles.rolname IN ('anon', 'authenticated', 'service_role')
          ) AS supabase_roles;
        `),
        "t",
        "Die Supabase-API-Rollen müssen ohne direkte Anmeldung vorhanden sein.",
      );
      assert.equal(
        psql(`
          SELECT EXISTS (
            SELECT 1
            FROM pg_auth_members AS membership
            JOIN pg_roles AS member ON member.oid = membership.member
            JOIN pg_roles AS granted ON granted.oid = membership.roleid
            WHERE member.rolname = 'authenticator'
              AND granted.rolname = 'authenticated'
          )
          AND EXISTS (
            SELECT 1
            FROM pg_auth_members AS membership
            JOIN pg_roles AS member ON member.oid = membership.member
            JOIN pg_roles AS granted ON granted.oid = membership.roleid
            WHERE member.rolname = 'authenticator'
              AND granted.rolname = 'anon'
          );
        `),
        "t",
        "Die authenticator-Rolle muss die Supabase-API-Rollen übernehmen können.",
      );

      assert.equal(
        psql(`
          SELECT EXISTS (
            SELECT 1 FROM pg_publication
            WHERE pubname = 'supabase_realtime'
          )
          AND EXISTS (
            SELECT 1 FROM pg_publication_tables
            WHERE pubname = 'supabase_realtime'
              AND schemaname = 'public'
              AND tablename = 'user_event_bookmarks'
          );
        `),
        "t",
        "Die Migration muss die Favoriten in der echten Realtime-Publikation registrieren.",
      );

      psql(`
        INSERT INTO auth.users (
          id, aud, role, email, encrypted_password, raw_user_meta_data
        ) VALUES (
          '${preexistingAccountId}', 'authenticated', 'authenticated',
          'existing-migration-test@cupcal.invalid', '',
          '{"display_name":"Bestandskonto"}'
        ), (
          '${missingNameAccountId}', 'authenticated', 'authenticated',
          'missing-name-migration-test@cupcal.invalid', '', '{}'
        ), (
          '${emptyNameAccountId}', 'authenticated', 'authenticated',
          'empty-name-migration-test@cupcal.invalid', '',
          '{"display_name":""}'
        ), (
          '${whitespaceNameAccountId}', 'authenticated', 'authenticated',
          'whitespace-name-migration-test@cupcal.invalid', '',
          '{"display_name":"   "}'
        );
      `);

      await Promise.all(
        migrationFiles
          .slice(profileMigrationIndex, deleteIdentityMigrationIndex)
          .map((file) =>
          copyFile(path.join(migrationsDir, file), path.join(migrationTarget, file)),
        ),
      );
      runSupabase(workDir, "migration", "up", "--local");

      psql(`
        INSERT INTO public.user_event_bookmarks (user_id, event_id, is_favorite)
        VALUES ('${preexistingAccountId}', 'preexisting-realtime-identity', TRUE);
      `);

      await copyFile(
        path.join(migrationsDir, migrationFiles[deleteIdentityMigrationIndex]),
        path.join(
          migrationTarget,
          migrationFiles[deleteIdentityMigrationIndex],
        ),
      );
      runSupabase(workDir, "migration", "up", "--local");

      assert.equal(
        psql(`
          SELECT id::text || ':' || display_name
          FROM public.user_profiles
          WHERE id = '${preexistingAccountId}';
        `),
        `${preexistingAccountId}:Bestandskonto`,
        "Migration 0006 muss bestehende Auth-Konten mit ihren Metadaten zurückbefüllen.",
      );
      assert.equal(
        psql(`
          SELECT count(*) = 3 AND count(display_name) = 0
          FROM public.user_profiles
          WHERE id = ANY (ARRAY[
            '${missingNameAccountId}',
            '${emptyNameAccountId}',
            '${whitespaceNameAccountId}'
          ]::uuid[]);
        `),
        "t",
        "Migration 0006 muss fehlende, leere und nur aus Leerzeichen bestehende Namen als NULL zurückbefüllen.",
      );
      psql(`
        UPDATE auth.users
        SET raw_user_meta_data = '{"display_name":"Aktueller Auth-Name"}'::jsonb
        WHERE id = '${preexistingAccountId}';

        UPDATE public.user_profiles
        SET display_name = 'Manuell gepflegter Anzeigename',
            is_admin = TRUE,
            is_pro = TRUE,
            pro_valid_until = '2099-01-02 03:04:05+00',
            original_store = 'manual',
            created_at = '2020-01-02 03:04:05+00',
            updated_at = '2021-02-03 04:05:06+00'
        WHERE id = '${preexistingAccountId}';
      `);
      psql(await readFile(path.join(migrationsDir, profileMigration), "utf8"));
      assert.equal(
        psql(`
          SELECT display_name = 'Manuell gepflegter Anzeigename'
            AND is_admin IS TRUE
            AND is_pro IS TRUE
            AND pro_valid_until = '2099-01-02 03:04:05+00'::timestamptz
            AND original_store = 'manual'
            AND created_at = '2020-01-02 03:04:05+00'::timestamptz
            AND updated_at = '2021-02-03 04:05:06+00'::timestamptz
          FROM public.user_profiles
          WHERE id = '${preexistingAccountId}';
        `),
        "t",
        "Ein erneuter Backfill mit Migration 0006 darf vorhandene Profilwerte nicht überschreiben.",
      );
      assert.equal(
        psql(`
          SELECT realtime_id IS NOT NULL
            AND (
              SELECT relreplident = 'i'
              FROM pg_class
              WHERE oid = 'public.user_event_bookmarks'::regclass
            )
          FROM public.user_event_bookmarks
          WHERE user_id = '${preexistingAccountId}'
            AND event_id = 'preexisting-realtime-identity';
        `),
        "t",
        "Migration 0015 muss bestehende Favoriten in der Replica Identity nachrüsten.",
      );

      psql(`
        GRANT DELETE ON TABLE public.user_event_bookmarks TO authenticated;
      `);
      assert.equal(
        psql(`
          SELECT has_table_privilege(
            'authenticated',
            'public.user_event_bookmarks',
            'DELETE'
          );
        `),
        "t",
        "Der Upgrade-Test muss einen bestehenden DELETE-Zugriff simulieren.",
      );

      await Promise.all(
        migrationFiles
          .slice(deleteIdentityMigrationIndex + 1, bookmarkDeleteMigrationIndex + 1)
          .map((file) =>
            copyFile(path.join(migrationsDir, file), path.join(migrationTarget, file)),
          ),
      );
      runSupabase(workDir, "migration", "up", "--local");

      assert.equal(
        psql(`
          SELECT NOT has_table_privilege(
            'authenticated',
            'public.user_event_bookmarks',
            'DELETE'
          );
        `),
        "t",
        "Die neue Migration muss den bestehenden direkten DELETE-Zugriff entziehen.",
      );

      psql(`
        INSERT INTO auth.users (
          id, aud, role, email, encrypted_password, raw_user_meta_data
        ) VALUES (
          '${accountId}', 'authenticated', 'authenticated',
          'migration-test@cupcal.invalid', '', '{"display_name":"CLI-Konto"}'
        );
        SET ROLE authenticated;
        SET request.jwt.claim.sub = '${accountId}';
        SELECT public.sync_user_event_bookmark(
          '${eventId}', TRUE, '1900-01-01 00:00:00+00'::timestamptz
        );
        RESET ROLE;
      `);

      assert.equal(
        psql(`
          SELECT user_id::text || ':' || event_id || ':' || is_favorite::text
          FROM public.user_event_bookmarks
          WHERE user_id = '${accountId}' AND event_id = '${eventId}';
        `),
        `${accountId}:${eventId}:true`,
        "Die Favoriten-RPC muss mit der echten Auth-Rolle und auth.uid() funktionieren.",
      );

      const localStatus = runSupabase(workDir, "status", "-o", "env");
      const localCredentials = parseEnvironmentOutput(localStatus.stdout);
      assert.ok(
        localCredentials.API_URL && localCredentials.ANON_KEY && localCredentials.SERVICE_ROLE_KEY,
        "Der lokale Supabase-Stack muss API-URL sowie lokale API-Schlüssel bereitstellen.",
      );
      const localAdmin = createClient(
        localCredentials.API_URL,
        localCredentials.SERVICE_ROLE_KEY,
        { auth: { persistSession: false, autoRefreshToken: false } },
      );
      const localClient = createClient(
        localCredentials.API_URL,
        localCredentials.ANON_KEY,
        { auth: { persistSession: false, autoRefreshToken: false } },
      );
      const realtimeEmail = `realtime-${randomUUID()}@cupcal.invalid`;
      const realtimePassword = `${randomUUID()}Aa1!`;
      const realtimeEventId = `realtime-${randomUUID()}`;
      const realtimeUiEventId = `realtime-ui-${randomUUID()}`;
      const watcherEmail = `realtime-watcher-${randomUUID()}@cupcal.invalid`;
      const watcherPassword = `${randomUUID()}Aa1!`;
      let realtimeUserId;
      let watcherUserId;
      let realtimeUserDeleted = false;
      let realtimeChannel;
      let deleteChannel;
      let watcherClient;

      try {
        const createdAccount = await localAdmin.auth.admin.createUser({
          email: realtimeEmail,
          password: realtimePassword,
          email_confirm: true,
          user_metadata: { display_name: "Realtime-Testkonto" },
        });
        assert.ifError(createdAccount.error);
        assert.ok(createdAccount.data.user, "Das lokale Realtime-Testkonto muss erstellt werden.");
        realtimeUserId = createdAccount.data.user.id;

        const createdWatcher = await localAdmin.auth.admin.createUser({
          email: watcherEmail,
          password: watcherPassword,
          email_confirm: true,
          user_metadata: { display_name: "Realtime-Beobachter" },
        });
        assert.ifError(createdWatcher.error);
        assert.ok(createdWatcher.data.user, "Das lokale Beobachterkonto muss erstellt werden.");
        watcherUserId = createdWatcher.data.user.id;

        const signedIn = await localClient.auth.signInWithPassword({
          email: realtimeEmail,
          password: realtimePassword,
        });
        assert.ifError(signedIn.error);
        assert.equal(signedIn.data.user?.id, realtimeUserId);
        assert.ok(signedIn.data.session?.access_token);
        await localClient.realtime.setAuth(signedIn.data.session.access_token);

        watcherClient = createClient(
          localCredentials.API_URL,
          localCredentials.ANON_KEY,
          { auth: { persistSession: false, autoRefreshToken: false } },
        );
        const watcherSignIn = await watcherClient.auth.signInWithPassword({
          email: watcherEmail,
          password: watcherPassword,
        });
        assert.ifError(watcherSignIn.error);
        assert.equal(watcherSignIn.data.user?.id, watcherUserId);
        assert.ok(watcherSignIn.data.session?.access_token);
        await watcherClient.realtime.setAuth(watcherSignIn.data.session.access_token);

        const initialBookmark = await localClient.rpc("sync_user_event_bookmark", {
          p_event_id: realtimeEventId,
          p_is_favorite: false,
          p_updated_at: "1900-01-01T00:00:00.000Z",
        });
        assert.ifError(initialBookmark.error);

        let resolveSubscribed;
        let rejectSubscription;
        const subscribed = new Promise((resolve, reject) => {
          resolveSubscribed = resolve;
          rejectSubscription = reject;
        });
        const realtimeChanges = [];
        const realtimeChangeWaiters = [];
        const waitForRealtimeChange = () => {
          const queuedChange = realtimeChanges.shift();
          if (queuedChange) return Promise.resolve(queuedChange);
          return new Promise((resolve) => realtimeChangeWaiters.push(resolve));
        };
        const realtimeStatuses = [];
        realtimeChannel = localClient
          .channel(`migration-realtime-${randomUUID()}`, {
            config: { postgres_changes_options: { wait: true } },
          })
          .on(
            "postgres_changes",
            {
              event: "UPDATE",
              schema: "public",
              table: "user_event_bookmarks",
              filter: `user_id=eq.${realtimeUserId}`,
            },
            (payload) => {
              const resolveChange = realtimeChangeWaiters.shift();
              if (resolveChange) resolveChange(payload);
              else realtimeChanges.push(payload);
            },
          )
          .subscribe((status, error) => {
            realtimeStatuses.push(status);
            if (status === "SUBSCRIBED") resolveSubscribed();
            if (["CHANNEL_ERROR", "TIMED_OUT"].includes(status)) {
              rejectSubscription(error ?? new Error(`Realtime-Status: ${status}`));
            }
          });

        await waitForSignal(
          subscribed,
          "Der angemeldete lokale Client konnte Realtime nicht abonnieren.",
        );
        const favoritedEvent = waitForRealtimeChange();
        const changedBookmark = await localClient.rpc(
          "sync_user_event_bookmark",
          {
            p_event_id: realtimeEventId,
            p_is_favorite: true,
            p_updated_at: "2000-01-01T00:00:00.000Z",
          },
        );
        assert.ifError(changedBookmark.error);
        const persistedBookmark = await localAdmin
          .from("user_event_bookmarks")
          .select("user_id, event_id, is_favorite")
          .eq("user_id", realtimeUserId)
          .eq("event_id", realtimeEventId)
          .single();
        assert.ifError(persistedBookmark.error);
        assert.equal(persistedBookmark.data?.is_favorite, true);

        const favorited = await waitForSignal(
          favoritedEvent,
          `Der angemeldete lokale Client erhielt keine Favoritenänderung über Realtime (Status: ${realtimeStatuses.join(", ")}).`,
        );
        assert.equal(favorited.eventType, "UPDATE");
        assert.equal(favorited.new.user_id, realtimeUserId);
        assert.equal(favorited.new.event_id, realtimeEventId);
        assert.equal(favorited.new.is_favorite, true);

        const unfavoritedEvent = waitForRealtimeChange();
        const removedBookmark = await localClient.rpc(
          "sync_user_event_bookmark",
          {
            p_event_id: realtimeEventId,
            p_is_favorite: false,
            p_updated_at: "3000-01-01T00:00:00.000Z",
          },
        );
        assert.ifError(removedBookmark.error);
        const persistedUnfavoritedBookmark = await localAdmin
          .from("user_event_bookmarks")
          .select("user_id, event_id, is_favorite")
          .eq("user_id", realtimeUserId)
          .eq("event_id", realtimeEventId)
          .single();
        assert.ifError(persistedUnfavoritedBookmark.error);
        assert.equal(persistedUnfavoritedBookmark.data?.is_favorite, false);

        const unfavorited = await waitForSignal(
          unfavoritedEvent,
          `Der angemeldete lokale Client erhielt das Aufheben des Favoriten nicht über Realtime (Status: ${realtimeStatuses.join(", ")}).`,
        );
        assert.equal(unfavorited.eventType, "UPDATE");
        assert.equal(unfavorited.new.user_id, realtimeUserId);
        assert.equal(unfavorited.new.event_id, realtimeEventId);
        assert.equal(unfavorited.new.is_favorite, false);

        expectSuccess(
          "pnpm",
          [
            "--filter",
            "@workspace/cupcal-mobile",
            "exec",
            "jest",
            "--config",
            "jest.realtime.config.cjs",
            "--runInBand",
          ],
          {
            cwd: path.resolve(projectDir, "../.."),
            env: {
              ...localEnvironment,
              EXPO_PUBLIC_SUPABASE_URL: localCredentials.API_URL,
              EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: localCredentials.ANON_KEY,
              CUPCAL_REALTIME_TEST_EMAIL: realtimeEmail,
              CUPCAL_REALTIME_TEST_PASSWORD: realtimePassword,
              CUPCAL_REALTIME_TEST_EVENT_ID: realtimeUiEventId,
            },
          },
        );

        let resolveDeleteSubscribed;
        let rejectDeleteSubscription;
        const deleteSubscribed = new Promise((resolve, reject) => {
          resolveDeleteSubscribed = resolve;
          rejectDeleteSubscription = reject;
        });
        let resolveDelete;
        const deleteSignal = new Promise((resolve) => {
          resolveDelete = resolve;
        });
        const deleteStatuses = [];
        deleteChannel = watcherClient
          .channel(`migration-delete-realtime-${randomUUID()}`, {
            config: { postgres_changes_options: { wait: true } },
          })
          .on(
            "postgres_changes",
            {
              event: "DELETE",
              schema: "public",
              table: "user_event_bookmarks",
            },
            resolveDelete,
          )
          .subscribe((status, error) => {
            deleteStatuses.push(status);
            if (status === "SUBSCRIBED") resolveDeleteSubscribed();
            if (["CHANNEL_ERROR", "TIMED_OUT"].includes(status)) {
              rejectDeleteSubscription(
                error ?? new Error(`Realtime-Löschstatus: ${status}`),
              );
            }
          });
        await waitForSignal(
          deleteSubscribed,
          "Das lokale Beobachterkonto konnte Realtime-Löschmeldungen nicht abonnieren.",
        );

        const deletedAccount = await localAdmin.auth.admin.deleteUser(realtimeUserId);
        assert.ifError(deletedAccount.error);
        realtimeUserDeleted = true;
        const deletePayload = await waitForSignal(
          deleteSignal,
          `Die Kaskadenlöschung wurde nicht über Realtime gemeldet (Status: ${deleteStatuses.join(", ")}).`,
        );
        assert.equal(deletePayload.eventType, "DELETE");
        const oldKeys = Object.keys(deletePayload.old ?? {});
        assert.ok(
          oldKeys.every((key) => key === "realtime_id"),
          `Die echte Realtime-Löschmeldung enthielt unerlaubte Spalten: ${oldKeys.join(", ")}`,
        );
        if (deletePayload.old?.realtime_id !== undefined) {
          assert.match(deletePayload.old.realtime_id, /^[0-9a-f-]{36}$/i);
          assert.notEqual(deletePayload.old.realtime_id, realtimeEventId);
          assert.notEqual(deletePayload.old.realtime_id, realtimeUserId);
        }

        const deletedBookmark = await localAdmin
          .from("user_event_bookmarks")
          .select("user_id, event_id")
          .eq("user_id", realtimeUserId)
          .eq("event_id", realtimeEventId);
        assert.ifError(deletedBookmark.error);
        assert.deepEqual(deletedBookmark.data, []);
      } finally {
        if (realtimeChannel) await localClient.removeChannel(realtimeChannel);
        if (deleteChannel && watcherClient) {
          await watcherClient.removeChannel(deleteChannel);
        }
        localClient.realtime.disconnect();
        await localClient.auth.signOut();
        if (watcherClient) {
          watcherClient.realtime.disconnect();
          await watcherClient.auth.signOut();
        }
        if (realtimeUserId && !realtimeUserDeleted) {
          const deletedAccount = await localAdmin.auth.admin.deleteUser(realtimeUserId);
          assert.ifError(deletedAccount.error);
        }
        if (watcherUserId) {
          const deletedWatcher = await localAdmin.auth.admin.deleteUser(watcherUserId);
          assert.ifError(deletedWatcher.error);
        }
      }

      assert.equal(
        psql(`
          SELECT display_name
          FROM public.user_profiles
          WHERE id = '${accountId}';
        `),
        "CLI-Konto",
        "Der Trigger muss Profile aus tatsächlichen auth.users-Einträgen erstellen.",
      );
      console.info(
        `Supabase-CLI ${supabaseCliVersion} mit PostgreSQL ${supabaseCliPostgresMajor}: ${migrationFiles.length} Migrationen in isolierter lokaler Datenbank geprüft.`,
      );
    } finally {
      if (startAttempted) {
        const stop = run("npx", cliArgs(workDir, "stop", "--no-backup"), {
          cwd: workDir,
          env: { ...localEnvironment },
        });
        assert.equal(
          stop.status,
          0,
          `Die isolierte Supabase-Umgebung konnte nicht beendet werden:\n${sanitizedOutput(stop)}`,
        );
      }
      await rm(workDir, { recursive: true, force: true });
    }
  },
);

async function writeLocalConfig(
  supabaseDir,
  projectId,
  { databasePort, shadowPort, apiPort, postgresMajorVersion },
) {
  await writeFile(
    path.join(supabaseDir, "config.toml"),
    `project_id = "${projectId}"

[api]
enabled = true
port = ${apiPort}
schemas = ["public", "graphql_public"]
extra_search_path = ["public", "extensions"]
max_rows = 1000

[db]
port = ${databasePort}
shadow_port = ${shadowPort}
major_version = ${postgresMajorVersion}

[db.migrations]
enabled = true
schema_paths = []

[db.seed]
enabled = false
sql_paths = []

[realtime]
enabled = true

[studio]
enabled = false

[local_smtp]
enabled = false

[storage]
enabled = false

[edge_runtime]
enabled = false

[analytics]
enabled = false
`,
    "utf8",
  );
}
