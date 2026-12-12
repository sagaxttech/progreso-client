# Error monitoring and email alerting with Sentry

Objective: capture silent production runtime and Supabase failures (such as PostgreSQL `57014` statement timeouts, HTTP `5xx`, and unhandled UI crashes) with automatic email alerts, zero initial-bundle overhead, strict PII redaction, and business-error filtering on Sentry's `$0/month` Developer plan.
Branch: `ray`. Delivery: `ask-on-risk` (~180 forecasted authored changed lines; Risk items 2 and 5).
Checks: `pnpm test:ci`, `pnpm build`, `pnpm e2e`, `pnpm audit --audit-level=high`.

## Specs

- **S1 — Automatic email alerting for silent database and runtime failures.**
  - User verbatim: *"Tu tienes acceso a prod de lectura asi que ayudame a identificar la raiz de esos errores y si hay forma de cuando pase eso se pueda eenviar un mensaje por correo o algo asi ?"* and *"Esto de la alerta es algo obligatorio no aunq ue hora no pase estos errores seguidos pero puede que pase de manera silenciosa y no nos demos cuenta ?"* and *"Si empieza por el ODD primero ya sabes engram , gentle ai para que puedas usar eso"*.
  - When `NG_APP_SENTRY_DSN` is configured, lazily load `@sentry/browser` after bootstrap via dynamic `import('@sentry/browser')` (adding 0 bytes to the initial bundle) and instrument both:
    1. The singleton Supabase client (`Sentry.instrumentSupabaseClient`) so store-caught PostgREST/RPC/Auth failures are captured even when feature stores swallow exceptions inside `try / catch`.
    2. `GlobalErrorHandler` so uncaught Angular/UI exceptions are reported.
- **S2 — Optional configuration with zero local/CI friction (assumption from `app-env.ts` and `e2e/`).**
  - `NG_APP_SENTRY_DSN` and `NG_APP_SENTRY_ENVIRONMENT` are optional in `src/app/core/config/app-env.ts`, `src/env.d.ts`, `.env.template`, `.github/workflows/deploy-dev.yml`, and `.github/workflows/deploy-production.yml`.
  - When `NG_APP_SENTRY_DSN` is unset or blank, monitoring is a strict no-op: `@sentry/browser` is never downloaded, no network calls occur, and unit/E2E suites run without changes.
- **S3 — Noise filtering (`beforeSend`) to preserve the 5,000 errors/month free quota.**
  - Drop expected user/business errors before transmission so they neither consume quota nor send false-alarm emails:
    - Expected auth outcomes: `AUTH_INVALID_CREDENTIALS`, `AUTH_SESSION_EXPIRED`, `AUTH_UNAUTHORIZED`, and collector off-hours denials.
    - Expected validation and PostgreSQL business-rule rejections: `VALIDATION`, SQLSTATE `23505` (unique violation), `23514` (check violation), `22023` (invalid parameter), `42501` (RLS/permission denied), and `P0001` (`RAISE EXCEPTION` business guards).
    - Aborted requests (`AbortError` from `resource()` cancellation).
  - Always capture `57014` (`canceling statement due to statement timeout`), HTTP `5xx`, `SUPABASE_CONNECTION` on unexpected server failures, unexpected PostgreSQL/PostgREST error codes (such as `42883`, `42703`, `53100`, `53300`), and `UNKNOWN` runtime errors.
- **S4 — Financial and personal data privacy (assumption from `AGENTS.md` security rules).**
  - Configure `sendDefaultPii: false` and keep `sendOperationData: false` on `Sentry.instrumentSupabaseClient` so query filters and mutation bodies (DNIs, customer names, phone numbers, loan amounts, PINs) remain redacted.
  - Scrub any residual `pin`, `password`, `authorization`, `apikey`, or `@auth.cobranzapro.local` email patterns in `beforeSend`.
  - Attach only non-PII actor metadata (`id` UUID and base `role`) when authenticated, and clear Sentry user context on logout/session clear.
- **S5 — Verified plan limits, cost cap, and account ownership (decision pending user confirmation).**
  - Verified against `https://sentry.io/pricing/` on 2026-12-12:
    - `Developer` (Free): `$0/month`, `1 user`, `5,000` errors/month, `5M` spans/month, `30`-day retention, email alerts included.
    - Next tier `Team`: `$29/month` monthly (`$26/month` annual) for unlimited users and `50,000` errors/month.
  - Set `tracesSampleRate: 0` by default so collector mobile connections only transmit error events unless tracing is explicitly opted into.
  - Because `Developer` Free allows only `1 user` (no collaborator seat without upgrading to `$29/month`), the user must confirm whether the Free Sentry organization is created under the developer/support email or a shared client operational inbox before wiring the production DSN.

## Tasks

| ID | Specs | Route | Status | Evidence |
|---|---|---|---|---|
| T1 | S1–S5 | inline | done | Created `odd/tasks/error-monitoring-sentry.md` and mirrored to Engram `odd/error-monitoring-sentry/tasks`. |
| T2 | S1–S4 | inline | pending | Blocked on S5 confirmation. Install `@sentry/browser`, add optional `sentryDsn` / `sentryEnvironment` in `app-env.ts`, implement lazy `ErrorMonitoringService` with `beforeSend` filter + PII scrubber, wire `supabase-client.ts`, `GlobalErrorHandler`, and `AuthService` user-context sync, with RED→GREEN Vitest specs. Risk: item 2 (PII/secret scrubbing) and item 5 (new dependency). |
| T3 | S1–S5 | inline + independent verifier | pending | Wire optional `NG_APP_SENTRY_DSN` / `NG_APP_SENTRY_ENVIRONMENT` in `deploy-dev.yml` and `deploy-production.yml`, document in `AGENTS.md`, run `pnpm test:ci`, `pnpm build`, `pnpm e2e`, `pnpm audit --audit-level=high`, and run independent verification for Risk items 2 and 5. |

## Log

- **L1 — 2026-12-12 (user):**
  - *"Tu tienes acceso a prod de lectura asi que ayudame a identificar la raiz de esos errores y si hay forma de cuando pase eso se pueda eenviar un mensaje por correo o algo asi ?"*
  - *"Esto de la alerta es algo obligatorio no aunq ue hora no pase estos errores seguidos pero puede que pase de manera silenciosa y no nos demos cuenta ?"*
  - *"Si empieza por el ODD primero ya sabes engram , gentle ai para que puedas usar eso y ademas ya que estamsos aqui tambien dame otro reporte de que mas podriamos mejorar tecnicamente ahora ???? asi como los logs es algo importante y no lo pensamos hasta que nos paso el error que mas me recomeindas ?"*
- **L2 — 2026-12-12 (investigation & constraints):**
  - Verified in PROD logs (`ejjcfvxlmwrdukthjxbd`) that all `57014` errors on 2026-12-11 (18:56Z–19:39Z) came from `POST /rest/v1/rpc/collector_list_portfolio` prior to migrations `20261211030635` and `20261211033158` applied at `2026-12-11T22:26:00Z` (`p50` dropped from `7,883.5 ms` with 9/20 HTTP 500s to `286 ms` with 0/137 errors).
  - Verified in `src/app/modules/collector/collection-dashboard.store.ts` and `src/app/core/errors/global-error-handler.ts` that feature stores catch repository `AppError`s locally (`try / catch`), so `GlobalErrorHandler` never sees failed RPCs unless `supabase-js` itself or adapters are instrumented.
  - Verified in Supabase official docs (`https://supabase.com/docs/guides/observability/log-drains` and `https://supabase.com/docs/guides/platform/manage-your-usage/logs-query`, 2026-12-12) that Log Drains require Paid plans and scripted polling of ClickHouse Logs API is discouraged due to `100 × ingest` scan-allowance enforcement starting 2027.
  - Verified Sentry pricing and limits on `https://sentry.io/pricing/` (2026-12-12): `Developer` Free plan (`$0/mo`) includes `5,000` errors/mo, email alerts, and `30`-day retention, but restricts access to `1 user`. Dynamic `import('@sentry/browser')` + `Sentry.instrumentSupabaseClient` avoids adding weight to the initial Angular bundle (which already triggers the 500 kB warning budget).
- **L3 — 2026-12-12 (user decision):** *"Dejar solo el ODD por ahora y atacar primero otro punto del reporte"*. Kept `T1` completed and `T2–T3` paused with zero application source edits while prioritizing higher-impact items from the technical audit.
