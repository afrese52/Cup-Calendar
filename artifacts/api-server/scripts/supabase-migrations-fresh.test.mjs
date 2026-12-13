import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";

const projectDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const migrationsDir = path.join(projectDir, "supabase/migrations");
const databaseName = "cupcal_migration_test";
const accountId = "10000000-0000-0000-0000-000000000001";
const otherAccountId = "20000000-0000-0000-0000-000000000002";

let clusterDir;
let connection;
let postgresStarted = false;

function databaseUrl(database) {
  const url = new URL(process.env.FRESH_MIGRATIONS_DATABASE_URL);
  url.pathname = `/${database}`;
  return url.toString();
}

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

function psql(sql, database = databaseName) {
  if (process.env.FRESH_MIGRATIONS_DATABASE_URL) {
    return run(
      "psql",
      [
        "-X",
        "-q",
        "-A",
        "-t",
        "-v",
        "ON_ERROR_STOP=1",
        "-d",
        databaseUrl(database),
      ],
      {
        env: {
          ...process.env,
          PGCONNECT_TIMEOUT: "5",
          PGUSER: process.env.PGUSER || "postgres",
        },
        input: sql,
      },
    ).stdout.trim();
  }

  return run(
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
      String(connection.port),
      "-U",
      "postgres",
      "-d",
      database,
    ],
    {
      env: {
        ...process.env,
        PGCONNECT_TIMEOUT: "5",
        PGPASSWORD: "",
      },
      input: sql,
    },
  ).stdout.trim();
}

before(async () => {
  if (process.env.FRESH_MIGRATIONS_DATABASE_URL) {
    const serverVersion = Number(psql("SHOW server_version_num;", "postgres"));
    const serverMajor = Math.floor(serverVersion / 10000);
    const expectedMajor = process.env.FRESH_MIGRATIONS_EXPECTED_MAJOR;

    assert.ok(
      Number.isInteger(serverVersion) && serverVersion > 0,
      "Die PostgreSQL-Serverversion konnte nicht ermittelt werden.",
    );
    if (expectedMajor) {
      assert.equal(
        serverMajor,
        Number(expectedMajor),
        `Der Migrationstest sollte PostgreSQL ${expectedMajor} verwenden, ist aber mit PostgreSQL ${serverMajor} verbunden.`,
      );
    }
    console.info(`Verwende PostgreSQL ${serverMajor} (${serverVersion}).`);
  } else {
    for (const executable of ["initdb", "pg_ctl", "psql"]) {
      run(executable, ["--version"]);
    }

    clusterDir = await mkdtemp(
      path.join(os.tmpdir(), "cupcal-fresh-migrations-"),
    );
    const dataDir = path.join(clusterDir, "data");
    connection = { port: await findAvailablePort() };

    run("initdb", ["-D", dataDir, "--username=postgres", "--auth=trust"]);
    run("pg_ctl", [
      "-D",
      dataDir,
      "-o",
      `-h 127.0.0.1 -p ${connection.port} -k ${clusterDir} -F -c wal_level=logical`,
      "-w",
      "start",
      "-l",
      path.join(clusterDir, "postgres.log"),
    ]);
    postgresStarted = true;
  }

  psql(`CREATE DATABASE ${databaseName};`, "postgres");
  psql(`
    DO $test_roles$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        CREATE ROLE anon NOLOGIN;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        CREATE ROLE authenticated NOLOGIN;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
        CREATE ROLE service_role NOLOGIN BYPASSRLS;
      END IF;
    END
    $test_roles$;
    ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
      GRANT ALL ON TABLES TO service_role;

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
});

after(async () => {
  if (postgresStarted) {
    const stop = spawnSync(
      "pg_ctl",
      ["-D", path.join(clusterDir, "data"), "-m", "fast", "-w", "stop"],
      { encoding: "utf8" },
    );
    assert.equal(
      stop.status,
      0,
      `PostgreSQL konnte nicht beendet werden:\n${stop.stderr}`,
    );
  }
  if (clusterDir) await rm(clusterDir, { recursive: true, force: true });
});

test("alle Supabase-Migrationen laufen auf einer frischen Datenbank durch", async () => {
  const migrationFiles = (await readdir(migrationsDir))
    .filter((file) => /^\d+.*\.sql$/.test(file))
    .sort();

  assert.ok(
    migrationFiles.length > 0,
    "Es wurden keine Supabase-Migrationen gefunden.",
  );

  for (const file of migrationFiles) {
    if (file === "0008_event_series_and_ruleset.sql") {
      psql(`
        INSERT INTO public.fortnite_events (
          id, title, region, game_mode, team_format, tournament_type,
          category, start_time, end_time
        ) VALUES
        (
          'legacy-reload-event', 'Reload Cash Cup', 'EU', 'Reload', 'Solo',
          'Cash Cup', 'Turnier', '2026-11-14 18:00:00+00', '2026-11-14 20:00:00+00'
        ),
        (
          'legacy-reload-zero-build-event', 'Reload ZB Cash Cup Zero Build',
          'EU', 'Zero Build', 'Duos', 'Cash Cup', 'Turnier',
          '2026-11-14 18:00:00+00', '2026-11-14 20:00:00+00'
        );
      `);
    }
    const migration = await readFile(path.join(migrationsDir, file), "utf8");
    try {
      psql(migration);
    } catch (error) {
      error.message = `Migration ${file} ist fehlgeschlagen.\n${error.message}`;
      throw error;
    }
  }

  assert.equal(
    psql(`
      SELECT string_agg(
        id || ':' || tournament_series || ':' || COALESCE(game_ruleset, 'unknown'),
        ',' ORDER BY id
      )
      FROM public.fortnite_events
      WHERE id LIKE 'legacy-reload%';
    `),
    "legacy-reload-event:Reload:unknown,legacy-reload-zero-build-event:Reload:Zero Build",
    "Die Migration muss alte Reload-Varianten abbilden und unbekannte Regelwerke offenlassen.",
  );

  assert.equal(
    psql(`
      SELECT string_agg(tablename, ',' ORDER BY tablename)
      FROM pg_tables
      WHERE schemaname = 'public'
        AND tablename = ANY (ARRAY[
          'admin_import_history',
          'admin_tournament_type_correction_history',
          'fortnite_events',
          'user_event_bookmarks',
          'user_profiles'
        ]);
    `),
    "admin_import_history,admin_tournament_type_correction_history,fortnite_events,user_event_bookmarks,user_profiles",
    "Alle erwarteten Tabellen müssen angelegt sein.",
  );

  assert.equal(
    psql(`
      SELECT string_agg(column_name, ',' ORDER BY column_name)
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'admin_import_history'
        AND column_name = ANY (ARRAY[
          'skipped_invalid_count',
          'skipped_past_count',
          'skipped_warning_count',
          'start_date',
          'end_date'
        ]);
    `),
    "end_date,skipped_invalid_count,skipped_past_count,skipped_warning_count,start_date",
    "Die Importhistorie muss Zeitraum und Ausschlusskategorien speichern.",
  );

  assert.equal(
    psql(`
      SELECT string_agg(c.relname || ':' || c.relrowsecurity::text, ',' ORDER BY c.relname)
      FROM pg_class AS c
      JOIN pg_namespace AS n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relkind = 'r'
        AND c.relname = ANY (ARRAY[
          'admin_import_history',
          'admin_tournament_type_correction_history',
          'fortnite_events',
          'user_event_bookmarks',
          'user_profiles'
        ]);
    `),
    "admin_import_history:true,admin_tournament_type_correction_history:true,fortnite_events:true,user_event_bookmarks:true,user_profiles:true",
    "RLS muss auf allen erwarteten Tabellen aktiviert sein.",
  );

  assert.equal(
    psql(`
      SELECT string_agg(tablename || ':' || policy_names, ',' ORDER BY tablename)
      FROM (
        SELECT tablename, string_agg(policyname, ',' ORDER BY policyname) AS policy_names
        FROM pg_policies
        WHERE schemaname = 'public'
          AND tablename = ANY (ARRAY[
            'admin_import_history',
            'admin_tournament_type_correction_history',
            'fortnite_events',
            'user_event_bookmarks',
            'user_profiles'
          ])
        GROUP BY tablename
      ) AS policies;
    `),
    [
      "fortnite_events:Public read for fortnite_events",
      "user_event_bookmarks:Users insert own bookmarks,Users read own bookmarks,Users update own bookmarks",
      "user_profiles:Users read own profile",
    ].join(","),
    "Die erwarteten öffentlichen, Favoriten- und Profil-RLS-Regeln müssen vorhanden sein.",
  );

  assert.equal(
    psql(`
      SELECT has_table_privilege('service_role', 'public.admin_import_history', 'SELECT')
        AND has_table_privilege('service_role', 'public.admin_import_history', 'INSERT')
        AND NOT has_table_privilege('authenticated', 'public.admin_import_history', 'SELECT')
        AND NOT has_table_privilege('anon', 'public.admin_import_history', 'SELECT')
        AND has_table_privilege('service_role', 'public.admin_tournament_type_correction_history', 'SELECT')
        AND NOT has_table_privilege('authenticated', 'public.admin_tournament_type_correction_history', 'SELECT')
        AND NOT has_table_privilege('anon', 'public.admin_tournament_type_correction_history', 'SELECT');
    `),
    "t",
    "Adminhistorien müssen nur dem vertrauenswürdigen Servicerollen-Zugriff gewähren.",
  );
  assert.equal(
    psql(`
      SELECT has_function_privilege(
        'service_role',
        'public.correct_event_tournament_type(text,text,text,uuid,text)',
        'EXECUTE'
      ) AND NOT has_function_privilege(
        'authenticated',
        'public.correct_event_tournament_type(text,text,text,uuid,text)',
        'EXECUTE'
      ) AND NOT has_function_privilege(
        'anon',
        'public.correct_event_tournament_type(text,text,text,uuid,text)',
        'EXECUTE'
      );
    `),
    "t",
    "Die Änderungs-RPC darf ausschließlich vom vertrauenswürdigen Server aufgerufen werden.",
  );

  assert.equal(
    psql(`
      SELECT to_regprocedure(
        'public.sync_user_event_bookmark(text,boolean,timestamp with time zone)'
      ) IS NOT NULL;
    `),
    "t",
    "Die Favoriten-RPC muss vorhanden sein.",
  );
  assert.equal(
    psql(`
      SELECT has_function_privilege(
        'authenticated',
        'public.sync_user_event_bookmark(text,boolean,timestamp with time zone)',
        'EXECUTE'
      ) AND NOT has_function_privilege(
        'anon',
        'public.sync_user_event_bookmark(text,boolean,timestamp with time zone)',
        'EXECUTE'
      );
    `),
    "t",
    "Die Favoriten-RPC muss angemeldeten Konten und nicht anonymen Konten offenstehen.",
  );
  assert.equal(
    psql(`
      SELECT EXISTS (
        SELECT 1
        FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime'
          AND schemaname = 'public'
          AND tablename = 'user_event_bookmarks'
      );
    `),
    "t",
    "Die Favoritentabelle muss in Supabase Realtime veröffentlicht sein.",
  );
  assert.equal(
    psql(`
      SELECT relation.relreplident = 'i'
        AND index_definition.indexdef LIKE '%(realtime_id)%'
      FROM pg_class AS relation
      JOIN pg_index AS identity_index
        ON identity_index.indrelid = relation.oid
        AND identity_index.indisreplident
      JOIN pg_indexes AS index_definition
        ON index_definition.schemaname = 'public'
        AND index_definition.tablename = 'user_event_bookmarks'
        AND index_definition.indexname = (
          SELECT index_class.relname
          FROM pg_class AS index_class
          WHERE index_class.oid = identity_index.indexrelid
        )
      WHERE relation.oid = 'public.user_event_bookmarks'::regclass;
    `),
    "t",
    "Löschmeldungen müssen eine undurchsichtige Realtime-Kennung statt der Konten- und Termin-IDs verwenden.",
  );
  psql(`
    INSERT INTO auth.users (id, raw_user_meta_data)
    VALUES
      ('${accountId}', '{"display_name":"Erstes Konto"}'),
      ('${otherAccountId}', '{"display_name":"Zweites Konto"}');
  `);

  for (const role of ["anon", "authenticated"]) {
    psql(`
      SET ROLE ${role};
      DO $test$
      BEGIN
        BEGIN
          PERFORM public.commit_mht_import(
            '[{
              "id":"role-gated-import-event",
              "title":"Nicht autorisierter Import",
              "region":"EU",
              "game_mode":"Battle Royale",
              "game_ruleset":"Battle Royale",
              "team_format":"Solo",
              "tournament_type":"Cash Cup",
              "category":"Turnier",
              "start_time":"2026-12-10T18:00:00Z",
              "end_time":"2026-12-10T20:00:00Z",
              "updated_at":"2026-12-10T18:00:00Z"
            }]'::jsonb,
            '{
              "admin_user_id":"${accountId}",
              "admin_email":"admin@cupcal.test",
              "source_hint":"role permission test",
              "start_date":"2026-12-10",
              "end_date":"2026-12-10",
              "skipped_count":0,
              "skipped_warning_count":0,
              "skipped_past_count":0,
              "skipped_invalid_count":0,
              "skipped_cards":[]
            }'::jsonb
          );
          RAISE EXCEPTION 'commit_mht_import must reject role ${role}';
        EXCEPTION
          WHEN insufficient_privilege THEN NULL;
        END;
      END
      $test$;
      RESET ROLE;
    `);
  }

  psql(`
    SET ROLE service_role;
    SELECT public.commit_mht_import(
      '[{
        "id":"role-gated-import-event",
        "title":"Autorisierter Import",
        "region":"EU",
        "game_mode":"Battle Royale",
        "game_ruleset":"Battle Royale",
        "team_format":"Solo",
        "tournament_type":"Cash Cup",
        "category":"Turnier",
        "start_time":"2026-12-10T18:00:00Z",
        "end_time":"2026-12-10T20:00:00Z",
        "updated_at":"2026-12-10T18:00:00Z"
      }]'::jsonb,
      '{
        "admin_user_id":"${accountId}",
        "admin_email":"admin@cupcal.test",
        "source_hint":"role permission test",
        "start_date":"2026-12-10",
        "end_date":"2026-12-10",
        "skipped_count":0,
        "skipped_warning_count":0,
        "skipped_past_count":0,
        "skipped_invalid_count":0,
        "skipped_cards":[]
      }'::jsonb
    );
    RESET ROLE;
  `);

  assert.equal(
    psql(`
      SELECT
        (SELECT title FROM public.fortnite_events
         WHERE id = 'role-gated-import-event')
        || ':' ||
        (SELECT count(*)::text FROM public.admin_import_history
         WHERE admin_user_id = '${accountId}'
           AND admin_email = 'admin@cupcal.test'
           AND source_hint = 'role permission test'
           AND inserted_count = 1);
    `),
    "Autorisierter Import:1",
    "service_role muss den Import ausführen und dessen Historie schreiben können.",
  );

  psql(`
    SET ROLE service_role;
    DO $test$
    BEGIN
      BEGIN
        PERFORM public.commit_mht_import(
          '[{
            "id":"history-failure-import-event",
            "title":"Import mit ungültiger Historie",
            "region":"EU",
            "game_mode":"Battle Royale",
            "game_ruleset":"Battle Royale",
            "team_format":"Solo",
            "tournament_type":"Cash Cup",
            "category":"Turnier",
            "start_time":"2026-12-11T18:00:00Z",
            "end_time":"2026-12-11T20:00:00Z",
            "updated_at":"2026-12-11T18:00:00Z"
          }]'::jsonb,
          '{
            "admin_user_id":"not-a-uuid",
            "admin_email":"invalid-history@cupcal.test",
            "source_hint":"history rollback test",
            "start_date":"2026-12-11",
            "end_date":"2026-12-11",
            "skipped_count":0,
            "skipped_warning_count":0,
            "skipped_past_count":0,
            "skipped_invalid_count":0,
            "skipped_cards":[]
          }'::jsonb
        );
        RAISE EXCEPTION 'commit_mht_import must reject an invalid history account ID';
      EXCEPTION
        WHEN invalid_text_representation THEN NULL;
      END;
    END
    $test$;
    RESET ROLE;
  `);

  assert.equal(
    psql(`
      SELECT
        (SELECT count(*)::text FROM public.fortnite_events
         WHERE id = 'history-failure-import-event')
        || ':' ||
        (SELECT count(*)::text FROM public.admin_import_history
         WHERE admin_email = 'invalid-history@cupcal.test'
           AND source_hint = 'history rollback test');
    `),
    "0:0",
    "Ein fehlgeschlagener Historieneintrag muss auch den neu geschriebenen Termin zurückrollen.",
  );

  psql(`
    SET ROLE authenticated;
    SET request.jwt.claim.sub = '${accountId}';
    SELECT public.sync_user_event_bookmark(
      'fresh-database-event',
      TRUE,
      '1900-01-01 00:00:00+00'::timestamptz
    );
    RESET ROLE;
  `);

  psql(`
    SET ROLE authenticated;
    SET request.jwt.claim.sub = '${accountId}';
    UPDATE public.user_event_bookmarks
    SET is_favorite = FALSE,
        updated_at = '1900-01-01 00:00:00+00'::timestamptz,
        revision = 900
    WHERE user_id = '${accountId}' AND event_id = 'fresh-database-event';
    RESET ROLE;
  `);
  assert.equal(
    psql(`
      SELECT is_favorite::text || ':' || revision::text || ':'
        || (updated_at > '1900-01-01 00:00:00+00'::timestamptz)::text
      FROM public.user_event_bookmarks
      WHERE user_id = '${accountId}' AND event_id = 'fresh-database-event';
    `),
    "false:2:true",
    "Ein direkter Tabellen-UPDATE darf die Revision oder den Zeitstempel nicht vortäuschen.",
  );

  psql(`
    SET ROLE authenticated;
    SET request.jwt.claim.sub = '${accountId}';
    SELECT public.sync_user_event_bookmark(
      'fresh-database-event',
      TRUE,
      '1900-01-01 00:00:00+00'::timestamptz
    );
    RESET ROLE;
  `);

  assert.equal(
    psql(`
      SELECT NOT has_table_privilege('anon', 'public.user_event_bookmarks', 'SELECT')
        AND NOT has_table_privilege('anon', 'public.user_event_bookmarks', 'INSERT')
        AND NOT has_table_privilege('anon', 'public.user_event_bookmarks', 'UPDATE')
        AND NOT has_table_privilege('anon', 'public.user_event_bookmarks', 'DELETE')
        AND has_table_privilege('authenticated', 'public.user_event_bookmarks', 'SELECT')
        AND has_table_privilege('authenticated', 'public.user_event_bookmarks', 'INSERT')
        AND has_table_privilege('authenticated', 'public.user_event_bookmarks', 'UPDATE')
        AND NOT has_table_privilege('authenticated', 'public.user_event_bookmarks', 'DELETE');
    `),
    "t",
    "Das frische Schema muss anonymes Schreiben und direkte Löschungen sperren, ohne angemeldete RPC-Nutzung zu verlieren.",
  );

  psql(`
    SET ROLE anon;
    DO $anon_delete$
    DECLARE
      deleted_rows INTEGER := 0;
    BEGIN
      BEGIN
        DELETE FROM public.user_event_bookmarks
        WHERE user_id = '${accountId}' AND event_id = 'fresh-database-event';
        GET DIAGNOSTICS deleted_rows = ROW_COUNT;
      EXCEPTION
        WHEN insufficient_privilege THEN
          deleted_rows := 0;
      END;

      IF deleted_rows <> 0 THEN
        RAISE EXCEPTION 'An anonymous role deleted a bookmark directly';
      END IF;
    END
    $anon_delete$;
    RESET ROLE;
  `);

  assert.equal(
    psql(`
      SELECT has_table_privilege('service_role', 'public.user_event_bookmarks', 'SELECT')
        AND has_table_privilege('service_role', 'public.user_event_bookmarks', 'INSERT')
        AND has_table_privilege('service_role', 'public.user_event_bookmarks', 'UPDATE')
        AND has_table_privilege('service_role', 'public.user_event_bookmarks', 'DELETE');
    `),
    "t",
    "service_role muss den regulären Verwaltungszugriff auf Favoriten behalten.",
  );
  psql(`
    SET ROLE service_role;
    INSERT INTO public.user_event_bookmarks (user_id, event_id, is_favorite)
    VALUES ('${accountId}', 'fresh-service-role-management-check', TRUE);
    DELETE FROM public.user_event_bookmarks
    WHERE user_id = '${accountId}' AND event_id = 'fresh-service-role-management-check';
    RESET ROLE;
  `);

  psql(`
    SET ROLE service_role;
    DO $tournament_type_constraint$
    DECLARE
      allowed_type TEXT;
      rejected_type TEXT;
      allowed_index INTEGER := 0;
      rejected_index INTEGER := 0;
    BEGIN
      FOREACH allowed_type IN ARRAY ARRAY['FNCS', 'Cash Cup', 'Ranked Cup', 'Community'] LOOP
        allowed_index := allowed_index + 1;
        INSERT INTO public.fortnite_events (
          id, title, region, game_mode, team_format, tournament_type,
          category, start_time, end_time
        ) VALUES (
          'fresh-type-valid-' || allowed_index,
          'Direkttest gültig ' || allowed_type,
          'EU', 'Battle Royale', 'Solo', allowed_type, 'Turnier',
          '2026-12-01 18:00:00+00', '2026-12-01 20:00:00+00'
        );
      END LOOP;

      FOREACH rejected_type IN ARRAY ARRAY['fncs', 'Unbekannte Turnierart'] LOOP
        rejected_index := rejected_index + 1;
        BEGIN
          INSERT INTO public.fortnite_events (
            id, title, region, game_mode, team_format, tournament_type,
            category, start_time, end_time
          ) VALUES (
            'fresh-type-invalid-' || rejected_index,
            'Direkttest ungültig ' || rejected_type,
            'EU', 'Battle Royale', 'Solo', rejected_type, 'Turnier',
            '2026-12-01 18:00:00+00', '2026-12-01 20:00:00+00'
          );
          RAISE EXCEPTION 'Die Datenbank hat den ungültigen Turniertyp akzeptiert: %', rejected_type;
        EXCEPTION
          WHEN check_violation THEN NULL;
        END;
      END LOOP;

      BEGIN
        UPDATE public.fortnite_events
        SET tournament_type = 'Unbekannte Turnierart'
        WHERE id = 'fresh-type-valid-1';
        RAISE EXCEPTION 'Die Datenbank hat eine ungültige Turnierart beim Aktualisieren akzeptiert';
      EXCEPTION
        WHEN check_violation THEN NULL;
      END;
    END
    $tournament_type_constraint$;
    RESET ROLE;
  `);

  assert.equal(
    psql(`
      SELECT string_agg(DISTINCT tournament_type, '|' ORDER BY tournament_type)
      FROM public.fortnite_events
      WHERE id LIKE 'fresh-type-valid-%';
    `),
    "Cash Cup|Community|FNCS|Ranked Cup",
    "Direkte Datenbankschreibzugriffe müssen alle vier erlaubten Turnierarten annehmen.",
  );
  assert.equal(
    psql(`
      SELECT count(*)::text
      FROM public.fortnite_events
      WHERE id LIKE 'fresh-type-invalid-%';
    `),
    "0",
    "Direkte Datenbankschreibzugriffe müssen ungültige Turnierarten durch die CHECK-Einschränkung ablehnen.",
  );

  psql(`
    INSERT INTO public.fortnite_events (
      id, title, region, game_mode, team_format, tournament_type,
      category, start_time, end_time
    ) VALUES (
      'fresh-correction-event', 'Korrekturtest', 'EU', 'Battle Royale', 'Solo',
      'FNCS', 'Turnier', '2026-12-01 18:00:00+00', '2026-12-01 20:00:00+00'
    );
    SELECT * FROM public.correct_event_tournament_type(
      'fresh-correction-event', 'FNCS', 'Community',
      '${accountId}', 'admin@cupcal.test'
    );
  `);

  assert.equal(
    psql(`
      SELECT event_id || ':' || event_title || ':' || previous_tournament_type || ':'
        || tournament_type || ':' || admin_user_id::text || ':' || admin_email || ':'
        || (corrected_at IS NOT NULL)::text
      FROM public.admin_tournament_type_correction_history;
    `),
    `fresh-correction-event:Korrekturtest:FNCS:Community:${accountId}:admin@cupcal.test:true`,
    "Die Turnierart-RPC muss die Korrektur samt Admin und Datenbankzeit speichern.",
  );

  psql(`
    DO $$
    BEGIN
      BEGIN
        PERFORM * FROM public.correct_event_tournament_type(
          'fresh-correction-event', 'Community', 'Cash Cup',
          '${accountId}', NULL
        );
        RAISE EXCEPTION 'A missing audit email should have rejected the correction';
      EXCEPTION
        WHEN not_null_violation THEN NULL;
      END;

      IF (
        SELECT tournament_type
        FROM public.fortnite_events
        WHERE id = 'fresh-correction-event'
      ) <> 'Community' THEN
        RAISE EXCEPTION 'A failed audit write must roll back the event correction';
      END IF;

      IF (
        SELECT count(*)
        FROM public.admin_tournament_type_correction_history
      ) <> 1 THEN
        RAISE EXCEPTION 'A failed correction must not add an audit entry';
      END IF;
    END
    $$;
  `);

  assert.equal(
    psql(`
      SELECT count(*)::text
      FROM public.user_profiles
      WHERE id IN ('${accountId}', '${otherAccountId}')
        AND display_name IS NOT NULL;
    `),
    "2",
    "Das Profil-Trigger muss für neu angelegte Auth-Konten Profile erzeugen.",
  );
  assert.equal(
    psql(`
      SELECT user_id::text || ':' || event_id || ':' || is_favorite::text || ':' || revision::text
      FROM public.user_event_bookmarks;
    `),
    `${accountId}:fresh-database-event:true:3`,
    "Direkte Tabellenänderungen dürfen die Revision nicht fälschen, und die Favoriten-RPC muss weiter korrekt hochzählen.",
  );

  const correctionSnapshot =
    `fresh-correction-event:Korrekturtest:FNCS:Community:${accountId}:admin@cupcal.test:true`;
  psql(`
    DELETE FROM public.fortnite_events
    WHERE id = 'fresh-correction-event';
  `);
  assert.equal(
    psql(`
      SELECT event_id || ':' || event_title || ':' || previous_tournament_type || ':'
        || tournament_type || ':' || admin_user_id::text || ':' || admin_email || ':'
        || (corrected_at IS NOT NULL)::text
      FROM public.admin_tournament_type_correction_history
      WHERE event_id = 'fresh-correction-event';
    `),
    correctionSnapshot,
    "Der Korrekturbeleg muss nach dem Löschen des Termins mit allen Momentaufnahmen lesbar bleiben.",
  );

  psql(`
    DELETE FROM auth.users
    WHERE id = '${accountId}';
  `);
  assert.equal(
    psql(`
      SELECT event_id || ':' || event_title || ':' || previous_tournament_type || ':'
        || tournament_type || ':' || admin_user_id::text || ':' || admin_email || ':'
        || (corrected_at IS NOT NULL)::text
      FROM public.admin_tournament_type_correction_history
      WHERE event_id = 'fresh-correction-event';
    `),
    correctionSnapshot,
    "Der Korrekturbeleg muss nach dem Löschen des Admin-Kontos weiterhin alle gespeicherten Momentaufnahmen liefern.",
  );

  console.info(`Erfolgreich angewendet: ${migrationFiles.join(", ")}`);
});
