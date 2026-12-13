# Error monitoring and email alerting with Sentry

Objective: capture silent production runtime and Supabase failures (such as PostgreSQL `57014` statement timeouts, HTTP `5xx`, and unhandled UI crashes) with automatic email alerts, zero initial-bundle overhead, strict PII redaction, and business-error filtering on Sentry's `$0/month` Developer plan.
Branch: `ray`. Delivery: `ask-on-risk` (~180 forecasted authored changed lines; Risk items 2 and 5).
Checks: `pnpm test:ci`, `pnpm build`, `pnpm e2e`, `pnpm audit --audit-level=high`.

## Specs

- **S1 — Automatic email alerting for silent database and runtime failures.**
  - User verbatim: *"Tu tienes acceso a prod de lectura asi que ayudame a identificar la raiz de esos errores y si hay forma de cuando pase eso se pueda eenviar un mensaje por correo o algo asi ?"* and *"Esto de la alerta es algo obligatorio no aunq ue hora no pase estos errores seguidos pero puede que pase de manera silenciosa y no nos demos cuenta ?"* and *"Si empieza por el ODD primero ya sabes engram , gentle ai para que puedas usar eso"*.
  - When `NG_APP_SENTRY_DSN` is configured, load `@sentry/browser` through a dynamic `import('@sentry/browser')` only when the first reportable error happens (0 bytes in the initial bundle, nothing downloaded in a session without errors) and report from both:
    1. A monitored `fetch` passed to the singleton Supabase client (`createClient(..., { global: { fetch } })`), so store-caught PostgREST/RPC/Auth/Edge Function failures are captured even when feature stores swallow exceptions inside `try / catch`. Revised in L4: `Sentry.instrumentSupabaseClient` does not instrument `rpc()`.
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
  - Implementation rule (L4): Supabase responses are reported when the HTTP status is `>= 500` (covers `57014`, `53xxx`, gateway errors) or when a `4xx` body carries a schema error code (`42883`, `42703`, `42P01`, `PGRST200`, `PGRST202`, `PGRST204`, `PGRST205`). Every other `4xx` is a business, auth or permission outcome and is dropped. Network failures and aborts (`fetch` rejections) are not reported: an offline collector is not a server failure. The same failure (path + status + code) is reported at most once per minute per tab.
- **S4 — Financial and personal data privacy (assumption from `AGENTS.md` security rules).**
  - Configure `sendDefaultPii: false`, disable default integrations and breadcrumbs, and report only the request path (never the query string or body) so query filters and mutation bodies (DNIs, customer names, phone numbers, loan amounts, PINs) never leave the browser.
  - Scrub any residual `pin`, `password`, `authorization`, `apikey`, or `@auth.cobranzapro.local` email patterns in `beforeSend`.
  - Attach only non-PII actor metadata (`id` UUID and base `role`) when authenticated, and clear Sentry user context on logout/session clear.
- **S5 — Verified plan limits, cost cap, and account ownership (decision pending user confirmation).**
  - Verified against `https://sentry.io/pricing/` on 2026-12-12:
    - `Developer` (Free): `$0/month`, `1 user`, `5,000` errors/month, `5M` spans/month, `30`-day retention, email alerts included.
    - Next tier `Team`: `$29/month` monthly (`$26/month` annual) for unlimited users and `50,000` errors/month.
  - Leave tracing off (no `tracesSampleRate`) so collector mobile connections only transmit error events.
  - Decided in L5: the Free Sentry organization belongs to the project's shared operational Gmail account (address kept out of this public repository). The DSN is public by design and is stored as the repository variable `NG_APP_SENTRY_DSN`.

## Tasks

| ID | Specs | Route | Status | Evidence |
|---|---|---|---|---|
| T1 | S1–S5 | inline | done | Created `odd/tasks/error-monitoring-sentry.md` and mirrored to Engram `odd/error-monitoring-sentry/tasks`. |
| T2 | S1–S4 | inline | done | `core/monitoring/` (rules, monitored fetch, lazy `ErrorMonitoringService`), wired in `supabase-client.ts`, `GlobalErrorHandler`, `AuthService.saveUser`. RED observed (missing modules), GREEN `pnpm test:ci` 613/613. Risk: item 2 (PII/secret scrubbing) and item 5 (new dependency). |
| T3 | S1–S5 | inline + independent verifier | done | Deploy workflows + `AGENTS.md` done. `pnpm build` OK (SDK only in a lazy chunk, ~128 kB gzip), `pnpm e2e` 61/61, `pnpm audit --audit-level=high` clean. Verifier: no blockers, A1/A2 fixed (L7). Commit: see `git log` on `ray` (`feat: add lazy Sentry error monitoring`). |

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
- **L4 — 2026-12-12 (design change, evidence):** Read `@sentry/core@11.27.0` `build/esm/integrations/supabase.js`. `instrumentSupabaseClient` proxies only `SupabaseClient.prototype.from` (PostgREST query builders) and `auth.*`; it never wraps `rpc()`, so the `57014` failures of `rpc/collector_list_portfolio` would have gone unreported, and its Auth proxy captures every `res.error` (wrong PINs included). Replaced it with a monitored `fetch` on the Supabase client that classifies responses by HTTP status and PostgREST code (S1, S3), keeps only the path (S4), and loads Sentry on the first reportable error.
- **L5 — 2026-12-12 (user decision on S5):** the Sentry account is created with the project's shared operational Gmail account (the user gave the address in chat; it is intentionally not written here because the repository is public).
- **L6 — 2026-12-12 (implementation evidence):** `@sentry/browser@11.27.0` has no `sendDefaultPii`; replaced by `dataCollection` with every category off, typed `satisfies ExhaustiveDataCollection`. Build: the service adds a 4 kB initial chunk (baseline `main` size not measured), the SDK sits in a 434 kB (128 kB gzip) lazy chunk loaded only on the first reportable error.
- **L7 — 2026-12-12 (independent verifier):** no blockers. Fixed in the one correction round, with RED tests first: (A1) the `AppError` fingerprint now goes through `scrubText`; (A2) digit runs next to punctuation (`70000001.`, `cliente_70000001`, `70000001-x`) and JWTs are redacted. Accepted as advisories: (A3) a failure can be reported by both the monitored fetch and `GlobalErrorHandler` (different fingerprints); (A4) the throttle map is unbounded, but keys are scrubbed and bounded by distinct failures per session. After the fix: `pnpm test:ci` 615/615, `pnpm build` OK.
