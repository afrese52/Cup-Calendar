# Supabase PostgreSQL versions used in CI

The migration workflow currently tests PostgreSQL 15 and 17 with the official images:

| Major | Supabase image |
| --- | --- |
| 15 | `supabase/postgres:15.20.0.006` |
| 17 | `supabase/postgres:17.12.0.006` |

These exact image tags were verified in the official Supabase Docker Hub repository on 2026-11-30.

## Official sources

- [Supabase: Upgrade to Postgres 17](https://supabase.com/docs/guides/self-hosting/postgres-upgrade-17) says new self-hosted deployments use PostgreSQL 17 by default and documents upgrades from PostgreSQL 15.
- [Supabase changelog: PostgreSQL 14 support ended](https://supabase.com/changelog/45827-deprecation-notice-support-for-postgres-14-ending-on-1st-july-2026) records the end of support for major version 14.
- [Supabase changelog: PostgreSQL 15.19 / 17.11](https://supabase.com/changelog/postgres-15-19-17-11-breaking-changes) documents current minor-release support for both 15 and 17.
- [Official Supabase Postgres image tags](https://hub.docker.com/r/supabase/postgres/tags) is the source for the exact image tags above.
- [Supabase CLI configuration](https://supabase.com/docs/guides/local-development/cli/config) documents the local database `major_version` setting.

## Updating the test versions

1. Confirm the supported majors and current image tags from the Supabase sources above.
2. Update the `include` entries in `fresh-supabase-migrations.yml`; keep each `postgres-version` aligned with its `supabase-postgres-image` tag.
3. The workflow passes that same matrix major to both the fresh-database test and the Supabase CLI test as `FRESH_MIGRATIONS_EXPECTED_MAJOR` and `SUPABASE_CLI_POSTGRES_MAJOR`. The CLI test builds its temporary `config.toml` from that value and checks the running server major.
4. Keep the CLI test on every matrix entry. This makes a matrix version change update both test paths rather than silently leaving the CLI stack on a stale version.

Running `supabase-migrations-cli.test.mjs` outside CI defaults to PostgreSQL 17; set `SUPABASE_CLI_POSTGRES_MAJOR` to test another supported major.
