# Production database backups to Cloudflare R2

Objective: daily encrypted, restore-tested backups of the PROD Supabase database stored in R2 with GFS retention and a dead-man alert.
Branch: `ray` (merged to `main` through `dev`). Delivery strategy: `ask-on-risk`. Test runner: the workflow itself (pilot run via `workflow_dispatch`); no unit test applies.

## Specs

- S1. A GitHub Actions workflow dumps PROD (`roles.sql`, `schema.sql`, `data.sql`) with the pinned Supabase CLI over the Session pooler (`SUPABASE_DB_URL`), daily at 07:00 UTC and on manual dispatch.
- S2. Before anything is uploaded, the dump is restored into a throwaway local Supabase database in the runner, following the official order (roles → schema → `SET session_replication_role = replica` → data). The run fails if the restore fails, if the restored catalog (tables, views, functions, policies, triggers, RLS) differs from PROD, if any foreign key has orphans, if restored row counts differ from the dump, or if key tables are empty.
- S3. The bundle is compressed and encrypted with age v1.4.0 (checksum-pinned) to `BACKUP_AGE_RECIPIENT`; no plaintext leaves the runner, and plaintext files are deleted at the end.
- S4. The encrypted object is uploaded to bucket `R2_BUCKET` (`progreso-prod-backups`) under `prod/daily/`, plus `prod/weekly/` on Sundays (UTC) and `prod/monthly/` on day 1; a manual `predeploy` run uses only `prod/predeploy/`. Each upload is downloaded back and its SHA-256 compared.
- S5. healthchecks.io is pinged on start, success and failure (`HEALTHCHECK_URL`), so a missing or failed backup alerts by email.
- S6. Logs never print secrets, row data or row counts (the repository and its Actions logs are public).
- S7. The spec `docs/technical/BACKUPS_SUPABASE_CLOUDFLARE_R2_ESPECIFICACION_TECNICA.md` reflects the implemented design: bucket name, GFS retention (lock 7/35/365/29 days, lifecycle 8/36/366/30), `Backups` environment, age post-quantum keys, restore check and healthcheck.

## Tasks

| ID | Specs | Route | Status | Commit |
|---|---|---|---|---|
| T1 | S1-S6 | inline | done; actionlint + awk parser test passed; independent verifier: 1 blocker fixed, recheck clean | see git log |
| T2 | S7 | inline | done (structural readback) | see git log |
| T3 | S1-S6 | user | pending: pilot run on `main`, full manual restore with the private key, Bucket Lock delete test | — |

## Log

- L1 (user, 2026-12-12): "ya esta avanza con el workflows" — after configuring R2 bucket/lock/lifecycle, the R2 token, the age key, the `Backups` environment (vars `BACKUP_AGE_RECIPIENT`, `R2_BUCKET`; secrets `R2_ENDPOINT`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `SUPABASE_DB_URL`, `HEALTHCHECK_URL`) and the healthchecks.io check `progreso-prod-backup` (1 day period, 2 h grace).
- L2: Risk items 2 (credentials) and 5 (CI/delivery). No local Docker, so the restore path is first exercised by the pilot run. Known uncertainty: the local Supabase stack of CLI 2.119.0 may lag PROD's `auth` columns; if the data restore fails on `auth.*`, switch the restore target to `supabase start` (runs the Auth migrations) and re-run.
- L3: `supabase db dump --data-only` (CLI 2.119.0, checked with `--dry-run`) excludes `supabase_migrations`, `auth.schema_migrations`, `storage.migrations` and comments out `\restrict`; the migration history is therefore not in the backup and is rebuilt from `supabase/migrations/`.
- L4: Verifier blocker: the CLI 2.119.0 bundled Auth (v2.197.0) and Storage (v1.79.28) images are older than PROD (e.g. `auth.one_time_tokens.link_token_hash`, `storage.bucket_lifecycle_states`), so restoring PROD data into `supabase start` would fail every run. Fix: also dump `-s auth,storage` as `platform-schema.sql`; the sandbox (`supabase db start`) drops its `auth`/`storage` schemas and loads PROD's before the official restore order, as `supabase_admin`. Rejected alternative: `supabase link` with a `SUPABASE_ACCESS_TOKEN` (account-wide token in a public repo). Supersedes the fallback in L2.
